"""Observer-isolated weighted opponent ranges from public actions."""
from __future__ import annotations

from bisect import bisect_left
from collections import Counter, defaultdict
from dataclasses import dataclass
from functools import lru_cache
from hashlib import blake2b
from itertools import combinations
from math import sqrt
from random import Random
from typing import Any, Protocol

from .blockers import river_blockers
from .equity import evaluate
from .hand_profile import postflop_profile
from .policies import POLICIES, BotContext, _fold_share, _postflop_choice_weights
from .range_model import hand_class, is_light_three_bet_candidate, range_tier
from .table_style import TableStyle

RANKS = "23456789TJQKA"
SUITS = "cdhs"
MODEL_VERSION = "weighted-range-v8"
PUBLIC_STYLE_VERSION = "table-style-public-v1"
# Label of the equity random stream. Kept from v2 on purpose: identical ranges keep identical
# estimates across model versions, so a before/after difference comes from the model, not the seed.
EQUITY_STREAM = "weighted-range-v2"

# Seat count and blinds the table runs; only used to rebuild a logged preflop spot.
BIG_BLIND = 100
DEEP_STACK = BIG_BLIND * 2000  # stands in for an unlogged stack: no depth pressure
_ALL_COMBOS = tuple(combinations([rank + suit for rank in RANKS for suit in SUITS], 2))
_COMBO_INDEX = {combo: index for index, combo in enumerate(_ALL_COMBOS)}
# The logged public facts a preflop decision depends on.
_SPOT_FIELDS = ("action", "amount", "increment", "to_call_before", "pot_before", "aggression_before", "calls_before",
                "calls_after_raise", "raise_sizes", "active_players", "legal_actions", "remaining_stack",
                "facing_stack_behind", "big_blind", "contestable_pot", "eligible_pot",
                "called_first_raise", "closes_action")
_MIN_LIKELIHOOD = 1e-3  # keeps a holding merely very unlikely if a logged spot is reconstructed imperfectly
# A logged bet or raise sized where the role's own sizing never lands for a holding
# makes that holding this times less likely: rare, not impossible.
_SIZE_MISMATCH = 0.06
_SIZE_SAMPLES = 32

# Only for a seat without a known strategy (the user): a generic read of the actions.
PRIOR_TIER_WEIGHTS = {None: (1.0, 0.95, 0.78, 0.52, 0.16)}
TABLE_PRIOR_TIER_WEIGHTS = {
    "tight": (1.0, 0.94, 0.66, 0.38, 0.13),
    "balanced": (1.0, 0.95, 0.78, 0.57, 0.25),
    "loose": (1.0, 0.96, 0.91, 0.82, 0.63),
}
BLUFF_PROPENSITY = {
    None: 0.45, "nit": 0.12, "tag": 0.38, "lag": 0.70,
    "live_aggressor": 0.88, "short_stack_gambler": 0.78, "calling_station": 0.08,
}


@dataclass(frozen=True)
class WeightedCombo:
    cards: tuple[str, str]
    weight: float


@dataclass(frozen=True)
class RangeBelief:
    target_seat: int
    policy: str | None
    combos: tuple[WeightedCombo, ...]
    public_action_count: int
    effective_combos: float
    tier_pct: tuple[float, ...]
    value_pct: float
    draw_pct: float
    air_pct: float
    top_classes: tuple[tuple[str, float], ...]
    label: str
    confidence: str
    model_version: str = MODEL_VERSION

    def public_summary(self, opponent: str) -> dict[str, Any]:
        return {
            "opponent": opponent,
            "label": self.label,
            "top_classes": [f"{name} {pct:.0f}%" for name, pct in self.top_classes],
            "value_pct": round(self.value_pct, 1),
            "draw_pct": round(self.draw_pct, 1),
            "air_pct": round(self.air_pct, 1),
            "effective_combos": round(self.effective_combos),
            "confidence": self.confidence,
            "public_actions": self.public_action_count,
            "evidence_samples": self.public_action_count,
            "model_version": self.model_version,
        }


class _PreflopPolicy(Protocol):
    def _preflop_weights(self, context: BotContext, tier: int) -> dict[str, float]: ...


def _policy_likelihood(
    combo: tuple[str, str], event: dict[str, Any], position: str, policy: _PreflopPolicy,
    table_style: TableStyle | None = None,
) -> float:
    """Probability that ``policy`` takes the logged preflop action when holding ``combo``.

    The range of a seat with a known strategy is the strategy itself applied to
    public facts: cards are dealt uniformly and only the seat's own choices
    filter them. Nothing here reads any card the observer cannot see.
    """
    action = event["action"]
    if action not in {"check", "call", "raise"}:
        return 0.0
    legal = tuple(event.get("legal_actions") or ("fold", "call", "raise"))
    if action not in legal:
        legal = (*legal, action)
    to_call = int(event.get("to_call_before") or 0)
    put_in = int(event.get("amount") or 0) - int(event.get("increment") or 0)
    calls_before = int(event.get("calls_before") or 0)
    callers = event.get("calls_after_raise")
    stack = event.get("remaining_stack")
    weights = policy._preflop_weights(BotContext(
        seat=0, hole_cards=combo, board=(), legal_actions=legal, to_call=to_call,
        big_blind=int(event.get("big_blind") or BIG_BLIND),
        min_raise_to=put_in + to_call + BIG_BLIND if "raise" in legal else None,
        max_raise_to=(put_in + stack if stack is not None else DEEP_STACK) if "raise" in legal else None,
        pot=int(event.get("pot_before") or 0), street_put_in=put_in, position=position, street="preflop",
        active_players=int(event.get("active_players") or 2),
        aggression_count=int(event.get("aggression_before") or 0),
        calls_before=calls_before,
        limpers=max(0, calls_before - callers) if callers is not None else None,
        callers_after_raise=callers,
        raise_sizes=tuple(event.get("raise_sizes") or ()),
        remaining_stack=stack,
        contestable_pot=event.get("contestable_pot"),
        facing_stack_behind=event.get("facing_stack_behind"),
        eligible_pot=event.get("eligible_pot"),
        table_style=table_style,
        called_first_raise=bool(event.get("called_first_raise")),
        closes_action=bool(event.get("closes_action")),
    ), range_tier(combo))
    weights = _fold_share(dict(weights), set(legal))
    total = sum(max(0.0, weights[key]) for key in legal if key in weights)
    taken = max(0.0, weights.get(action, 0.0))
    if not total or not taken:
        return 0.0  # the strategy never takes this action with this holding: an impossible holding
    return max(_MIN_LIKELIHOOD, taken / total)


_POSTFLOP_FIELDS = ("action", "amount", "increment", "to_call_before", "pot_before", "aggression_before", "calls_before",
                   "checks_before", "last_action", "has_initiative", "hero_in_hand", "position", "street", "active_players",
                   "legal_actions", "remaining_stack", "contestable_pot", "raise_bounds")
# Public facts the role's bet sizing depends on (plus the holding's grade).
_SIZING_FIELDS = ("street", "to_call_before", "pot_before", "aggression_before", "calls_before", "legal_actions",
                  "remaining_stack", "contestable_pot", "raise_bounds")


def _postflop_spot(event: dict[str, Any], index: int, actions: list[dict[str, Any]]) -> dict[str, Any]:
    """The public facts of a logged postflop decision, rebuilt from the log before that action."""
    street = event["street"]
    street_before = [item for item in actions[:index] if item["street"] == street]
    legal = event.get("legal_actions")
    if not legal:
        legal = ("fold", "call", "raise") if event.get("to_call_before") else ("check", "bet")
    spot = {
        **{name: event.get(name) for name in _POSTFLOP_FIELDS if event.get(name) is not None},
        "seat": event["seat"],
        "board": tuple(event.get("board") or ()),
        "checks_before": sum(item["action"] == "check" for item in street_before),
        "last_action": street_before[-1]["action"] if street_before else None,
        "has_initiative": _last_aggressor(actions[:index]) == event["seat"],  # the seat made the last bet or raise
        "hero_in_hand": not any(item["seat"] == 0 and item["action"] == "fold" for item in actions[:index]),
        "legal_actions": tuple(legal),
    }
    if event.get("raise_bounds"):
        spot["raise_bounds"] = tuple(int(value) for value in event["raise_bounds"])
    for name, default in (("amount", 0), ("increment", 0), ("to_call_before", 0), ("pot_before", 0),
                          ("aggression_before", 0), ("calls_before", 0), ("active_players", 2)):
        spot.setdefault(name, default)  # older records carry fewer facts
    return spot


def _last_aggressor(events: list[dict[str, Any]]) -> int | None:
    return next((item["seat"] for item in reversed(events) if item["action"] in {"bet", "raise"}), None)


def _raise_bounds_of(event: dict[str, Any], legal: tuple[str, ...], put_in: int) -> tuple[int | None, int | None]:
    """The raise-to range the actor had: logged when available, otherwise rebuilt.

    A player may always move all in for its whole capacity, so the upper bound
    is ``put_in + stack``; the lower bound only matters to sizes, not to the
    stack-to-pot window, which looks at the upper bound alone.
    """
    if event.get("raise_bounds"):
        low, high = event["raise_bounds"]
        return int(low), int(high)
    if "bet" not in legal and "raise" not in legal:
        return None, None
    stack = event.get("remaining_stack")
    high = put_in + int(stack) if stack is not None else None
    low = put_in + int(event.get("to_call_before") or 0) + BIG_BLIND
    return (min(low, high) if high is not None else low), high


def _postflop_context(combo, event, legal: tuple[str, ...]) -> BotContext:
    put_in = max(0, int(event.get("amount") or 0) - int(event.get("increment") or 0))
    low, high = _raise_bounds_of(event, legal, put_in)
    return BotContext(
        seat=0, hole_cards=combo, board=tuple(event["board"]), legal_actions=legal,
        to_call=int(event.get("to_call_before") or 0), big_blind=BIG_BLIND,
        min_raise_to=low, max_raise_to=high, pot=int(event.get("pot_before") or 0),
        street_put_in=put_in,
        position=event.get("position") or "", street=event["street"],
        active_players=int(event.get("active_players") or 2),
        aggression_count=int(event.get("aggression_before") or 0),
        checks_before=int(event.get("checks_before") or 0), calls_before=int(event.get("calls_before") or 0),
        last_action=event.get("last_action"), has_initiative=bool(event.get("has_initiative")),
        hero_in_hand=bool(event.get("hero_in_hand")), remaining_stack=event.get("remaining_stack"),
        contestable_pot=event.get("contestable_pot"),
    )


@lru_cache(maxsize=8_192)
def _size_span(key: tuple) -> tuple[float, float] | None:
    """Spread of bet/raise increments the role's own sizing produces in one public spot.

    Sizing depends on the role, the public spot and the holding's grade (bucket
    and strength) but not on the exact cards, so it is cached per grade.
    """
    policy_name, board, strength, bucket, put_in, *values = key
    event = dict(zip(_SIZING_FIELDS, values))
    policy = POLICIES[policy_name]
    legal = tuple(event["legal_actions"])
    action = "raise" if "raise" in legal else "bet"
    context = BotContext(
        seat=0, hole_cards=("2c", "3d"), board=board, legal_actions=legal,
        to_call=int(event.get("to_call_before") or 0), big_blind=BIG_BLIND,
        min_raise_to=event["raise_bounds"][0] if event.get("raise_bounds") else None,
        max_raise_to=event["raise_bounds"][1] if event.get("raise_bounds") else None,
        pot=int(event.get("pot_before") or 0), street_put_in=put_in, position="", street=event["street"],
        aggression_count=int(event.get("aggression_before") or 0), calls_before=int(event.get("calls_before") or 0),
        remaining_stack=event.get("remaining_stack"), contestable_pot=event.get("contestable_pot"),
    )
    if context.min_raise_to is None or context.max_raise_to is None:
        return None
    increments = [size - put_in for seed in range(_SIZE_SAMPLES)
                  if (size := policy._raise_size(context, action, bucket, strength, Random(seed)))]
    if not increments:
        return None
    return float(min(increments)), float(max(increments))


def _size_factor(policy_name: str, event: dict[str, Any], legal: tuple[str, ...], grade: tuple[float, str]) -> float:
    """How well the logged bet or raise size fits what the role bets with this grade.

    A river bet of 4bb and one of 12.5bb are different signals when the role
    bets 3.5-4.5bb with one pair and 10.5-13.5bb with a set. The fit is a
    tolerance band around the role's own sizing, so a true holding is never
    given zero weight; one outside the band is merely made unlikely.
    """
    if event["action"] not in {"bet", "raise"} or not event.get("increment"):
        return 1.0
    put_in = max(0, int(event.get("amount") or 0) - int(event.get("increment") or 0))
    bounds = _raise_bounds_of(event, legal, put_in)
    spot = {name: event.get(name) for name in _SIZING_FIELDS}
    spot["raise_bounds"] = tuple(bounds) if bounds[0] is not None else None
    span = _size_span((policy_name, tuple(event["board"]), *grade, put_in, *(spot[name] for name in _SIZING_FIELDS)))
    if span is None:
        return 1.0
    low, high = span
    margin = BIG_BLIND / 2 + 0.03 * (low + high) / 2
    return 1.0 if low - margin <= event["increment"] <= high + margin else _SIZE_MISMATCH


def _postflop_policy_likelihood(combo, event, policy) -> float:
    """Probability that ``policy`` takes the logged postflop action when holding ``combo``.

    Uses the role's own action tables with the public adjustments that do not
    need a per-holding equity estimate (initiative, table size, price, river
    blockers, the sure-chop rule and the stack-to-pot window) and the role's own
    sizing. The equity guard is the one part of the policy left out.
    """
    action = event["action"]
    legal = tuple(event["legal_actions"])
    if action not in legal:
        legal = (*legal, action)
    board = tuple(event["board"])
    strength, bucket, factors = postflop_profile(combo, board)
    context = _postflop_context(combo, event, legal)
    weights = _postflop_choice_weights(policy, context, bucket, river_blockers(combo, board), factors)
    weights = _fold_share(dict(weights), set(legal))
    total = sum(max(0.0, weights[key]) for key in legal if key in weights)
    taken = max(0.0, weights.get(action, 0.0))
    if not total or not taken:
        return 0.0
    # An unusual size can make the action less likely without erasing the
    # relative evidence from a role that almost never raises weaker hands.
    return max(_MIN_LIKELIHOOD, taken / total) * _size_factor(policy.name, event, legal, (strength, bucket))


def _postflop_key(policy_name: str, event: dict[str, Any]) -> tuple:
    values = [tuple(event["board"])]
    for name in _POSTFLOP_FIELDS:
        value = event.get(name)
        values.append(tuple(value) if isinstance(value, (list, tuple)) else value)
    return (policy_name, *values)


@lru_cache(maxsize=1024)
def _postflop_likelihoods(key: tuple) -> tuple[float, ...]:
    """Likelihood of one logged postflop action for every holding; cached per public spot."""
    policy_name, board, *values = key
    event = dict(zip(_POSTFLOP_FIELDS, values))
    event["board"] = board
    policy = POLICIES[policy_name]
    blocked = set(board)
    vector = tuple(
        0.0 if blocked.intersection(combo) else _postflop_policy_likelihood(combo, event, policy)
        for combo in _ALL_COMBOS
    )
    if any(vector):
        return vector
    # No holding could produce this action (an inconsistent record): generic read instead.
    return tuple(0.0 if blocked.intersection(combo) else max(0.01, _event_likelihood(combo, event, policy_name, ""))
                 for combo in _ALL_COMBOS)


def _spot_key(event: dict[str, Any], position: str) -> tuple:
    values = [position]
    for name in _SPOT_FIELDS:
        value = event.get(name)
        values.append(tuple(value) if isinstance(value, list) else value)
    return tuple(values)


@lru_cache(maxsize=512)
def _preflop_likelihoods(policy_name: str, key: tuple, table_style: TableStyle | None = None) -> tuple[float, ...]:
    """Likelihood of one logged preflop action for every holding; cached per public spot."""
    position, *values = key
    event = dict(zip(_SPOT_FIELDS, values))
    event["street"] = "preflop"
    vector = tuple(
        _policy_likelihood(combo, event, position, POLICIES[policy_name], table_style) for combo in _ALL_COMBOS
    )
    if any(vector):
        return vector
    return tuple(max(0.01, _event_likelihood(combo, event, None, position)) for combo in _ALL_COMBOS)


@dataclass(frozen=True)
class WeightedEquity:
    equity: float
    samples: int
    ci_pct: float
    # Samples that needed the order-free fallback (ranges too entangled for
    # independent draws); reported so the fallback rate can be watched.
    fallback_samples: int = 0


def _postflop_group(cards: tuple[str, str], board: tuple[str, ...]) -> str:
    bucket = postflop_profile(cards, board)[1]
    if bucket in {"strong_made", "monster"}:
        return "value"
    if bucket in {"weak_made", "medium_made"}:
        return "showdown"
    if bucket in {"draw", "strong_draw"}:
        return "draw"
    return "air"


def _event_likelihood(
    combo: tuple[str, str],
    event: dict[str, Any],
    policy: str | None,
    position: str,
    table_style: TableStyle | None = None,
) -> float:
    action = event["action"]
    if event["street"] == "preflop":
        tier = range_tier(combo)
        if action == "raise":
            multipliers = (3.4, 2.7, 1.35, 0.72, 0.20)
            aggression = event.get("aggression_before", 0)
            if aggression >= 2:
                multipliers = (5.2, 3.0, 0.70, 0.24, 0.04)
            elif aggression >= 1:
                multipliers = (4.2, 2.8, 1.0, 0.42, 0.08)
                # A squeeze needs a caller of the open; limpers who entered
                # before it do not count. Legacy records lack the split and
                # keep their original ``calls_before`` reading.
                callers = event.get("calls_after_raise", event.get("calls_before", 0))
                if callers >= 1:
                    multipliers = (4.8, 3.1, 0.76, 0.34, 0.05)
                    if policy in {"lag", "live_aggressor", "short_stack_gambler"} and is_light_three_bet_candidate(combo):
                        return 1.35
            elif position.startswith("UTG"):
                multipliers = tuple(value * factor for value, factor in zip(multipliers, (1.35, 1.22, 0.72, 0.42, 0.18)))
            elif position in {"CO", "BTN", "SB"}:
                multipliers = tuple(value * factor for value, factor in zip(multipliers, (0.92, 0.96, 1.14, 1.42, 1.35)))
            likelihood = multipliers[tier]
            expensive = (event.get("amount", 0) / BIG_BLIND > table_style.opening_bb[1] * 1.25
                         if table_style and aggression == 0 else event.get("bet_fraction", 0.0) >= 3.0)
            if expensive:
                likelihood *= (1.20, 1.12, 0.92, 0.72, 0.60)[tier]
            return likelihood
        if action == "call":
            likelihood = (0.72, 1.0, 1.45, 1.35, 0.50)[tier]
            if str(event.get("opener_position", "")).startswith("UTG"):
                likelihood *= (1.20, 1.12, 0.90, 0.68, 0.45)[tier]
            elif event.get("opener_position") in {"CO", "BTN", "SB"}:
                likelihood *= (0.94, 0.98, 1.08, 1.18, 1.12)[tier]
            if table_style and event.get("aggression_before"):
                cost = min(int(event.get("to_call_before") or 0), int(event.get("remaining_stack") or DEEP_STACK))
                if cost > BIG_BLIND * table_style.opening_bb[1] or cost >= 0.12 * (event.get("remaining_stack") or DEEP_STACK):
                    likelihood *= (1.15, 1.05, 0.95, 0.77, 0.56)[tier]
            return likelihood
        if action == "check":
            return 1.0
        return 0.12

    board = tuple(event.get("board", ()))
    if len(board) < 3:
        return 1.0
    group = _postflop_group(combo, board)
    large = event.get("bet_fraction", 0.0) >= 0.75
    if action in {"bet", "raise"}:
        base = {"value": 2.8, "showdown": 0.72, "draw": 1.65, "air": BLUFF_PROPENSITY[policy]}[group]
        if event.get("active_players", 2) >= 3:
            base *= {"value": 1.24, "showdown": 0.70, "draw": 0.82, "air": 0.52}[group]
        if large:
            if group == "value":
                base *= 1.35
            elif group == "showdown":
                base *= 0.55
            elif group == "air" and len(board) == 5:
                base *= 0.45 + river_blockers(combo, board).bluff_score
        return max(0.03, base)
    if action == "call":
        return {"value": 1.55, "showdown": 1.75, "draw": 1.48, "air": 0.18}[group]
    if action == "check":
        return {"value": 0.62, "showdown": 1.18, "draw": 1.05, "air": 1.32}[group]
    return 0.08


def infer_range(
    *,
    observer_hole: tuple[str, str],
    board: tuple[str, ...],
    target_seat: int,
    policy: str | None,
    position: str,
    actions: list[dict[str, Any]],
    table_style: TableStyle | None = None,
) -> RangeBelief:
    blocked = set(observer_hole + board)
    deck = [rank + suit for rank in RANKS for suit in SUITS if rank + suit not in blocked]
    target_actions = [event for event in actions if event["seat"] == target_seat]
    known = policy in POLICIES
    public_style = table_style if not known else None
    prior = TABLE_PRIOR_TIER_WEIGHTS[public_style.tightness] if public_style else PRIOR_TIER_WEIGHTS.get(policy, PRIOR_TIER_WEIGHTS[None])
    prior_applies = any(event["action"] in {"call", "bet", "raise"} for event in target_actions) if public_style else bool(target_actions)
    late_factor = 1.18 if position in {"CO", "BTN", "SB"} else 1.0
    # Cards are dealt uniformly. A seat that has not acted yet therefore shows
    # every legal holding with equal weight; each public action then filters.
    evidence = []
    for index, event in enumerate(actions):
        if event["seat"] != target_seat or not known:
            continue
        if event.get("street") == "preflop":
            spot = event.get("position") or position
            evidence.append(("policy", _preflop_likelihoods(policy, _spot_key(event, spot), table_style)))
        elif len(event.get("board") or ()) >= 3:
            spot = _postflop_spot({**event, "position": event.get("position") or position}, index, actions)
            evidence.append(("policy", _postflop_likelihoods(_postflop_key(policy, spot))))
        else:
            evidence.append(("table", event))
    if not known:
        evidence = [("table", event) for event in target_actions]
    raw: list[tuple[tuple[str, str], float]] = []
    for first, second in combinations(deck, 2):
        combo = (first, second)
        weight = 1.0
        if not known and prior_applies:
            # Only once the seat has acted does the generic reading apply; with
            # no action on record its range is the deal itself, equal weights.
            tier = range_tier(combo)
            weight = prior[tier] * (late_factor if tier >= 2 else 1.0)
        for kind, payload in evidence:
            if kind == "policy":
                weight *= payload[_COMBO_INDEX[combo]]  # zero marks a holding the strategy rules out
            else:
                weight *= max(0.01, _event_likelihood(combo, payload, policy, position, public_style))
        if weight > 0:
            raw.append((combo, weight))

    total = sum(weight for _, weight in raw)
    combos = tuple(WeightedCombo(cards, weight / total) for cards, weight in raw)
    effective = 1.0 / sum(combo.weight * combo.weight for combo in combos)
    tier_mass = [0.0] * 5
    classes: dict[str, float] = defaultdict(float)
    groups = Counter()
    for combo in combos:
        tier_mass[range_tier(combo.cards)] += combo.weight
        classes[hand_class(combo.cards)] += combo.weight
        if board:
            groups[_postflop_group(combo.cards, board)] += combo.weight
    top_classes = tuple(
        (name, mass * 100) for name, mass in sorted(classes.items(), key=lambda item: item[1], reverse=True)[:5]
    )
    strong_mass = tier_mass[0] + tier_mass[1]
    speculative_mass = tier_mass[3] + tier_mass[4]
    aggressive = sum(event["action"] in {"bet", "raise"} for event in target_actions)
    if aggressive >= 2 and strong_mass < 0.55:
        label = "极化：强价值、听牌与受控诈唬"
    elif strong_mass >= 0.58:
        label = "偏强：高对、高张与强价值集中"
    elif speculative_mass >= 0.42:
        label = "较宽：Ax、同花牌与连张较多"
    else:
        label = "中等：对子、高张和可玩同花牌"
    confidence = "低"
    if len(target_actions) >= 3 and effective < 750:
        confidence = "中"
    if len(target_actions) >= 6 and effective < 420:
        confidence = "高"
    value = (groups["value"] + groups["showdown"]) * 100 if board else strong_mass * 100
    draw = groups["draw"] * 100 if board else tier_mass[2] * 100
    air = groups["air"] * 100 if board else speculative_mass * 100
    return RangeBelief(
        target_seat, policy, combos, len(target_actions), effective,
        tuple(mass * 100 for mass in tier_mass), value, draw, air,
        top_classes, label, confidence, PUBLIC_STYLE_VERSION if public_style else MODEL_VERSION,
    )


def _draw_table(belief: RangeBelief) -> tuple[tuple[WeightedCombo, ...], list[float], float]:
    """Cumulative weights of one range, summed in the same order as the combos are stored."""
    running, cumulative = 0.0, []
    for combo in belief.combos:
        running += combo.weight
        cumulative.append(running)
    return belief.combos, cumulative, sum(combo.weight for combo in belief.combos)


def _pick(table: tuple[tuple[WeightedCombo, ...], list[float], float], rng: Random) -> tuple[str, str]:
    combos, cumulative, total = table
    needle = rng.random() * total
    return combos[min(bisect_left(cumulative, needle), len(combos) - 1)].cards


def _draw_independent(tables, blocked: set[str], rng: Random) -> tuple[list[tuple[str, str]], set[str]] | None:
    """Draw every opponent from its own full range; reject the whole sample on any card clash.

    Rejection conditions the product of the ranges on disjoint holdings.
    """
    used = set(blocked)
    drawn: list[tuple[str, str]] = []
    for table in tables:
        cards = _pick(table, rng)
        if used.intersection(cards):
            return None
        used.update(cards)
        drawn.append(cards)
    return drawn, used


def _draw_sequential(tables, blocked: set[str], rng: Random) -> tuple[list[tuple[str, str]], set[str], float] | None:
    """Fallback for ranges so concentrated that independent draws keep clashing.

    Seats are drawn one after another, each from what is left, which on its own
    privileges whoever is drawn first. Each sample therefore carries an
    importance weight: the product of the normalisers the sequential draw
    skipped. Weighting every outcome by it estimates the same symmetric joint
    the independent draws target, in any seat order; the order is also shuffled
    per sample so no seat is privileged even in the noise.
    """
    used = set(blocked)
    drawn: dict[int, tuple[str, str]] = {}
    weight = 1.0
    order = list(range(len(tables)))
    rng.shuffle(order)
    for index in order:
        combos, _, _ = tables[index]
        available = [combo for combo in combos if not used.intersection(combo.cards)]
        total = sum(combo.weight for combo in available)
        if not available or total <= 0:
            return None
        if drawn:
            weight *= total  # probability mass this seat lost to cards already drawn
        needle, running, chosen = rng.random() * total, 0.0, available[-1].cards
        for combo in available:
            running += combo.weight
            if needle <= running:
                chosen = combo.cards
                break
        drawn[index] = chosen
        used.update(chosen)
    # Pot layers index opponents in table order, regardless of draw order.
    return [drawn[index] for index in range(len(tables))], used, weight


def estimate_weighted_equity(
    hole: tuple[str, str],
    board: tuple[str, ...],
    beliefs: tuple[RangeBelief, ...],
    *,
    samples: int = 96,
    pot_layers: tuple[tuple[int, tuple[int, ...]], ...] | None = None,
    hero_seat: int | None = None,
) -> WeightedEquity:
    """Share of the pot ``hole`` expects to win against the given ranges.

    Opponents are drawn independently from a symmetric joint; where the ranges
    clash too often for that, an order-free weighted fallback keeps the estimate
    seat-order independent in expectation. ``pot_layers`` (amount, eligible
    seats) restricts the answer to the layers ``hero_seat`` may win: with a
    shorter all-in stack or a caller who is all-in for less, the main and side
    pots have different contenders and one overall equity would misprice both.
    Without layers the result is the overall equity, unchanged.
    """
    if not beliefs:
        return WeightedEquity(1.0, samples, 0.0)
    ordered = tuple(sorted(beliefs, key=lambda belief: belief.target_seat))
    seed_material = "|".join((
        *hole, *board, *(f"{belief.target_seat}:{belief.effective_combos:.4f}" for belief in ordered),
        str(samples), EQUITY_STREAM,
    )).encode()
    rng = Random(int.from_bytes(blake2b(seed_material, digest_size=8).digest()))
    full_deck = {rank + suit for rank in RANKS for suit in SUITS}
    tables = [_draw_table(belief) for belief in ordered]
    blocked = set(hole + board)
    contested = None
    if pot_layers and hero_seat is not None:
        eligible_layers = tuple(
            (amount, tuple(index for index, belief in enumerate(ordered) if belief.target_seat in eligible))
            for amount, eligible in pot_layers if hero_seat in eligible
        )
        eligible_total = sum(amount for amount, _ in eligible_layers)
        contested = (eligible_layers, eligible_total) if eligible_total else None
    share = 0.0         # weight times pot share, summed
    spread = 0.0        # weight times squared pot share, summed
    weight_total = 0.0  # importance weight of every completed sample
    fallback = 0
    completed = 0
    for _ in range(samples):
        drawn = None
        for _attempt in range(64):
            drawn = _draw_independent(tables, blocked, rng)
            if drawn is not None:
                break
        weight = 1.0
        if drawn is None:
            drawn = _draw_sequential(tables, blocked, rng)
            if drawn is None:
                continue
            opponent_holes, used, weight = drawn
            fallback += 1
        else:
            opponent_holes, used = drawn
        runout = tuple(rng.sample(sorted(full_deck - used), 5 - len(board)))
        complete_board = board + runout
        hero_rank = evaluate(hole + complete_board)
        opponent_ranks = [evaluate(cards + complete_board) for cards in opponent_holes]
        if contested is None:
            best = max((hero_rank, *opponent_ranks))
            outcome = 1.0 / (1 + sum(rank == best for rank in opponent_ranks)) if hero_rank == best else 0.0
        else:
            layers, eligible_total = contested
            outcome = 0.0
            for amount, contenders in layers:
                # Each layer is settled among its own contenders, like the showdown does.
                if all(hero_rank >= opponent_ranks[index] for index in contenders):
                    outcome += amount / (1 + sum(opponent_ranks[index] == hero_rank for index in contenders))
            outcome /= eligible_total
        share += weight * outcome
        spread += weight * outcome * outcome
        weight_total += weight
        completed += 1
    equity = share / weight_total if weight_total else 0.0
    variance = max(0.0, spread / weight_total - equity * equity) if weight_total else 0.0
    standard_error = sqrt(variance / max(1, completed))
    return WeightedEquity(equity, completed, 1.96 * standard_error * 100, fallback)
