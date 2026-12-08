"""Explainable, situation-aware poker policies that never receive hidden cards."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from random import Random
from typing import Protocol

from .blockers import RiverBlockers, river_blockers
from .equity import estimate_equity
from .hand_profile import postflop_profile as _postflop_profile
from .range_model import (
    LAG_RANGE,
    LIVE_AGGRESSOR_RANGE,
    LOOSE_CALLER_RANGE,
    NIT_RANGE,
    TAG_RANGE,
    TIER_NAMES,
    RangePlan,
    hand_class,
    is_light_three_bet_candidate,
    range_tier,
)
from .table_style import TableStyle

RANKS = "23456789TJQKA"
_THIN_VALUE_THREE_BETS = {"ATs", "KJs", "KTs", "QJs", "QTs", "JTs"}


@dataclass(frozen=True)
class BotContext:
    seat: int
    hole_cards: tuple[str, str]
    board: tuple[str, ...]
    legal_actions: tuple[str, ...]
    to_call: int
    big_blind: int
    min_raise_to: int | None = None
    max_raise_to: int | None = None
    pot: int = 0
    street_put_in: int = 0
    position: str = ""
    street: str = "preflop"
    active_players: int = 2
    aggression_count: int = 0
    checks_before: int = 0
    calls_before: int = 0
    last_action: str | None = None
    has_initiative: bool = False
    modeled_equity: float | None = None
    range_confidence: str = "low"
    hero_tendency: str = "neutral"
    hero_in_hand: bool = True
    remaining_stack: int | None = None
    contestable_pot: int | None = None
    # Preflop public action structure. ``None`` marks a legacy context that never
    # split pre-open limps from post-open callers; such contexts keep the old
    # ``calls_before`` meaning so frozen records replay unchanged.
    limpers: int | None = None
    callers_after_raise: int | None = None
    # bet/raise-to amounts on the current street, in order (public).
    raise_sizes: tuple[int, ...] = ()
    # Chips the player behind the current bet still has behind (0 = all in).
    facing_stack_behind: int | None = None
    # Pot this seat can actually win if it calls (layers it is eligible for).
    # ``None`` in legacy contexts: the price then reads the ordinary pot.
    eligible_pot: int | None = None
    table_style: TableStyle | None = None
    effective_stack: int | None = None  # Most this seat could have matched by a live opponent.
    called_first_raise: bool = False
    closes_action: bool = False

    @property
    def call_amount(self) -> int:
        if self.remaining_stack is None:
            return self.to_call
        return min(self.to_call, self.remaining_stack)

    @property
    def pot_odds(self) -> float:
        if self.eligible_pot is not None:
            # Share of a pot that is only partly winnable (short stacks beside
            # or behind): the call is paid for a chance at this amount alone.
            return self.call_amount / max(1, self.eligible_pot)
        pot = self.pot if self.contestable_pot is None else self.contestable_pot
        return self.call_amount / max(1, pot + self.call_amount)

    @property
    def call_pressure(self) -> float:
        pot = self.pot if self.contestable_pot is None else self.contestable_pot
        return self.call_amount / max(pot, self.big_blind)


@dataclass(frozen=True)
class PolicyDecision:
    action: str
    probabilities: dict[str, float]
    raise_to: int | None
    confidence: str
    factors: tuple[str, ...]
    range_bucket: str = "unknown"


class BotPolicy(Protocol):
    name: str

    def decide(self, context: BotContext, rng: Random) -> PolicyDecision: ...


def _sample(weights: dict[str, float], legal: set[str], rng: Random) -> tuple[str, dict[str, float]]:
    available = [(action, max(0.0, weight)) for action, weight in weights.items() if action in legal and weight > 0]
    if not available:
        fallback = "check" if "check" in legal else ("call" if "call" in legal else next(iter(legal)))
        return fallback, {fallback: 1.0}
    total = sum(weight for _, weight in available)
    exact = [(action, weight / total) for action, weight in available]
    probabilities = {action: round(probability, 4) for action, probability in exact}
    needle, cumulative = rng.random(), 0.0
    for action, probability in exact:
        cumulative += probability
        if needle <= cumulative:
            return action, probabilities
    return exact[-1][0], probabilities


def _clamp01(value: float) -> float:
    return max(0.0, min(1.0, value))


# Extra fold share once the price multiplier reaches zero: how readily a value
# starting hand gives up when the raise in front becomes unusually expensive.
_GIVE_UP = {
    "AA": 0.0, "KK": 0.02, "QQ": 0.10, "JJ": 0.22, "AKs": 0.08, "AKo": 0.10, "AQs": 0.40,
    "TT": 0.12, "99": 0.16, "88": 0.18, "AQo": 0.15, "AJs": 0.30,
    "ATs": 0.55, "KQs": 0.55, "KJs": 0.55, "KTs": 0.55, "QJs": 0.55, "QTs": 0.55, "JTs": 0.55,
}

# Continue multiplier for speculative hands when the raiser has no chips left
# to win, so only direct pot odds matter: (pot odds, multiplier) breakpoints.
_DIRECT_PRICE = ((0.0, 1.0), (0.25, 1.0), (0.30, 0.75), (0.36, 0.50), (0.42, 0.30), (0.47, 0.18), (0.60, 0.08))


def _give_up(notation: str, scale: float = 1.0) -> float:
    """Extra fold share of a value start once the price multiplier reaches zero."""
    return scale * _GIVE_UP.get(notation, 0.16)


def _direct_price_factor(pot_odds: float) -> float:
    for (low, low_value), (high, high_value) in zip(_DIRECT_PRICE, _DIRECT_PRICE[1:]):
        if pot_odds <= high:
            return low_value + (high_value - low_value) * max(0.0, (pot_odds - low) / (high - low))
    return _DIRECT_PRICE[-1][1]


def _fold_share(weights: dict[str, float], legal: set[str]) -> dict[str, float]:
    """Fold raise weight into the remaining legal options.

    Without a legal raise a value hand calls where it would have raised; a
    bluff or light raise becomes a fold instead of free calling weight.
    """
    if "raise" in legal or "raise" not in weights:
        return weights
    moved = weights.pop("raise")
    if weights.get("call", 0.0) >= weights.get("fold", 0.0):
        weights["call"] = weights.get("call", 0.0) + moved
    else:
        weights["fold"] = weights.get("fold", 0.0) + moved
    return weights


def _locked_split_weights(weights: dict[str, float], legal: set[str]) -> dict[str, float]:
    """A certain chop is never folded: the fold share goes to the call.

    When no opposing holding can beat the board, calling returns more than it
    costs whatever the opponents do, so folding only gives chips away. Raising
    stays possible as a small bluff: nobody can call it with a worse hand.
    """
    adjusted = dict(weights)
    if "call" in legal and adjusted.get("fold"):
        adjusted["call"] = adjusted.get("call", 0.0) + adjusted["fold"]
        adjusted["fold"] = 0.0
    if "check" in legal and "bet" in adjusted:
        adjusted["bet"] = min(adjusted["bet"], 0.14)
        adjusted["check"] = 1.0 - adjusted["bet"]
    if "raise" in adjusted:
        excess = max(0.0, adjusted["raise"] - 0.12)
        adjusted["raise"] -= excess
        adjusted["call"] = adjusted.get("call", 0.0) + excess
    return adjusted


def _rescale_raise(weights: dict[str, float], scale: float, destination: str) -> dict[str, float]:
    raise_weight = weights["raise"] * scale
    return {**weights, "raise": raise_weight, destination: weights[destination] + weights["raise"] - raise_weight}


def _postflop_choice_weights(
    policy, context: BotContext, bucket: str, blockers: RiverBlockers, factors: tuple[str, ...],
    *, equity: float | None = None,
) -> dict[str, float]:
    """Shared action model. Inference omits guards that require an equity estimate per holding."""
    weights = policy._postflop_weights(context, bucket, blockers)
    locked_split = "locked_split" in factors
    if locked_split:
        legal = set(context.legal_actions)
        if context.to_call == 0 and weights.get("bet"):
            # Checked to on a board nobody can improve: a bet is a pure bluff.
            weights = dict(weights, bet=weights["bet"] * 0.5)
            weights["check"] = 1.0 - weights["bet"]
        weights = _locked_split_weights(weights, legal)
    if equity is not None:
        weights = policy._equity_guard(context, weights, equity, bucket)
        weights = policy._one_pair_under_pressure(context, weights, equity, factors)
        if locked_split:
            weights = _locked_split_weights(weights, legal)
    if context.street == "river" and context.to_call and "raise" in context.legal_actions and not locked_split:
        weights = policy._river_raise_mix(context, bucket, blockers, weights)
    return weights


def _squeeze(context: BotContext) -> bool:
    """True only when someone already called the single raise in front."""
    if context.aggression_count != 1:
        return False
    callers = context.calls_before if context.callers_after_raise is None else context.callers_after_raise
    return callers >= 1


def _limpers(context: BotContext) -> int:
    """Calls made before the first raise of the preflop street."""
    if context.limpers is not None:
        return context.limpers
    return context.calls_before if context.aggression_count == 0 else 0


@lru_cache(maxsize=8_192)
def _preflop_price(context: BotContext) -> tuple[float, float, float, bool]:
    """Return ``(multiplier, size_pressure, depth_pressure, no_implied_odds)``.

    The multiplier is 1 at an ordinary price. It falls toward 0 as the raise
    grows far beyond the usual multiple for its stage (open, three-bet, four-bet
    and later), or as the call commits a large share of the caller's own stack.
    Pot odds alone cannot express this: facing one raise they stay below 0.5
    whatever the size, so they never separate a normal open from a huge one.
    When the bettor has no chips left to win, only direct pot odds matter and
    the multiplier is the explicit price table. While the bettor can still pay
    off a later hand, size and depth pressure decide, but never below that
    table; the two readings merge as the bettor's stack runs out.
    """
    target_bb = (context.street_put_in + context.to_call) / context.big_blind
    sizes = [size / context.big_blind for size in context.raise_sizes] or [target_bb]
    if len(sizes) >= 2:
        expected = sizes[-2] * (2.7 if len(sizes) == 2 else 2.5)
    elif context.aggression_count == 2:
        expected = 16.0  # legacy context without raise sizes: typical three-bet
    elif context.aggression_count >= 3:
        expected = 40.0  # legacy context without raise sizes: typical four-bet
    else:
        expected = (context.table_style.opening_bb[1] if context.table_style else 6.0)
        expected += 1.2 * min(_limpers(context), 4)
    size_pressure = _clamp01((sizes[-1] / expected - 1.15) / 2.0)
    if context.remaining_stack is None:
        depth_pressure = 0.0
    else:
        commit = context.call_amount / max(1, context.remaining_stack + context.street_put_in)
        depth_pressure = _clamp01((commit - 0.08) / 0.27)
    behind = context.pot + context.to_call
    # How far the bettor's remaining chips are from being able to pay off a
    # caller: 1 while it has plenty behind, 0 once it is all in for less.
    payoff_room = _clamp01((context.facing_stack_behind / behind - 1.25) / 0.50) if (
        context.facing_stack_behind is not None and behind > 0
    ) else 1.0
    no_implied_odds = payoff_room <= 0.0
    # Size and depth pressure assume later streets can pay for a speculative
    # call; the pot-odds table assumes they cannot. With the bettor nearly out
    # of chips the call gets the cheaper of the two readings, moving smoothly
    # from one to the other so a marginally worse price never looks better.
    with_implied = 1.0 - 0.92 * max(size_pressure, depth_pressure)
    direct = _direct_price_factor(context.pot_odds)
    # Direct odds are a floor: a call never looks better than the pot odds it
    # buys, whatever is behind. The implied-odds reading can only add to that,
    # in proportion to how much the bettor has left to pay off with. So the
    # multiplier moves smoothly from one reading to the other as the bettor's
    # stack runs out, and a larger raise never looks cheaper than a smaller one.
    multiplier = direct + max(0.0, with_implied - direct) * payoff_room
    return multiplier, size_pressure, depth_pressure, no_implied_odds


def _three_bet_call_room(context: BotContext) -> float:
    """Give an invested player more room to call at a good price with chips behind."""
    cost = context.call_amount
    if (
        context.street_put_in <= context.big_blind or not cost
        or context.remaining_stack is None or context.facing_stack_behind is None
    ):
        return 0.0
    effective_behind = min(context.remaining_stack - cost, context.facing_stack_behind)
    depth = _clamp01((effective_behind / cost - 3.0) / 7.0)
    price = _clamp01((0.40 - context.pot_odds) / 0.18)
    return depth * price


def _preflop_reasons(context: BotContext) -> tuple[str, ...]:
    _, size_pressure, depth_pressure, no_implied_odds = _preflop_price(context)
    reasons: list[str] = []
    if _squeeze(context):
        reasons.append("squeeze_context")
    elif context.aggression_count == 1 and _limpers(context) >= 1:
        reasons.append("limps_before_open_only")
    if context.aggression_count == 0 and context.to_call and _limpers(context) >= 1:
        reasons.append("isolation_over_limps")
    if size_pressure >= 0.25:
        reasons.append("raise_size_pressure")
    if depth_pressure >= 0.25:
        reasons.append("stack_commit_pressure")
    if no_implied_odds:
        reasons.append("no_implied_odds")
    return tuple(reasons)


class _BasePolicy:
    name = "base"
    range_plan: RangePlan = TAG_RANGE
    aggression = 0.55
    polarization = 0.45
    exploit_strength = 0.45
    calls_wide = False  # keeps calling marginal hands at an ordinary price
    entry_appetite = 0.62
    commitment_room = 0.22
    price_sensitivity = 0.24
    pair_patience = -0.06
    initiative_bias = 1.0
    sizing_bias = 1.0
    multiway_river_value_size = 0.0
    multiway_river_bluff_size = 0.0
    always_play_unraised = frozenset({"AJs", "AJo"})
    postflop_bet_rates: dict[str, float] = {
        "air": 0.14, "draw": 0.45, "strong_draw": 0.58, "weak_made": 0.28,
        "medium_made": 0.58, "strong_made": 0.76, "monster": 0.82,
    }
    versus_bet: dict[str, tuple[float, float, float]] = {
        "air": (0.88, 0.07, 0.05), "draw": (0.35, 0.50, 0.15),
        "strong_draw": (0.20, 0.53, 0.27), "weak_made": (0.50, 0.43, 0.07),
        "medium_made": (0.18, 0.65, 0.17), "strong_made": (0.02, 0.43, 0.55),
        "monster": (0.01, 0.25, 0.74),
    }

    def decide(self, context: BotContext, rng: Random) -> PolicyDecision:
        legal = set(context.legal_actions)
        if not context.board:
            tier = range_tier(context.hole_cards)
            notation = hand_class(context.hole_cards)
            strength = 1.0 - tier * 0.19
            bucket = TIER_NAMES[tier]
            weights = self._preflop_weights(context, tier)
            weights = _fold_share(weights, legal)
            factors = (
                "explicit_hand_class", notation, "position_range", "action_pressure",
                *_preflop_reasons(context),
                "persona_profile",
            )
        else:
            strength, bucket, hand_factors = _postflop_profile(context.hole_cards, context.board)
            blockers = river_blockers(context.hole_cards, context.board)
            equity = context.modeled_equity
            if equity is None:
                equity = estimate_equity(context.hole_cards, context.board, context.active_players)
            weights = _postflop_choice_weights(self, context, bucket, blockers, hand_factors, equity=equity)
            factors = hand_factors + (
                "weighted_range_equity" if context.modeled_equity is not None else "broad_range_monte_carlo",
                f"equity_band_{round(equity * 10)}",
                *(f"river_blocker:{reason}" for reason in blockers.reasons),
                "polarization",
                "action_pressure",
                "players_in_hand",
                "persona_profile",
                *((f"hero_tendency:{context.hero_tendency}",) if context.hero_tendency != "neutral" else ()),
            )

        action, probabilities = _sample(weights, legal, rng)
        sizing_action = "raise" if "raise" in legal else ("bet" if "bet" in legal else action)
        raise_to = self._raise_size(context, sizing_action, bucket, strength, rng)
        confidence = "medium" if context.board or context.aggression_count >= 1 else "low"
        return PolicyDecision(action, probabilities, raise_to, confidence, factors, bucket)

    def _preflop_weights(self, context: BotContext, tier: int) -> dict[str, float]:
        weights = self._base_preflop_weights(context, tier)
        style = context.table_style
        if style is None or style.tightness == "balanced" or self.name == "nit":
            return weights
        if not context.to_call or context.aggression_count > 1 or tier == 0:
            return weights

        # Move probability between calling and folding. The role still sets its
        # raise frequency, so a loose table need not become an aggressive one.
        fold, call = weights.get("fold", 0.0), weights.get("call", 0.0)
        if style.tightness == "tight":
            shift = -call * (0.12 if tier == 1 else 0.48)
        else:
            early = context.position in {"UTG", "UTG+1", "UTG+2", "LJ"}
            position_factor = 0.82 if early else 1.0
            participation = self.entry_appetite
            participation *= 0.76 if tier == 4 else 1.0
            pressure, _, _, _ = _preflop_price(context)
            depth = (context.remaining_stack or 0) + context.street_put_in
            commitment = context.call_amount / max(1, depth) if context.remaining_stack is not None else 0.0
            affordability = _clamp01(1.0 - max(0.0, commitment - 0.045) / self.commitment_room)
            shift = fold * participation * position_factor * pressure * affordability
        return {**weights, "fold": fold - shift, "call": call + shift}

    def _base_preflop_weights(self, context: BotContext, tier: int) -> dict[str, float]:
        plan = self.range_plan
        full_tier = plan.full_tier(context.position)
        price = context.pot_odds
        notation = hand_class(context.hole_cards)
        suited_or_pair = notation.endswith("s") or len(notation) == 2
        multiplier, size_pressure, _, _ = _preflop_price(context)
        relaxed = self.calls_wide  # calling-station style continue floor
        eager = self.aggression >= 0.75  # loose-aggressive style continue floor
        light = is_light_three_bet_candidate(context.hole_cards)

        if context.aggression_count == 0:
            participation = 0.98 if tier <= full_tier else (plan.fringe_frequency if tier == full_tier + 1 else 0.025)
            if notation in self.always_play_unraised:
                participation = 1.0
            raise_rate = participation * plan.open_raise_frequency
            limpers = _limpers(context)
            if context.to_call and tier <= 1 and limpers:
                # Raising over limpers isolates them, so a strong hand takes that
                # option more often the more limpers are in front.
                raise_rate = min(0.95, raise_rate * (1.0 + 0.12 * self.aggression * min(limpers, 3)))
            elif limpers and 2 <= tier <= 3 and suited_or_pair:
                raise_rate /= 1.0 + 0.55 * min(limpers, 3)
            elif limpers >= 2 and tier == 3:
                # Marginal offsuit hands can overlimp. Raise them less often
                # into multiple callers, especially away from CO or BTN.
                raise_rate *= 0.40 if context.position in {"CO", "BTN"} else 0.23
            if context.to_call == 0:
                return {"check": 1.0 - raise_rate, "raise": raise_rate}
            return {
                "fold": 1.0 - participation,
                "call": participation - raise_rate,
                "raise": raise_rate,
            }

        if context.aggression_count == 1:
            squeeze = _squeeze(context)
            loose_multiway = squeeze and self.aggression >= 0.75
            if tier <= plan.value_three_bet_tier:
                raise_rate = min(0.92, 0.54 + self.aggression * 0.25 + (0.12 if squeeze else 0.0))
                raise_rate *= 0.4 + 0.6 * multiplier
                if notation in _THIN_VALUE_THREE_BETS:
                    raise_rate *= 0.60 if squeeze else 0.40
                fold = 0.025 + (1.0 - multiplier) * _give_up(notation)
                return {"fold": fold, "call": 1.0 - fold - raise_rate, "raise": raise_rate}
            if light:
                light_raise = plan.light_three_bet_frequency * (1.0 - min(price, 0.55) * 0.45)
                call = max(plan.cold_call_frequency * 0.48, 0.48 if eager else 0.64 if relaxed else 0.0)
                if squeeze:
                    light_raise *= 1.35 if self.aggression >= 0.70 else 1.10
                    call *= 1.25 if loose_multiway else 1.10
                if context.street_put_in and squeeze and relaxed:
                    call = max(call, 0.62)
                light_raise *= 0.35 + 0.65 * multiplier
                call = min(call * multiplier, 0.85 - light_raise)
                return {"fold": 1.0 - light_raise - call, "call": call, "raise": light_raise}
            if tier <= 1:
                # A strong made start below this role's re-raise tier keeps
                # playing at an ordinary price and gives up only as the price
                # climbs, by hand, instead of following the speculative floor.
                call = max(plan.cold_call_frequency * (1.0 - min(price, 0.55) * 0.40), 0.90)
                raise_rate = 0.08 * self.aggression
                if squeeze:
                    call *= 1.60 if relaxed else (1.45 if loose_multiway else 1.0)
                    raise_rate *= 1.25
                if context.street_put_in and squeeze:
                    call = max(call, 0.74 if relaxed else 0.52)
                call = min(call, 0.96 - raise_rate)
                fold = 1.0 - call - raise_rate + (1.0 - multiplier) * _give_up(notation)
                raise_rate *= 0.35 + 0.65 * multiplier
                return {"fold": fold, "call": 1.0 - fold - raise_rate, "raise": raise_rate}
            if tier <= full_tier:
                call = plan.cold_call_frequency * (1.0 - min(price, 0.55) * 0.40)
                call = max(call, 0.58 if eager else 0.74 if relaxed else call)
                raise_rate = 0.08 * self.aggression if tier <= 2 else 0.015
                if squeeze:
                    call *= 1.60 if relaxed else (1.45 if loose_multiway else 1.0)
                    raise_rate *= 1.25
                if context.street_put_in and squeeze:
                    call = max(call, 0.74 if relaxed else 0.52)
                raise_rate *= 0.35 + 0.65 * multiplier
                call = min(call * multiplier, 0.96 - raise_rate)
                return {"fold": 1.0 - call - raise_rate, "call": call, "raise": raise_rate}
            if relaxed:
                call = 0.23 * multiplier
                return {"fold": 1.0 - call, "call": call}
            call = max(0.002, 0.014 * multiplier)
            raise_rate = 0.001 * multiplier
            return {"fold": 1.0 - call - raise_rate, "call": call, "raise": raise_rate}

        if context.aggression_count >= 3:
            # A fifth raise needs a separate all-in model; stop mechanical
            # multiplier ladders and let a premium hand continue by calling.
            if tier <= plan.four_bet_value_tier:
                fold = 0.04 + (1.0 - multiplier) * _give_up(notation, 1.8)
                return {"fold": fold, "call": 1.0 - fold}
            if tier <= plan.value_three_bet_tier:
                fold = 0.88 + 0.12 * (1.0 - multiplier)
                return {"fold": fold, "call": 1.0 - fold}
            call = max(0.001, 0.004 * multiplier)
            raise_rate = 0.001 * multiplier
            return {"fold": 1.0 - call - raise_rate, "call": call, "raise": raise_rate}
        if tier <= plan.four_bet_value_tier:
            raise_rate = (0.48 + self.aggression * 0.24) * (0.4 + 0.6 * multiplier)
            fold = 0.02 + (1.0 - multiplier) * _give_up(notation, 1.3)
            return {"fold": fold, "call": 1.0 - fold - raise_rate, "raise": raise_rate}
        if tier <= plan.value_three_bet_tier:
            fold = 0.28 + (1.0 - multiplier) * min(0.70, 2.0 * _give_up(notation))
            raise_rate = 0.04 * multiplier
            return {"fold": fold, "call": 1.0 - fold - raise_rate, "raise": raise_rate}
        call = max(0.001, 0.004 * multiplier)
        raise_rate = 0.001 * multiplier
        if light and self.aggression >= 0.78:
            call, raise_rate = 0.13 * multiplier, 0.04 * multiplier
        if (relaxed or eager) and (tier == 1 or (tier == 2 and suited_or_pair)):
            call_floor = 0.60 if relaxed else 0.45
            if tier == 2:
                call_floor *= 0.70
            ordinary_size = _clamp01(1.0 - 2.0 * size_pressure)
            call = max(call, call_floor * ordinary_size * multiplier * _three_bet_call_room(context))
        return {"fold": 1.0 - call - raise_rate, "call": call, "raise": raise_rate}

    def _postflop_weights(
        self,
        context: BotContext,
        bucket: str,
        blockers: RiverBlockers | None = None,
    ) -> dict[str, float]:
        blockers = blockers or RiverBlockers(0.0, 0.0, ())
        if context.to_call == 0:
            bet_rate = self.postflop_bet_rates[bucket]
            if context.table_style and context.street != "river":
                bet_rate *= self.initiative_bias
            if context.has_initiative: bet_rate += 0.07 * self.aggression
            elif context.checks_before >= 1 and context.position in {"BTN", "CO"}: bet_rate += 0.08 * self.aggression
            if context.active_players >= 4 and bucket in {"air", "draw", "strong_draw"}: bet_rate *= 0.72
            elif context.active_players >= 3 and bucket == "air": bet_rate *= 0.82
            if context.street == "flop" and context.active_players >= 3:
                checked_to = context.checks_before == context.active_players - 1
                if bucket == "air":
                    bet_rate *= 0.80 if checked_to else 0.50
                elif bucket == "draw" and not checked_to:
                    bet_rate *= 0.70
            if context.street == "river" and bucket == "air":
                if blockers.bluff_score:
                    bet_rate *= 1.0 + self.polarization * blockers.bluff_score
                elif self.polarization >= 0.70:
                    bet_rate *= 0.45
            if context.hero_in_hand and context.active_players == 2 and context.hero_tendency == "overfolding" and bucket in {"air", "draw", "strong_draw"}:
                bet_rate += (1.0 - bet_rate) * 0.18 * self.exploit_strength
            elif context.hero_in_hand and context.active_players == 2 and context.hero_tendency == "calling_wide":
                if bucket in {"air", "draw"}:
                    bet_rate *= 1.0 - 0.35 * self.exploit_strength
                elif bucket in {"strong_made", "monster"}:
                    bet_rate += (1.0 - bet_rate) * 0.16 * self.exploit_strength
            bet_rate = max(0.01, min(0.92, bet_rate))
            return {"check": 1.0 - bet_rate, "bet": bet_rate}

        fold, call, raise_weight = self.versus_bet[bucket]
        facing_raise = context.last_action == "raise" or context.aggression_count >= 2
        if facing_raise:
            raise_factor = 0.75 if bucket == "monster" else (0.50 if bucket == "strong_made" else 0.20)
            removed = raise_weight * (1.0 - raise_factor)
            raise_weight *= raise_factor
            fold += removed * 0.70
            call += removed * 0.30
        pressure = context.call_pressure
        if pressure >= 0.60 and bucket not in {"strong_made", "monster"}:
            moved = call * (self.price_sensitivity if context.table_style else 0.22)
            call -= moved
            fold += moved
        if context.table_style and bucket in {"weak_made", "medium_made"} and context.street != "river":
            if self.pair_patience > 0 and not facing_raise:
                room = _clamp01((0.62 - pressure) / 0.47)
                shift = fold * self.pair_patience * room / max(1, context.active_players - 2)
            else:
                shift = call * min(0.0, self.pair_patience) * min(1.0, pressure + 0.25)
            call += shift
            fold -= shift
        if context.active_players >= 4 and bucket in {"air", "draw", "weak_made"}:
            moved = raise_weight * 0.55
            raise_weight -= moved
            fold += moved
        if (
            context.street == "flop" and context.active_players >= 3 and context.aggression_count == 1
            and context.calls_before and "raise" in context.legal_actions and bucket in {"air", "draw"}
        ):
            # One opponent has already continued. A cheap single draw can
            # take the price rather than trying to chase both opponents out.
            moved = raise_weight * 0.50
            raise_weight -= moved
            flat = moved * _clamp01((0.45 - pressure) / 0.20) if bucket == "draw" else 0.0
            call += flat
            fold += moved - flat
        if (
            context.street == "river"
            and bucket in {"weak_made", "medium_made"}
            and blockers.bluff_catch_score
            and context.active_players == 2
        ):
            moved = fold * min(0.28, blockers.bluff_catch_score * 0.32)
            fold -= moved
            call += moved
        return {"fold": fold, "call": call, "raise": raise_weight}

    def _river_raise_mix(
        self, context: BotContext, bucket: str, blockers: RiverBlockers, weights: dict[str, float],
    ) -> dict[str, float]:
        return weights

    def _equity_guard(
        self,
        context: BotContext,
        weights: dict[str, float],
        equity: float,
        bucket: str,
    ) -> dict[str, float]:
        adjusted = dict(weights)
        if context.to_call:
            pot_odds = context.pot_odds
            shortfall = pot_odds - equity
            if (
                context.street == "river" and bucket in {"air", "weak_made", "medium_made"}
                and "fold" in context.legal_actions and "raise" not in context.legal_actions
                and (context.facing_stack_behind == 0 or context.call_amount == context.remaining_stack)
                and shortfall > 0.05
            ):
                # A river all-in only buys a showdown. Allow some uncertainty
                # near the price, but drop the call when even the range model is far short.
                old_call = adjusted["call"]
                adjusted["call"] *= _clamp01((0.15 - shortfall) / 0.10)
                adjusted["fold"] += old_call - adjusted["call"]
            elif equity + 0.09 < pot_odds and bucket not in {"strong_draw", "strong_made", "monster"}:
                moved_call = adjusted.get("call", 0.0) * 0.34
                moved_raise = adjusted.get("raise", 0.0) * 0.60
                adjusted["call"] = adjusted.get("call", 0.0) - moved_call
                adjusted["raise"] = adjusted.get("raise", 0.0) - moved_raise
                adjusted["fold"] = adjusted.get("fold", 0.0) + moved_call + moved_raise
            elif equity >= max(0.58, pot_odds + 0.22):
                moved = adjusted.get("fold", 0.0) * 0.60
                adjusted["fold"] = adjusted.get("fold", 0.0) - moved
                adjusted["call"] = adjusted.get("call", 0.0) + moved * 0.45
                adjusted["raise"] = adjusted.get("raise", 0.0) + moved * 0.55
        elif equity >= 0.70 and bucket in {"strong_made", "monster"}:
            moved = adjusted.get("check", 0.0) * 0.45
            adjusted["check"] = adjusted.get("check", 0.0) - moved
            adjusted["bet"] = adjusted.get("bet", 0.0) + moved
        return adjusted

    @staticmethod
    def _one_pair_under_pressure(
        context: BotContext,
        weights: dict[str, float],
        equity: float,
        hand_factors: tuple[str, ...],
    ) -> dict[str, float]:
        if (
            not context.to_call
            or "fold" not in context.legal_actions
            or "call" not in context.legal_actions
            or "shared_pair" in hand_factors
            or not ("top_pair" in hand_factors or "overpair" in hand_factors)
        ):
            return weights

        board_ranks = sorted({RANKS.index(card[0]) for card in context.board})
        top_rank = board_ranks[-1]
        straight_ranks = [-1, *board_ranks] if RANKS[top_rank] == "A" else board_ranks
        straight_possible = any(high - low <= 4 for low, high in zip(straight_ranks, straight_ranks[2:]))
        flush_possible = any(sum(other[1] == card[1] for other in context.board) >= 3 for card in context.board)
        facing_raise = context.last_action == "raise" or context.aggression_count >= 2
        pot_odds = context.pot_odds
        raise_caution = (
            0.28 * (pot_odds >= 0.30)
            + 0.24 * facing_raise
            + 0.18 * (context.active_players >= 3)
            + 0.18 * (straight_possible or flush_possible)
        )
        if not raise_caution:
            return weights

        weak_kicker = False
        if "top_pair" in hand_factors:
            kicker = next(RANKS.index(card[0]) for card in context.hole_cards if card[0] != RANKS[top_rank])
            # A public third kicker can replace the private one on turn or river.
            if len(board_ranks) >= 4:
                kicker = max(kicker, board_ranks[-4])
            weak_kicker = sum(rank not in board_ranks for rank in range(kicker + 1, len(RANKS))) >= 5

        # Keep aggressive options for pairs with genuine redraws. A clear equity
        # cushion protects the call, even when escalating the pot is unattractive.
        call_caution = 0.25 * raise_caution + 0.14 * weak_kicker
        if "flush_draw" in hand_factors or "straight_draw" in hand_factors:
            raise_caution *= 0.5
            call_caution *= 0.5
        equity_cushion = max(0.0, equity - pot_odds)
        raise_to_call = weights["raise"] * raise_caution if "raise" in context.legal_actions else 0.0
        call = weights["call"] + raise_to_call
        call_to_fold = call * max(0.0, call_caution - equity_cushion)
        return {
            "fold": weights["fold"] + call_to_fold,
            "call": call - call_to_fold,
            "raise": weights["raise"] - raise_to_call,
        }

    def _multiway_river_large_size(self, context: BotContext, bucket: str, effective: int | None) -> float:
        """Share of the non-small sizing range promoted to a 78% pot bet."""
        if context.street != "river" or context.active_players < 3 or context.pot < 10 * context.big_blind:
            return 0.0
        amount = round(context.pot * 0.78 / context.big_blind) * context.big_blind
        if effective is None or amount >= effective:
            return 0.0
        if bucket in {"strong_made", "monster"}:
            return self.multiway_river_value_size
        if bucket != "air" or context.active_players != 3 or not self.multiway_river_bluff_size:
            return 0.0
        checked_to = context.checks_before == 2
        can_barrel = context.has_initiative and context.checks_before == 1 and not context.closes_action
        if not (checked_to or can_barrel):
            return 0.0
        _, _, turn_factors = _postflop_profile(context.hole_cards, context.board[:4])
        missed_draw = "flush_draw" in turn_factors or "straight_draw" in turn_factors
        blocks_value = checked_to and river_blockers(context.hole_cards, context.board).bluff_score >= 0.45
        return self.multiway_river_bluff_size if missed_draw or blocks_value else 0.0

    def _loose_first_bet_fraction(self, context: BotContext, bucket: str, rng: Random) -> float:
        ranks = sorted({RANKS.index(card[0]) for card in context.board})
        straight_ranks = [-1, *ranks] if ranks[-1] == 12 else ranks
        connected = any(high - low <= 4 for low, high in zip(straight_ranks, straight_ranks[2:]))
        suited = max(Counter(card[1] for card in context.board).values()) >= (3 if context.street == "river" else 2)
        wet = connected or suited
        heads_up = context.active_players == 2
        effective = context.effective_stack if context.effective_stack is not None else context.remaining_stack
        spr = effective / max(context.pot, context.big_blind) if effective is not None else float("inf")

        # Choose among recognizable sizes. A bet that needs little protection,
        # a cheap stab and a draw buying a price can share the same price point.
        small = {
            "air": 0.50, "draw": 0.44, "strong_draw": 0.34,
            "weak_made": 0.81, "medium_made": 0.60, "strong_made": 0.36, "monster": 0.41,
        }[bucket]
        small += 0.12 if not wet else -0.10
        small += 0.05 if heads_up else -0.08
        small += 0.08 if context.checks_before and context.has_initiative else 0
        small += 0.16 if spr <= 1.6 else 0
        small += (1.0 - self.sizing_bias) * 0.40
        small = max(0.10, min(0.90, small))

        roll = rng.random()
        if roll < small:
            return 0.36
        value = bucket in {"strong_made", "monster"}
        semi_bluff = bucket in {"draw", "strong_draw"} and (wet or heads_up)
        if spr >= 1.6:
            if self.polarization >= 0.70 and (value or semi_bluff or (heads_up and bucket == "air")):
                large = {"flop": 0.50, "turn": 0.68, "river": 0.80}[context.street]
                if bucket == "draw" and not context.has_initiative:
                    large *= 0.55
                if roll >= 1.0 - (1.0 - small) * large:
                    return {"flop": 0.78, "turn": 0.90, "river": 1.20}[context.street]
            elif value and wet and roll >= 1.0 - (1.0 - small) * (0.24 + 0.12 * context.has_initiative):
                return 0.78
        large = self._multiway_river_large_size(context, bucket, effective)
        if large and roll >= 1.0 - (1.0 - small) * large:
            return 0.78
        return 0.60

    def _raise_size(self, context: BotContext, action: str, bucket: str, strength: float, rng: Random) -> int | None:
        if action not in {"bet", "raise"} or context.min_raise_to is None or context.max_raise_to is None:
            return None
        current_target = context.street_put_in + context.to_call
        if context.street == "preflop":
            if context.aggression_count == 0:
                limpers = min(_limpers(context), 4)
                low, high = context.table_style.opening_bb if context.table_style else (4.0, 6.0)
                base = rng.uniform(low, high) + limpers * rng.uniform(0.8, 1.5)
                if context.table_style is None and self.aggression >= 0.80 and rng.random() < 0.11:
                    extra = rng.uniform(6.0, 12.0)
                    base += extra * 0.50 if limpers >= 2 else extra
                desired = round(base * context.big_blind / 50) * 50
            else:
                multiplier = rng.uniform(2.2, 3.2)
                desired = round(current_target * multiplier / 50) * 50
        elif action == "bet" and context.board and not context.to_call and context.aggression_count == 0 and (
            context.table_style is not None and context.table_style.tightness == "loose"
        ):
            fraction = self._loose_first_bet_fraction(context, bucket, rng)
            increment = max(context.big_blind, round(context.pot * fraction / context.big_blind) * context.big_blind)
            if context.effective_stack is not None:
                increment = min(increment, context.effective_stack)
            desired = context.street_put_in + increment
        else:
            polar_bucket = bucket in {"air", "strong_draw", "strong_made", "monster"}
            if self.polarization >= 0.70 and polar_bucket:
                fraction = 1.25 if context.street == "river" else (0.90 if context.street == "turn" else 0.72)
            elif bucket in {"weak_made", "medium_made"}:
                fraction = 0.38
            else:
                fraction = 0.62 if strength < 0.75 else 0.78
            if context.table_style:
                fraction *= self.sizing_bias
            if context.to_call == 0:
                desired = context.street_put_in + max(context.big_blind, round(context.pot * fraction / context.big_blind) * context.big_blind)
            else:
                raise_fraction = 0.95 if self.polarization >= 0.70 and polar_bucket else 0.60
                if context.table_style:
                    raise_fraction *= self.sizing_bias
                desired = current_target + max(context.big_blind, round(context.pot * raise_fraction / context.big_blind) * context.big_blind)
            desired = round(desired * rng.uniform(0.88, 1.12) / 50) * 50
        return max(context.min_raise_to, min(desired, context.max_raise_to))


class NitPolicy(_BasePolicy):
    name = "nit"
    range_plan = NIT_RANGE
    aggression, polarization = 0.34, 0.38
    exploit_strength = 0.18
    price_sensitivity, pair_patience = 0.36, -0.30
    initiative_bias, sizing_bias = 0.91, 0.84
    always_play_unraised = frozenset()
    postflop_bet_rates = {
        "air": 0.07, "draw": 0.30, "strong_draw": 0.42, "weak_made": 0.14,
        "medium_made": 0.43, "strong_made": 0.67, "monster": 0.78,
    }
    versus_bet = {
        "air": (0.96, 0.03, 0.01), "draw": (0.48, 0.48, 0.04),
        "strong_draw": (0.30, 0.61, 0.09), "weak_made": (0.68, 0.30, 0.02),
        "medium_made": (0.28, 0.64, 0.08), "strong_made": (0.03, 0.53, 0.44),
        "monster": (0.01, 0.35, 0.64),
    }


class TagPolicy(_BasePolicy):
    name = "tag"
    range_plan = TAG_RANGE


class LagPolicy(_BasePolicy):
    name = "lag"
    range_plan = LAG_RANGE
    aggression, polarization = 0.84, 0.82
    exploit_strength = 0.82
    entry_appetite, commitment_room = 0.63, 0.23
    price_sensitivity, pair_patience = 0.25, -0.10
    initiative_bias, sizing_bias = 1.10, 1.04
    multiway_river_value_size, multiway_river_bluff_size = 0.32, 0.45
    postflop_bet_rates = {
        "air": 0.32, "draw": 0.62, "strong_draw": 0.78, "weak_made": 0.22,
        "medium_made": 0.44, "strong_made": 0.82, "monster": 0.91,
    }
    versus_bet = {
        "air": (0.80, 0.09, 0.11), "draw": (0.24, 0.45, 0.31),
        "strong_draw": (0.11, 0.39, 0.50), "weak_made": (0.43, 0.47, 0.10),
        "medium_made": (0.14, 0.55, 0.31), "strong_made": (0.02, 0.32, 0.66),
        "monster": (0.01, 0.15, 0.84),
    }


class LiveAggressorPolicy(LagPolicy):
    name = "live_aggressor"
    range_plan = LIVE_AGGRESSOR_RANGE
    aggression, polarization = 0.93, 0.92
    exploit_strength = 1.0
    initiative_bias, sizing_bias = 1.16, 1.15
    multiway_river_value_size, multiway_river_bluff_size = 0.46, 0.60
    postflop_bet_rates = {
        "air": 0.39, "draw": 0.67, "strong_draw": 0.83, "weak_made": 0.18,
        "medium_made": 0.39, "strong_made": 0.86, "monster": 0.94,
    }
    # Facing bets the polarized seat keeps raising where the plain LAG calls:
    # the two personas must stay distinguishable when they do not have the initiative.
    versus_bet = {
        "air": (0.74, 0.10, 0.16), "draw": (0.16, 0.40, 0.44),
        "strong_draw": (0.07, 0.33, 0.60), "weak_made": (0.36, 0.48, 0.16),
        "medium_made": (0.10, 0.52, 0.38), "strong_made": (0.01, 0.26, 0.73),
        "monster": (0.01, 0.11, 0.88),
    }

    def _river_raise_mix(
        self, context: BotContext, bucket: str, blockers: RiverBlockers, weights: dict[str, float],
    ) -> dict[str, float]:
        if bucket == "air":
            heads_up_open_bet = context.active_players == 2 and context.aggression_count == 1
            # Save the frequent large bluff for a relevant blocker against one bettor.
            scale = min(1.0, 0.30 + blockers.bluff_score) if heads_up_open_bet else 0.20
            return _rescale_raise(weights, scale, "fold")
        if bucket in {"weak_made", "medium_made"}:
            return _rescale_raise(weights, 0.40, "call")
        return weights


class ShortStackGamblerPolicy(LagPolicy):
    name = "short_stack_gambler"
    range_plan = LIVE_AGGRESSOR_RANGE
    entry_appetite, commitment_room = 0.58, 0.27
    sizing_bias = 1.0
    multiway_river_value_size, multiway_river_bluff_size = 0.0, 0.0

    @staticmethod
    def _commit_window(context: BotContext) -> bool:
        stack = context.remaining_stack
        return bool(
            stack and context.max_raise_to == context.street_put_in + stack
            and (
                (
                    context.street == "preflop"
                    and (
                        stack + context.street_put_in <= 22 * context.big_blind
                        or (
                            context.aggression_count >= 1
                            and stack <= 2.5 * max(context.big_blind, context.pot + context.to_call)
                        )
                    )
                )
                or (
                    context.street != "preflop"
                    and stack <= 4.0 * max(context.big_blind, context.pot + context.to_call)
                )
            )
        )

    def _preflop_weights(self, context: BotContext, tier: int) -> dict[str, float]:
        if not self._commit_window(context) or "raise" not in context.legal_actions:
            return super()._preflop_weights(context, tier)
        # A loose live player sometimes commits a marginal hand when the
        # remaining stack is small relative to the contested pot.
        shove = (0.84, 0.72, 0.44, 0.18, 0.05)[tier]
        if context.to_call == 0:
            return {"check": 1.0 - shove, "raise": shove}
        call = (0.15, 0.22, 0.28, 0.18, 0.05)[tier]
        if context.aggression_count == 0 and hand_class(context.hole_cards) in self.always_play_unraised:
            call = 1.0 - shove
        return {"fold": 1.0 - shove - call, "call": call, "raise": shove}

    def _postflop_weights(
        self, context: BotContext, bucket: str, blockers: RiverBlockers | None = None,
    ) -> dict[str, float]:
        weights = super()._postflop_weights(context, bucket, blockers)
        if not self._commit_window(context) or context.to_call:
            return weights
        bet = weights.get("bet", 0.0)
        if bucket == "air":
            bet *= 0.40
        elif bucket in {"strong_draw", "strong_made", "monster"}:
            bet = min(0.94, bet + 0.10)
        return {"check": 1.0 - bet, "bet": bet}

    def _raise_size(self, context: BotContext, action: str, bucket: str, strength: float, rng: Random) -> int | None:
        if action in {"bet", "raise"} and self._commit_window(context):
            return context.max_raise_to
        return super()._raise_size(context, action, bucket, strength, rng)

    def decide(self, context: BotContext, rng: Random) -> PolicyDecision:
        decision = super().decide(context, rng)
        if self._commit_window(context) and decision.action in {"bet", "raise"}:
            return PolicyDecision(
                decision.action, decision.probabilities, decision.raise_to,
                decision.confidence, decision.factors + ("stack_to_pot_commit",), decision.range_bucket,
            )
        return decision


class CallingStationPolicy(_BasePolicy):
    name = "calling_station"
    range_plan = LOOSE_CALLER_RANGE
    aggression, polarization = 0.28, 0.22
    exploit_strength = 0.24
    calls_wide = True
    entry_appetite, commitment_room = 0.76, 0.29
    price_sensitivity, pair_patience = 0.14, 0.34
    initiative_bias, sizing_bias = 0.86, 0.83
    postflop_bet_rates = {
        "air": 0.03, "draw": 0.13, "strong_draw": 0.20, "weak_made": 0.08,
        "medium_made": 0.25, "strong_made": 0.46, "monster": 0.56,
    }
    versus_bet = {
        "air": (0.70, 0.29, 0.01), "draw": (0.15, 0.82, 0.03),
        "strong_draw": (0.08, 0.87, 0.05), "weak_made": (0.18, 0.80, 0.02),
        "medium_made": (0.05, 0.91, 0.04), "strong_made": (0.01, 0.79, 0.20),
        "monster": (0.01, 0.65, 0.34),
    }

    def _preflop_weights(self, context: BotContext, tier: int) -> dict[str, float]:
        weights = super()._preflop_weights(context, tier)
        if not (
            context.table_style and context.table_style.tightness == "loose"
            and context.aggression_count == 2 and context.called_first_raise and context.closes_action
            and hand_class(context.hole_cards) in {"22", "33", "44", "55", "66", "77", "88", "99"}
            and "call" in context.legal_actions and context.call_amount > 0
            and context.remaining_stack is not None and context.facing_stack_behind is not None
        ):
            return weights
        cost = context.call_amount
        behind = min(context.remaining_stack - cost, context.facing_stack_behind)
        # Closing action removes squeeze risk. The extra call share tapers out
        # when the price rises or the remaining stacks cannot pay off a set.
        price_room = _clamp01((0.22 - context.pot_odds) / 0.04)
        depth_room = _clamp01((behind / cost - 8.0) / 4.0)
        shift = 0.5 * price_room * depth_room * weights["fold"]
        return {**weights, "fold": weights["fold"] - shift, "call": weights["call"] + shift}

    def _river_raise_mix(
        self, context: BotContext, bucket: str, blockers: RiverBlockers, weights: dict[str, float],
    ) -> dict[str, float]:
        if bucket in {"strong_made", "monster"}:
            return weights
        return _rescale_raise(weights, 0.10, "fold" if bucket == "air" else "call")


POLICIES: dict[str, BotPolicy] = {
    "nit": NitPolicy(),
    "tag": TagPolicy(),
    "lag": LagPolicy(),
    "live_aggressor": LiveAggressorPolicy(),
    "short_stack_gambler": ShortStackGamblerPolicy(),
    "calling_station": CallingStationPolicy(),
}
