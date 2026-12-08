"""Small rule adapter for M1.

PokerKit is declared as the preferred dependency, but its installed API is not
assumed here: this deliberately narrow adapter keeps the HTTP and policy
boundaries stable while providing a deterministic, fully-tested M1 table.
"""
from __future__ import annotations

from collections import Counter
from dataclasses import asdict, dataclass, field
from random import Random
from statistics import median
from time import monotonic
from typing import Any

from .blockers import river_blockers
from .equity import best_five, evaluate
from .policies import POLICIES, BotContext
from .range_inference import MODEL_VERSION, PUBLIC_STYLE_VERSION, RangeBelief, estimate_weighted_equity, infer_range
from .table_style import TableStyle
from .teaching import explain_recommendation, final_river_call, practice_question, river_showdown

RANKS = "23456789TJQKA"
HAND_RANK_LABELS = ("高牌", "一对", "两对", "三条", "顺子", "同花", "葫芦", "四条", "同花顺")
SUITS = "cdhs"
SUIT_SYMBOLS = {"c": "♣", "d": "♦", "h": "♥", "s": "♠"}
POSITIONS = ("BTN", "SB", "BB", "UTG", "HJ", "CO")
POSITION_RINGS = {
    6: POSITIONS,
    7: ("BTN", "SB", "BB", "UTG", "LJ", "HJ", "CO"),
    8: ("BTN", "SB", "BB", "UTG", "UTG+1", "LJ", "HJ", "CO"),
    9: ("BTN", "SB", "BB", "UTG", "UTG+1", "UTG+2", "LJ", "HJ", "CO"),
}
STARTING_STACK = 40_000
BOT_STARTING_STACKS = (20_000, 20_000, 40_000, 40_000, 40_000)
EXTRA_BOT_STARTING_STACKS = (20_000, 20_000, 40_000)
BOT_ROLES = ("lag", "calling_station", "live_aggressor", "short_stack_gambler", "tag",
             "calling_station", "lag", "live_aggressor")
ROLE_LABELS = {
    "nit": "紧手",
    "tag": "稳健常客",
    "lag": "宽松激进",
    "live_aggressor": "极化攻击",
    "short_stack_gambler": "筹码压力型",
    "calling_station": "宽松跟注",
    None: "",
}
BIG_BLIND = 100
SMALL_BLIND = 50


def _deck() -> list[str]: return [r + s for r in RANKS for s in SUITS]


@dataclass
class Player:
    seat: int
    name: str
    policy: str | None
    stack: int = STARTING_STACK
    cards: tuple[str, str] = ("", "")
    folded: bool = False
    all_in: bool = False
    street_put_in: int = 0
    total_put_in: int = 0


@dataclass(frozen=True)
class _Projection:
    """A player's contribution under one assumed call, for the shared pot-layer builder."""

    seat: int
    total_put_in: int
    folded: bool


@dataclass
class TrainingSettings:
    auto_rebuy: bool = True
    reveal_all_cards: bool = True
    auto_show_review: bool = False
    teaching_mode: bool = False
    # Experiment mode for depth-controlled benchmarks: pin the hero back to
    # the table buy-in between hands so per-hand results stay depth-bounded.
    fixed_depth: bool = False
    show_bot_styles: bool = False
    independent_practice: bool = False


@dataclass
class Hand:
    number: int
    seed: int
    players: list[Player]
    dealer: int
    deck: list[str]
    board: list[str] = field(default_factory=list)
    street: str = "preflop"
    current_bet: int = 0
    min_raise_increment: int = BIG_BLIND
    acted_bet: dict[int, int] = field(default_factory=dict)
    # Sum of consecutive all-in raise increments since the last wager that
    # left chips behind; mirrors PokerKit's all-in reopening bookkeeping.
    consecutive_allin_sum: int = 0
    pending: list[int] = field(default_factory=list)
    action_log: list[dict[str, Any]] = field(default_factory=list)
    refunds: list[dict[str, Any]] = field(default_factory=list)
    decision_snapshots: list[dict[str, Any]] = field(default_factory=list)
    pending_coach: dict[str, Any] = field(default_factory=dict)
    review_cards_revealed: bool = False
    review_revealed_seats: list[int] = field(default_factory=list)
    terminal: bool = False
    result: dict[str, Any] | None = None

    @property
    def pot(self) -> int: return sum(p.total_put_in for p in self.players)


class PokerTable:
    def __init__(self, seed: int = 1, player_count: int = 6, *, table_style: TableStyle | None = None):
        if player_count not in POSITION_RINGS:
            raise ValueError("player_count_must_be_6_to_9")
        self.seed = seed
        self.rng = Random(seed)
        self.player_count = player_count
        self.table_style = table_style
        self.awaiting_setup = False
        self.saved_decisions: list[dict[str, Any]] = []
        self.marked_decision: int | None = None
        self.opponent_notes: dict[str, dict[str, Any]] = {}
        self.bot_buyins = BOT_STARTING_STACKS + EXTRA_BOT_STARTING_STACKS
        roles = [None, *BOT_ROLES[:player_count - 1]]
        if player_count == 9 and table_style and (table_style.tightness, table_style.opening) == ("loose", "large"):
            roles[-1] = "nit"
        self.players = [
            Player(i, "You" if i == 0 else f"Bot {i}", role,
                   STARTING_STACK if i == 0 else self.bot_buyins[i - 1])
            for i, role in enumerate(roles)
        ]
        self.hand: Hand | None = None
        self.hand_number = 0
        self.completed_hands = 0
        self.dealer = 0
        self.hero_turn_started_at: float | None = None
        self.session_decisions = 0
        self.session_assisted_decisions = 0
        self.session_coach_events: Counter[str] = Counter()
        self.session_tags: Counter[str] = Counter()
        self.session_classes: dict[str, dict[str, dict[str, Any]]] = {
            dim: {} for dim in ("position", "street", "pot_type", "stack")
        }
        self.hero_faced_bets = 0
        self.hero_folded_to_bets = 0
        self.session_net_history: list[int] = []
        self.settings = TrainingSettings()
        self.session_start_value = STARTING_STACK
        self.session_rebuys = 0
        # Chips the fixed-depth mode took off the table (deep-stack trimmings);
        # keeps session net equal to the sum of per-hand hero nets.
        self.session_withdrawn = 0
        # M3e: PokerKit shadow boundary for legal actions/street transitions.
        # The internal engine stays authoritative; the shadow only validates.
        self.rule_mirror = None
        self.rule_mismatch_count = 0
        self.rule_mismatches: list[str] = []

    def new_hand(self, seed: int | None = None, *, manage_buyins: bool = True) -> Hand:
        if self.hand is not None and not self.hand.terminal:
            # Starting over is a cancellation, not a fold: return every
            # committed chip before resetting the hand.
            for player in self.players:
                player.stack += player.total_put_in
        if seed is not None:
            self.seed = seed
            self.rng = Random(seed)
        hero = self.players[0]
        if self.settings.fixed_depth:
            # Pin to the constant 400bb starting stack, not the moving buy-in
            # median: a transiently deep bot table would otherwise drag the
            # hero's "fixed" depth up with it and unbound per-hand results.
            if hero.stack > STARTING_STACK:
                self.session_withdrawn += hero.stack - STARTING_STACK
                hero.stack = STARTING_STACK
            elif hero.stack < STARTING_STACK:
                self.session_rebuys += STARTING_STACK - hero.stack
                hero.stack = STARTING_STACK
        elif hero.stack == 0:
            if not self.settings.auto_rebuy:
                raise ValueError("hero_rebuy_required")
            hero.stack = self.recommended_buyin()
            self.session_rebuys += hero.stack
        table_buyin = self.recommended_buyin() if manage_buyins else 0
        self.hand_number += 1
        for p in self.players:
            p.folded = p.all_in = False
            p.street_put_in = p.total_put_in = 0
            p.cards = ("", "")
            if not manage_buyins:
                continue
            if p.policy and p.stack > max(150_000, 2 * int(median(
                other.stack for other in self.players
                if other.seat != p.seat and other.stack > 0
            ))):
                # A very deep winner leaves between hands. Keep the boundary
                # relative to other seats, not at the old fixed 400bb cap.
                self.opponent_notes.pop(f"bot-{p.seat}", None)
                p.stack = table_buyin
            elif p.policy and p.stack < max(5_000, table_buyin // 4):
                # Cash-game top-up/new buy-in between hands. The target tracks
                # the majority of occupied seats, not a fixed seat amount.
                p.stack = max(self.bot_buyins[p.seat - 1], table_buyin)
        cards = _deck(); self.rng.shuffle(cards)
        for p in self.players: p.cards = (cards.pop(), cards.pop())
        hand = Hand(self.hand_number, self.seed, self.players, self.dealer, cards)
        self.hand = hand
        self.marked_decision = None
        self.hero_turn_started_at = None
        sb, bb = self._next(self.dealer), self._next(self._next(self.dealer))
        preblind = tuple(p.stack for p in self.players)
        self._put_in(sb, SMALL_BLIND); self._put_in(bb, BIG_BLIND)
        hand.current_bet = BIG_BLIND
        hand.pending = self._order_from(self._next(bb), include_all=True)
        self._start_rule_mirror(preblind, sb)
        self._advance_bots()
        self.awaiting_setup = False
        return hand

    def _start_rule_mirror(self, preblind_stacks: tuple[int, ...], sb_seat: int) -> None:
        """Build the per-hand PokerKit shadow; fail closed to the engine."""
        try:
            from .rules_mirror import ProductionRulesMirror
            self.rule_mirror = ProductionRulesMirror(tuple(preblind_stacks), sb_seat)
            self._compare_rule_mirror("deal")
        except Exception as exc:  # shadow must never block a production hand
            self.rule_mirror = None
            self.rule_mismatch_count += 1
            if len(self.rule_mismatches) < 20:
                self.rule_mismatches.append(f"shadow disabled: {type(exc).__name__}: {exc}")

    def _feed_rule_mirror(self, seat: int, action: str, target: int | None) -> None:
        """Feed one action in actor order.

        ``_progress`` may recursively auto-play later bots, so the shadow must
        receive each action before that recursion unwinds.
        """
        mirror = self.rule_mirror
        if mirror is None:
            return
        try:
            mirror.apply(seat, action, target)
        except Exception as exc:  # fail closed: keep serving the internal engine
            self.rule_mirror = None
            self.rule_mismatch_count += 1
            if len(self.rule_mismatches) < 20:
                self.rule_mismatches.append(f"shadow disabled: {type(exc).__name__}: {exc}")

    def _compare_rule_mirror(self, action: str) -> None:
        """Verify card-independent facts after the engine settles."""
        mirror = self.rule_mirror
        if mirror is None:
            return
        try:
            from .rules_mirror import compare_table_to_mirror
            for diff in compare_table_to_mirror(self, mirror.facts()):
                self.rule_mismatch_count += 1
                if len(self.rule_mismatches) < 20:
                    self.rule_mismatches.append(f"hand#{self.hand_number} {action}: {diff}")
        except Exception as exc:  # fail closed: keep serving the internal engine
            self.rule_mirror = None
            self.rule_mismatch_count += 1
            if len(self.rule_mismatches) < 20:
                self.rule_mismatches.append(f"shadow disabled: {type(exc).__name__}: {exc}")

    def rule_boundary_status(self) -> dict[str, Any]:
        """Plain-data shadow health for diagnostics; never a PokerKit State."""
        return {
            "mode": "pokerkit_shadow_validated" if self.rule_mirror is not None else "internal_only",
            "mismatch_count": self.rule_mismatch_count,
            "recent": list(self.rule_mismatches[-5:]),
        }

    def recommended_buyin(self) -> int:
        normal = [p.stack for p in self.players if p.stack > 0]
        depth = median(normal) if normal else STARTING_STACK
        return min(200_000, max(STARTING_STACK, ((round(depth * 1.2) + 9_999) // 10_000) * 10_000))

    def _position(self, seat: int) -> str:
        return POSITION_RINGS[self.player_count][(seat - self.hand.dealer) % self.player_count]

    def _next(self, seat: int) -> int: return (seat + 1) % len(self.players)
    def _order_from(self, start: int, include_all: bool = False) -> list[int]:
        n = len(self.players)
        return [(start + i) % n for i in range(n) if self.players[(start+i)%n].stack > 0 and (include_all or not self.players[(start+i)%n].folded)]
    def _put_in(self, seat: int, amount: int) -> None:
        p = self.players[seat]; amount = min(amount, p.stack)
        p.stack -= amount; p.street_put_in += amount; p.total_put_in += amount; p.all_in = p.stack == 0

    def legal_actions(self, seat: int) -> list[str]:
        h = self._require(); p = self.players[seat]
        if h.terminal or not h.pending or h.pending[0] != seat or p.folded or p.all_in: return []
        to_call = h.current_bet - p.street_put_in
        actions = ["fold"] if to_call else []
        actions.append("check" if to_call == 0 else "call")
        if self._raise_bounds(seat):
            actions.append("bet" if h.current_bet == 0 else "raise")
        return actions

    def act(
        self, seat: int, action: str, amount: int | None = None, reason_tag: str | None = None, *,
        via_coach: bool = False,
    ) -> None:
        h = self._require(); legal = self.legal_actions(seat)
        if action not in legal: raise ValueError(f"illegal action {action!r}; legal={legal}")
        p = self.players[seat]; to_call = h.current_bet - p.street_put_in
        target = None
        if action in {"bet", "raise"}:
            minimum, maximum = self._raise_bounds(seat) or (0, 0)
            target = amount if amount is not None else minimum
            if target < minimum or target > maximum: raise ValueError("invalid bet or raise amount")
        pot_before = h.pot
        put_in_before = p.street_put_in
        board_before = tuple(h.board)
        closes_action = h.pending == [seat]
        street_events = [event for event in h.action_log if event["street"] == h.street]
        aggression_before = sum(
            event["action"] in {"bet", "raise"}
            for event in street_events
        )
        opener = next((event for event in street_events if event["action"] in {"bet", "raise"}), None)
        # Public facts of the spot the actor faced, kept with the event so an
        # observer can price it later without any hidden cards.
        stack_before = p.stack  # read before the action moves any chips
        bounds_before = self._raise_bounds(seat)  # the raise range the actor faced
        facing_behind = self._facing_stack_behind(street_events, h.current_bet, to_call)
        contestable = self._contestable_call_pot(seat, to_call) if to_call > stack_before else None
        eligible = self._eligible_pot(seat) if h.street == "preflop" and to_call else None
        if seat == 0:
            snapshot = self._decision_snapshot(seat, action, amount)
            if via_coach and snapshot.get("coach", {}).get("answer"):
                answer = h.pending_coach["answer"]
                public_action = "raise" if action == "bet" else action
                snapshot["coach"]["used"] = (
                    public_action == answer["primary_action"]
                    and (public_action != "raise" or snapshot["chosen_amount"] == answer.get("raise_to"))
                )
            h.decision_snapshots.append(snapshot)
            if self.marked_decision is not None:
                entry = self.saved_decisions[self.marked_decision - 1]
                entry["original"] = {"type": action, "amount": snapshot["chosen_amount"]}
                self.marked_decision = None
            h.pending_coach = {}
            self.hero_turn_started_at = None
        if action == "fold": p.folded = True
        elif action == "check": pass
        elif action == "call": self._put_in(seat, to_call)
        else:
            previous_bet = h.current_bet
            increment = target - previous_bet
            full_raise = target >= (previous_bet + h.min_raise_increment if previous_bet else BIG_BLIND)
            self._put_in(seat, target - p.street_put_in)
            h.current_bet = p.street_put_in
            if full_raise:
                h.min_raise_increment = target - previous_bet
                # A full (re)raise clears who has acted; only players acting
                # afterwards can be locked out by later sub-full all-ins.
                h.acted_bet = {seat: h.current_bet}
            # PokerKit reopens acted players once consecutive all-in raises
            # accumulate to the required increment; a wager with chips behind
            # restarts the sequence.
            if p.all_in:
                h.consecutive_allin_sum += increment
            else:
                h.consecutive_allin_sum = 0
            h.pending = [s for s in self._order_from(self._next(seat)) if s != seat and not self.players[s].all_in]
        h.acted_bet[seat] = h.current_bet
        increment = p.street_put_in - put_in_before
        h.action_log.append({
            "seat": seat,
            "action": action,
            "amount": p.street_put_in,
            "street": h.street,
            "pot_before": pot_before,
            "to_call_before": to_call,
            "increment": increment,
            "bet_fraction": increment / pot_before if action in {"bet", "raise"} and pot_before else 0.0,
            "board": board_before,
            "aggression_before": aggression_before,
            "calls_before": sum(event["action"] == "call" for event in street_events),
            # Calls made after the first bet/raise of this street. Preflop this
            # separates real callers from limpers who entered before the raise.
            "calls_after_raise": _street_calls_after_raise(street_events),
            "raise_sizes": [event["amount"] for event in street_events if event["action"] in {"bet", "raise"}],
            "position": self._position(seat),
            "opener_position": opener.get("position") if opener else None,
            "active_players": sum(not player.folded for player in self.players),
            "all_in": p.all_in,
            "reason_tag": reason_tag if seat != 0 and reason_tag == "stack_to_pot_commit" else None,
            "legal_actions": legal,
            "remaining_stack": stack_before,
            "facing_stack_behind": facing_behind,
            "big_blind": BIG_BLIND,
            "contestable_pot": contestable,
            **({"eligible_pot": eligible} if eligible is not None else {}),
            "raise_bounds": list(bounds_before) if bounds_before else None,
            **({
                "called_first_raise": _called_first_raise(street_events, seat),
                "closes_action": closes_action,
            } if h.street == "preflop" and aggression_before == 2 else {}),
        })
        self._feed_rule_mirror(seat, action, target)
        if h.pending and h.pending[0] == seat: h.pending.pop(0)
        self._progress()
        self._compare_rule_mirror(action)

    def _progress(self) -> None:
        h = self._require(); alive = [p for p in self.players if not p.folded]
        if len(alive) == 1:
            self._collect_unmatched_bets()
            self._settle(alive, "fold")
            return
        if h.pending: return
        self._collect_unmatched_bets()
        if h.street == "river": self._showdown(); return

        for p in self.players: p.street_put_in = 0
        h.current_bet = 0
        h.min_raise_increment = BIG_BLIND
        h.acted_bet.clear()
        h.consecutive_allin_sum = 0
        if h.street == "preflop": h.street = "flop"; h.board.extend([h.deck.pop(), h.deck.pop(), h.deck.pop()])
        elif h.street == "flop": h.street = "turn"; h.board.append(h.deck.pop())
        else: h.street = "river"; h.board.append(h.deck.pop())
        h.pending = [s for s in self._order_from(self._next(h.dealer)) if not self.players[s].all_in]
        if sum(not p.folded and p.stack > 0 for p in self.players) <= 1:
            # Only one contestant has chips behind and nobody can match a bet:
            # the board runs out; unmatched chips return through pot layers.
            h.pending = []
        if not h.pending:
            # Everyone still contesting the pot is all-in: run out the board.
            self._progress()
            return
        self._advance_bots()

    def _collect_unmatched_bets(self) -> None:
        """Trim the single highest unmatched wager at bet collection.

        PokerKit (``sorted(bets)[-2]``) returns the portion of the top bet
        above the second-highest committed bet — folded dead money counts —
        when a betting round closes; that player keeps acting on later
        streets with the refund instead of being treated as all-in.
        """
        h = self._require()
        levels = sorted(player.street_put_in for player in self.players)
        if len(levels) < 2:
            return
        cutoff = levels[-2]
        for player in self.players:
            if player.street_put_in > cutoff:
                refund = player.street_put_in - cutoff
                h.refunds.append({
                    "seat": player.seat, "street": h.street, "amount": refund,
                    "matched": cutoff, "after_action": len(h.action_log),
                })
                player.street_put_in -= refund
                player.total_put_in -= refund
                player.stack += refund
                if player.stack > 0:
                    player.all_in = False

    def _advance_bots(self) -> None:
        h = self._require()
        while not h.terminal and h.pending and h.pending[0] != 0:
            seat = h.pending[0]; p = self.players[seat]
            # Preflop weights need no sampled equity or opponent posterior.
            beliefs = self._range_beliefs(seat) if h.board or self.table_style is None else ()
            modeled_equity = None
            if h.board and beliefs:
                modeled_equity = self._weighted_equity(seat, beliefs, samples=48).equity
            context = self._policy_context(seat, beliefs, modeled_equity)
            decision = POLICIES[p.policy or "tag"].decide(context, self.rng)
            amount = decision.raise_to
            tag = "stack_to_pot_commit" if "stack_to_pot_commit" in decision.factors else None
            self.act(seat, decision.action, amount, tag)
        if not h.terminal and h.pending and h.pending[0] == 0 and self.hero_turn_started_at is None:
            self.hero_turn_started_at = monotonic()

    def _showdown(self) -> None:
        h = self._require()
        total_pot = h.pot
        awards: Counter[int] = Counter()
        side_pots: list[dict[str, Any]] = []
        for index, layer in enumerate(_build_pot_layers(self.players)):
            eligible = [self.players[seat] for seat in layer["eligible"]]
            high = max(evaluate(tuple(h.board) + player.cards) for player in eligible)
            winners = [player for player in eligible if evaluate(tuple(h.board) + player.cards) == high]
            ordered_winners = sorted(winners, key=lambda player: (player.seat - h.dealer - 1) % len(self.players))
            winner_seats = [player.seat for player in ordered_winners]
            for seat, award, _ in _split_awards(layer["amount"], winner_seats):
                self.players[seat].stack += award
                awards[seat] += award
            side_pots.append({
                "name": "主池" if index == 0 else f"边池 {index}",
                "amount": layer["amount"],
                "eligible": list(layer["eligible"]),
                "winners": winner_seats,
            })
        self._finish_settlement(
            reason="showdown",
            total_pot=total_pot,
            winners=list(awards),
            side_pots=side_pots,
            hero_net=awards[0] - self.players[0].total_put_in,
        )

    def _settle(self, winners: list[Player], reason: str) -> None:
        h = self._require()
        total_pot = h.pot
        winner_seats = [p.seat for p in winners]
        awards = {seat: amount for seat, amount, _ in _split_awards(total_pot, winner_seats)}
        for seat, amount in awards.items():
            self.players[seat].stack += amount
        self._finish_settlement(
            reason=reason,
            total_pot=total_pot,
            winners=winner_seats,
            side_pots=[{
                "name": "主池",
                "amount": total_pot,
                "eligible": [p.seat for p in self.players if not p.folded],
                "winners": winner_seats,
            }],
            hero_net=awards.get(0, 0) - self.players[0].total_put_in,
        )

    def _finish_settlement(
        self,
        *,
        reason: str,
        total_pot: int,
        winners: list[int],
        side_pots: list[dict[str, Any]],
        hero_net: int = 0,
    ) -> None:
        h = self._require()
        self._archive_session_review()
        self.completed_hands += 1
        self.session_net_history.append(hero_net)
        h.terminal = True
        h.pending = []
        h.result = {
            "reason": reason, "winners": winners, "pot": total_pot, "side_pots": side_pots, "hero_net": hero_net,
            "contributions": [p.total_put_in for p in self.players],
        }
        # pot is represented by contributions; PokerKit collects street bets at
        # settlement, so both vectors must read zero once the hand ends.
        for p in self.players:
            p.total_put_in = 0
            p.street_put_in = 0
        self.dealer = self._next(self.dealer)

    def view(self, observer: int = 0) -> dict[str, Any]:
        h = self._require()
        if self.table_style is None:
            visible = {observer}
            if h.terminal and h.result and h.result["reason"] == "showdown":
                visible.update(player.seat for player in self.players if not player.folded)
            if h.terminal:
                visible.update(h.review_revealed_seats)
        else:
            visible = {observer} | self._visible_review_seats(observer, self._review_batch_enabled())
        players = []
        for p in self.players:
            item = {"seat": p.seat, "name": p.name, "stack": p.stack, "folded": p.folded, "policy": p.policy, "cards": list(p.cards) if p.seat in visible else None}
            players.append(item)
        return {"hand_number": h.number, "seed": h.seed, "dealer": h.dealer, "street": h.street, "board": h.board, "pot": h.pot, "current_seat": h.pending[0] if h.pending else None, "legal_actions": self.legal_actions(observer), "players": players, "actions": h.action_log, "terminal": h.terminal, "result": h.result}

    def _review_batch_enabled(self) -> bool:
        h = self._require()
        return h.terminal and (h.review_cards_revealed or self.settings.auto_show_review)

    def _visible_review_seats(self, observer: int, reveal_review: bool) -> set[int]:
        h = self._require()
        if not h.terminal:
            return set()
        visible = {observer, *h.review_revealed_seats}
        if self.table_style is None or reveal_review:
            if self.settings.reveal_all_cards:
                visible.update(player.seat for player in self.players)
            elif h.result and h.result["reason"] == "showdown":
                visible.update(player.seat for player in self.players if not player.folded)
            elif self.table_style and h.result:
                visible.update(h.result["winners"])
        return visible

    def _showdown_detail(self, observer: int, visible: set[int]) -> dict[str, Any]:
        h = self._require()
        contenders = [player for player in self.players if not player.folded]
        scores = {
            player.seat: evaluate(tuple(h.board) + player.cards)
            for player in contenders if player.seat in visible
        }
        if not scores:
            return {}
        detail: dict[str, Any] = {
            "hands": [
                {"seat_id": "hero" if seat == observer else f"bot-{seat}", "rank": HAND_RANK_LABELS[score[0]]}
                for seat, score in scores.items()
            ]
        }
        if len(contenders) == len(scores) == 2:
            first, second = sorted(scores.values(), reverse=True)
            kicker_from = {1: 2, 2: 3, 3: 2, 7: 2}.get(first[0])
            if kicker_from and first[:kicker_from] == second[:kicker_from] and first != second:
                high, low = next((a, b) for a, b in zip(first[kicker_from:], second[kicker_from:]) if a != b)
                a = "10" if high == 10 else RANKS[high - 2]
                b = "10" if low == 10 else RANKS[low - 2]
                detail["kicker"] = f"{a} 踢脚胜过 {b} 踢脚"
        return detail

    def _settlement_view(self, observer: int, visible: set[int]) -> dict[str, Any]:
        h = self._require()
        result = h.result
        assert result is not None

        def identity(seat: int) -> dict[str, str]:
            return {"seat_id": "hero" if seat == observer else f"bot-{seat}",
                    "actor": "你" if seat == observer else self.players[seat].name}

        board = tuple(h.board)
        pots = []
        for pot in result["side_pots"]:
            eligible_seats = pot.get("eligible")
            awards = []
            for seat, amount, odd_chip in _split_awards(pot["amount"], pot["winners"]):
                award = {**identity(seat), "amount": amount, "odd_chip": odd_chip}
                if (seat in visible and result["reason"] == "showdown" and eligible_seats
                        and len(eligible_seats) > 1 and len(board) == 5):
                    cards, score = best_five(board, self.players[seat].cards)
                    award["hand"] = {
                        "cards": [_display_card(card) for card in cards],
                        "rank": HAND_RANK_LABELS[score[0]],
                        "board_plays": cards == board,
                    }
                awards.append(award)
            pots.append({
                "name": pot["name"], "amount": pot["amount"], "awards": awards,
                "winners": [award["actor"] for award in awards],
                **({"eligible": [identity(seat)["actor"] for seat in eligible_seats]} if eligible_seats is not None else {}),
            })
        returned: Counter[int] = Counter()
        for refund in h.refunds:
            returned[refund["seat"]] += refund["amount"]
        contributions = result.get("contributions")
        if contributions is None:
            contributions = self._recover_contributions(returned)
        public = {
            "reason": result["reason"], "pot": result["pot"], "side_pots": pots,
            "winners": [identity(seat)["actor"] for seat in result["winners"]],
            "hero_net": result["hero_net"],
        }
        if contributions is not None:
            public["contributions"] = [
                {**identity(p.seat), "put_in": amount + returned[p.seat], "returned": returned[p.seat],
                 "net": amount, "folded": p.folded, "position": self._position(p.seat)}
                for p, amount in zip(self.players, contributions)
            ]
        if result["reason"] == "showdown":
            public.update(self._showdown_detail(observer, visible))
        return public

    def _recover_contributions(self, returned: Counter[int]) -> list[int] | None:
        """Recover old checkpoints from the initial blinds and action increments."""
        h = self._require()
        if not h.action_log or h.result is None:
            return None
        sb = self._next(h.dealer)
        bb = self._next(sb)
        if self.rule_mirror is not None:
            blinds = {sb: min(SMALL_BLIND, self.rule_mirror.preblind_stacks[sb]),
                      bb: min(BIG_BLIND, self.rule_mirror.preblind_stacks[bb])}
        else:
            blinds = {sb: SMALL_BLIND, bb: BIG_BLIND}
        contributions = Counter(blinds)
        for event in h.action_log:
            contributions[event["seat"]] += event["increment"]
        net = [contributions[p.seat] - returned[p.seat] for p in self.players]
        if sum(blinds.values()) != h.action_log[0]["pot_before"] or sum(net) != h.result["pot"] or min(net) < 0:
            return None
        return net

    def mark_decision(self) -> None:
        if not self.legal_actions(0):
            raise ValueError("decision_not_available")
        if self.marked_decision is not None:
            return
        view = self.frontend_view()
        keys = ("street", "pot", "hero_cards", "community_cards", "actions", "legal_actions",
                "positions_to_act_after_hero", "current_price_callers")
        hero = view["seats"][0]
        self.marked_decision = len(self.saved_decisions) + 1
        self.saved_decisions.append({
            **{key: view[key] for key in keys},
            "id": self.marked_decision, "hand": self._require().number,
            "position": hero["position"], "stack": hero["stack"], "put_in": hero["bet"],
            "opponents": [{"position": seat["position"], "name": self.players[index].name,
                           "effective_stack": min(hero["stack"], seat["stack"])}
                          for index, seat in enumerate(view["seats"][1:], 1) if not seat["isFolded"]],
        })

    def recall_decision(self, identifier: int, action: str) -> None:
        if not 1 <= identifier <= len(self.saved_decisions):
            raise ValueError("decision_not_found")
        entry = self.saved_decisions[identifier - 1]
        if not any(option["type"] == action for option in entry["legal_actions"]):
            raise ValueError("illegal_recall_action")
        entry["recalled_action"] = action

    def note_opponent(self, seat: str, text: str) -> None:
        if not any(player.policy and seat == f"bot-{player.seat}" for player in self.players):
            raise ValueError("opponent_not_found")
        if text:
            self.opponent_notes[seat] = {"text": text, "hand": self._require().number}
        else:
            self.opponent_notes.pop(seat, None)

    def frontend_view(self, observer: int = 0) -> dict[str, Any]:
        """Serialize only information the browser observer is allowed to see."""
        h = self._require()
        action_labels = {"fold": "弃牌", "check": "过牌", "call": "跟注", "bet": "下注", "raise": "加注"}
        street_labels = {"preflop": "翻牌前", "flop": "翻牌", "turn": "转牌", "river": "河牌"}
        role_profiles = {
            "nit": "入池偏紧 · 低频诈唬",
            "tag": "入池偏紧 · 稳健",
            "lag": "入池宽 · 高频3-bet",
            "live_aggressor": "入池宽 · 大尺度极化",
            "short_stack_gambler": "宽范围入池 · 低 SPR 可宽推",
            "calling_station": "入池很宽 · 偏跟注",
            None: "",
        }
        hero_tendency = self._hero_tendency()
        adjustments = {
            "overfolding": {
                "nit": "已调整 · 谨慎施压",
                "tag": "已调整 · 增加施压",
                "lag": "已调整 · 增加诈唬",
                "live_aggressor": "已调整 · 扩大诈唬",
                "short_stack_gambler": "已调整 · 有限施压",
                "calling_station": "已调整 · 增加试探",
            },
            "calling_wide": {
                "nit": "已调整 · 扩大价值",
                "tag": "已调整 · 减少诈唬",
                "lag": "已调整 · 收紧诈唬",
                "live_aggressor": "已调整 · 强化价值",
                "short_stack_gambler": "已调整 · 强化价值",
                "calling_station": "已调整 · 更多薄价值",
            },
        }
        show_roles = self.table_style is None or self.settings.show_bot_styles
        reveal_review = self._review_batch_enabled()
        visible = self._visible_review_seats(observer, reveal_review)
        seats = []
        for p in self.players:
            role = ROLE_LABELS[p.policy]
            seat_view: dict[str, Any] = {
                "id": "hero" if p.seat == observer else f"bot-{p.seat}",
                "name": "你" if p.seat == observer else (f"{p.name} · {role}" if show_roles else p.name),
                "stack": p.stack,
                "bet": p.street_put_in,
                "position": self._position(p.seat),
                "isHero": p.seat == observer,
                "isDealer": p.seat == h.dealer,
                "isActive": bool(h.pending and h.pending[0] == p.seat),
                "isFolded": p.folded,
                "profile": role_profiles[p.policy] if show_roles and p.seat != observer else None,
                "adaptation": adjustments.get(hero_tendency, {}).get(p.policy) if show_roles and p.seat != observer else None,
            }
            if p.seat in visible:
                seat_view["cards"] = [_display_card(card) for card in p.cards]
            seats.append(seat_view)
        hero = self.players[observer]
        to_call = max(0, h.current_bet - hero.street_put_in)
        legal = []
        for raw_action in self.legal_actions(observer):
            action = "raise" if raw_action == "bet" else raw_action
            item: dict[str, Any] = {"type": action}
            if action == "call":
                item["amount"] = min(to_call, hero.stack)
                item["all_in"] = bool(hero.stack and item["amount"] == hero.stack)
            if action == "raise":
                item["min"], item["max"] = self._raise_bounds(observer) or (0, 0)
                item["all_in"] = item["max"] == hero.street_put_in + hero.stack
                if raw_action == "bet":
                    item["opens_betting"] = True
            legal.append(item)
        result = self._settlement_view(observer, visible) if h.terminal and h.result else None
        review = None
        if h.terminal:
            reviewed = [self._review_decision(snapshot) for snapshot in h.decision_snapshots]
            priorities = sorted(
                (decision for decision in reviewed if decision["attention"]),
                key=lambda decision: (-len(decision["attention"]), -decision["pot"], decision["index"]),
            )[:2]
            if self.table_style and not priorities and reviewed:
                priorities = [max(reviewed, key=lambda decision: decision["pot"])]
            review = {
                "title": "本手重点",
                "note": "先想想这一步，再揭牌核对。" if self.table_style else "最多保留两个值得下一手改进的决策。",
                "decisions": priorities,
            }
        current_seat = h.pending[0] if h.pending else None
        hero_turn = current_seat == observer
        teaching_advice = None
        practice = None
        if self.settings.teaching_mode and not h.terminal and hero_turn:
            if self.table_style and self.settings.independent_practice:
                practice = {
                    "question": practice_question(h.street, to_call > 0, hero.cards, tuple(h.board),
                                                  sum(not other.folded for other in self.players)),
                    "hint": h.pending_coach["facts"]["public"] if h.pending_coach.get("hint") else None,
                }
                teaching_advice = h.pending_coach.get("answer")
            else:
                teaching_advice = h.pending_coach.get("answer") or self._safe_coach(observer)
        street_actions = [event for event in h.action_log if event["street"] == h.street]
        wager_index = next((i for i in reversed(range(len(street_actions)))
                            if street_actions[i]["action"] in {"raise", "bet"}), None)
        callers = [] if wager_index is None else [
            event["position"] for event in street_actions[wager_index + 1:]
            if event["seat"] != observer and event["action"] == "call" and event["amount"] == h.current_bet
            and not self.players[event["seat"]].folded
        ]
        return {
            "hand_id": f"hand-{h.number}",
            "street": street_labels[h.street],
            "pot": h.pot,
            "blinds": "0.5 / 1 bb",
            "player_count": self.player_count,
            "recommended_buyin": self.recommended_buyin(),
            "seats": seats,
            "community_cards": [_display_card(card) for card in h.board],
            "hero_cards": [_display_card(card) for card in hero.cards],
            "hero_id": "hero",
            "current_actor": "hero" if hero_turn else (f"bot-{current_seat}" if current_seat is not None else None),
            "players_to_act_after_hero": len(h.pending) - 1 if hero_turn else None,
            "positions_to_act_after_hero": [self._position(seat) for seat in h.pending[1:]] if hero_turn else None,
            "current_price_callers": callers if hero_turn and to_call and wager_index is not None else None,
            **({"study": {
                "marked": self.marked_decision is not None,
                "decisions": [
                    {key: value for key, value in entry.items() if key != "original" or "recalled_action" in entry}
                    for entry in self.saved_decisions
                ],
                "notes": self.opponent_notes,
            }} if self.table_style else {}),
            "actions": [{
                "actor": "你" if event["seat"] == observer else self.players[event["seat"]].name,
                "seat_id": "hero" if event["seat"] == observer else f"bot-{event['seat']}",
                "position": event["position"],
                "action": action_labels[event["action"]],
                "amount": event["amount"],
                "stack_after": event["remaining_stack"] - event["increment"],
                "pot_after": event["pot_before"] + event["increment"],
                "before": {
                    "pot": event["pot_before"],
                    "call": min(event["to_call_before"], event["remaining_stack"]),
                    "stack": event["remaining_stack"],
                    "aggression": event["aggression_before"],
                    "facing_all_in": event["to_call_before"] > 0 and event.get("facing_stack_behind") == 0,
                },
                "street": street_labels[event["street"]],
                "all_in": event.get("all_in", False),
                "reason_tag": event.get("reason_tag") if show_roles else None,
            } for event in h.action_log],
            "refunds": [{
                "seat_id": "hero" if refund["seat"] == observer else f"bot-{refund['seat']}",
                "actor": "你" if refund["seat"] == observer else self.players[refund["seat"]].name,
                "street": street_labels[refund["street"]],
                "amount": refund["amount"],
                "matched": refund["matched"],
                "after_action": refund["after_action"],
            } for refund in h.refunds],
            "legal_actions": legal,
            "terminal": h.terminal,
            "result": result,
            "review": review,
            "teaching_advice": teaching_advice,
            **({"practice": practice, "review_cards_revealed": reveal_review} if self.table_style else {}),
            "session": {
                "hands": self.completed_hands,
                "net": hero.stack + hero.total_put_in - self.session_start_value - self.session_rebuys + self.session_withdrawn,
                "net_history": self._cumulative_net_history(),
                "discipline": "行动前核对位置、有效筹码与需要跟注的尺度",
                "decision_samples": self.session_decisions,
                "assisted_samples": self.session_assisted_decisions,
                **({"coach_events": {key: self.session_coach_events[key] for key in ("hint", "answer", "used")}}
                   if self.table_style else {}),
                "top_leaks": [
                    {"label": tag, "count": count}
                    for tag, count in self.session_tags.most_common(1)
                ],
                "opponent_adjustment": hero_tendency,
                "classifications": {
                    dim: {
                        category: {
                            "decisions": bucket["decisions"],
                            "tags": [
                                {"label": tag, "count": count}
                                for tag, count in bucket["tags"].most_common(3)
                            ],
                            "loss_bb": [round(bucket["loss"][0], 1), round(bucket["loss"][1], 1)],
                        }
                        for category, bucket in sorted(
                            bucket_map.items(),
                            key=lambda item: (-item[1]["decisions"], item[0]),
                        )
                    }
                    for dim, bucket_map in self.session_classes.items()
                },
            },
            "table_style": asdict(self.table_style) if self.table_style is not None else None,
            "awaiting_setup": self.awaiting_setup,
            "settings": {
                "auto_rebuy": self.settings.auto_rebuy,
                "reveal_all_cards": self.settings.reveal_all_cards,
                "auto_show_review": self.settings.auto_show_review,
                "teaching_mode": self.settings.teaching_mode,
                "fixed_depth": self.settings.fixed_depth,
                **({"show_bot_styles": self.settings.show_bot_styles,
                    "independent_practice": self.settings.independent_practice} if self.table_style else {}),
            },
        }

    def _require(self) -> Hand:
        if self.hand is None: raise ValueError("start a hand first")
        return self.hand

    def _max_supported_raise_to(self, seat: int) -> int:
        """PokerKit 0.7.4 NLHE contract for the maximum raise-to amount.

        A player may always move all-in up to their own total capacity; chips
        no opponent can cover come back through the main/side-pot layers.
        Raising is forbidden when every other standing player has already
        committed at least the current bet (folded or all-in), matching
        PokerKit's "no reason to complete, bet, or raise" verification.
        """
        h = self._require(); player = self.players[seat]
        own_capacity = player.street_put_in + player.stack
        opponent_capacities = [
            other.street_put_in + other.stack
            for other in self.players
            if other.seat != seat and not other.folded and not other.all_in
        ]
        if not opponent_capacities or max(opponent_capacities) <= h.current_bet:
            return player.street_put_in
        return own_capacity

    def _raise_bounds(self, seat: int) -> tuple[int, int] | None:
        """Return legal raise-to bounds, including a short all-in-only raise."""
        h = self._require()
        if (
            seat in h.acted_bet
            and 0 < h.consecutive_allin_sum < h.min_raise_increment
        ):
            return None
        maximum = self._max_supported_raise_to(seat)
        if maximum <= h.current_bet:
            return None
        minimum = h.current_bet + h.min_raise_increment if h.current_bet else BIG_BLIND
        if maximum < minimum:
            # The player's full stack is a legal sub-full all-in raise.
            minimum = maximum
        return minimum, maximum

    def _archive_session_review(self) -> None:
        h = self._require()
        for snapshot in h.decision_snapshots:
            self.session_coach_events.update(key for key, value in snapshot.get("coach", {}).items() if value)
            if snapshot["to_call"]:
                self.hero_faced_bets += 1
                if snapshot["chosen_action"] == "fold":
                    self.hero_folded_to_bets += 1
            if snapshot["assisted"]:
                self.session_assisted_decisions += 1
                continue
            review = self._review_decision(snapshot)
            self.session_decisions += 1
            self.session_tags.update(review["attention"])
            self._accumulate_classes(snapshot, review)

    def _hero_tendency(self) -> str:
        """Small, public-action-only session adjustment with a hard sample gate."""
        if self.hero_faced_bets < 8:
            return "neutral"
        fold_rate = self.hero_folded_to_bets / self.hero_faced_bets
        if fold_rate >= 0.58:
            return "overfolding"
        if fold_rate <= 0.28:
            return "calling_wide"
        return "neutral"

    def _cumulative_net_history(self) -> list[float]:
        """Cumulative per-hand net in bb; the final entry equals session net."""
        history: list[float] = []
        running = 0
        for net in self.session_net_history:
            running += net
            history.append(round(running / BIG_BLIND, 1))
        return history

    def _session_dimensions(self, snapshot: dict[str, Any]) -> dict[str, str]:
        preflop_events = [event for event in snapshot["prior_actions"] if event["street"] == "preflop"]
        preflop_raises = sum(1 for event in preflop_events if event["action"] in {"bet", "raise"})
        preflop_calls = sum(1 for event in preflop_events if event["action"] == "call")
        if preflop_raises == 0:
            pot_type = "溜入" if preflop_calls else "未加注"
        elif preflop_raises == 1:
            pot_type = "单加注"
        elif preflop_raises == 2:
            pot_type = "3-bet"
        else:
            pot_type = "4-bet+"
        stack_bb = snapshot["effective_stack"] / BIG_BLIND
        stack = "短码" if stack_bb <= 30 else "中码" if stack_bb <= 100 else "深码" if stack_bb <= 200 else "超深码"
        return {
            "position": snapshot["position"],
            "street": {"preflop": "翻牌前", "flop": "翻牌", "turn": "转牌", "river": "河牌"}[snapshot["street"]],
            "pot_type": pot_type,
            "stack": stack,
        }

    def _decision_loss_bb(self, snapshot: dict[str, Any], review: dict[str, Any]) -> tuple[float, float] | None:
        """模型依赖的 bb 损失区间：仅在河牌且选择与模型建议相反时量化，
        用建模权益与即时赔率的差距估算，明确非精确 EV。"""
        if snapshot["street"] != "river":
            return None
        pot_after_call = snapshot.get("eligible_pot")
        if pot_after_call is None:
            pot_after_call = snapshot.get("contestable_pot", snapshot["pot"]) + snapshot["to_call"]
        if pot_after_call <= 0:
            return None
        equity = snapshot["weighted_equity"]
        ci = snapshot["equity_ci_pct"] / 100
        pot_odds = snapshot["to_call"] / pot_after_call
        if review["recommended"] == "模型偏向弃牌" and snapshot["chosen_action"] == "call":
            gap = pot_odds - equity
        elif review["recommended"] == "模型权益覆盖即时赔率" and snapshot["chosen_action"] == "fold":
            gap = equity - pot_odds
        else:
            return None
        if gap <= 0:
            return None
        low = max(0.0, (gap - ci) * pot_after_call / BIG_BLIND)
        high = (gap + ci) * pot_after_call / BIG_BLIND
        return low, high

    def _accumulate_classes(self, snapshot: dict[str, Any], review: dict[str, Any]) -> None:
        dimensions = self._session_dimensions(snapshot)
        loss = self._decision_loss_bb(snapshot, review)
        for dim, category in dimensions.items():
            bucket = self.session_classes[dim].setdefault(
                category, {"decisions": 0, "tags": Counter(), "loss": [0.0, 0.0]}
            )
            bucket["decisions"] += 1
            bucket["tags"].update(review["attention"])
            if loss is not None:
                bucket["loss"][0] += loss[0]
                bucket["loss"][1] += loss[1]

    def update_settings(
        self,
        *,
        auto_rebuy: bool | None = None,
        reveal_all_cards: bool | None = None,
        auto_show_review: bool | None = None,
        teaching_mode: bool | None = None,
        fixed_depth: bool | None = None,
        show_bot_styles: bool | None = None,
        independent_practice: bool | None = None,
    ) -> None:
        if auto_rebuy is not None:
            self.settings.auto_rebuy = auto_rebuy
        if auto_show_review is not None:
            self.settings.auto_show_review = auto_show_review
        if reveal_all_cards is not None:
            self.settings.reveal_all_cards = reveal_all_cards
        if teaching_mode is not None:
            self.settings.teaching_mode = teaching_mode
        if fixed_depth is not None:
            self.settings.fixed_depth = fixed_depth
        if show_bot_styles is not None:
            self.settings.show_bot_styles = show_bot_styles
        if independent_practice is not None:
            self.settings.independent_practice = independent_practice

    def rebuy_hero(self) -> None:
        h = self._require()
        if not h.terminal:
            raise ValueError("rebuy_only_after_terminal")
        hero = self.players[0]
        if hero.stack > 0:
            raise ValueError("hero_still_has_chips")
        hero.stack = self.recommended_buyin()
        self.session_rebuys += hero.stack

    def reset_session_stats(self) -> None:
        hero = self.players[0]
        self.completed_hands = 0
        self.session_net_history = []
        self.session_decisions = 0
        self.session_assisted_decisions = 0
        self.session_coach_events.clear()
        self.session_tags.clear()
        self.session_classes = {dim: {} for dim in ("position", "street", "pot_type", "stack")}
        self.hero_faced_bets = 0
        self.hero_folded_to_bets = 0
        self.session_start_value = hero.stack + hero.total_put_in
        self.session_rebuys = 0
        self.session_withdrawn = 0

    def _range_beliefs(self, observer: int) -> tuple[RangeBelief, ...]:
        h = self._require()
        observer_hole = self.players[observer].cards
        beliefs = []
        for target in self.players:
            if target.seat == observer or target.folded:
                continue
            beliefs.append(infer_range(
                observer_hole=observer_hole,
                board=tuple(h.board),
                target_seat=target.seat,
                policy=target.policy if self.table_style is None else None,
                position=self._position(target.seat),
                actions=h.action_log,
                table_style=self.table_style,
            ))
        return tuple(beliefs)

    def _contestable_call_pot(self, seat: int, facing: int) -> int:
        h = self._require()
        player = self.players[seat]
        if facing <= player.stack:
            return h.pot
        # A short all-in call can win chips only up to its resulting
        # contribution level. Folded chips still count at eligible levels.
        level = player.total_put_in + player.stack
        return sum(min(other.total_put_in, level) for other in self.players)

    def _facing_stack_behind(self, street_actions: list[dict[str, Any]], current_bet: int, facing: int) -> int | None:
        """Chips the player behind the current bet still has; ``None`` when there is nothing to call."""
        if not facing:
            return None
        bettor = next((event["seat"] for event in reversed(street_actions) if event["action"] in {"bet", "raise"}), None)
        if bettor is None and current_bet:
            # Nobody has bet yet this street: the amount to call is a blind.
            bettor = next((other.seat for other in self.players if other.street_put_in == current_bet), None)
        return self.players[bettor].stack if bettor is not None else None

    def _weighted_equity(self, seat: int, beliefs: tuple[RangeBelief, ...], *, samples: int):
        """Range equity for ``seat``; pot layers only matter when a stack is all in for less."""
        h = self._require()
        layers = self._projected_pot_layers(seat)
        return estimate_weighted_equity(
            self.players[seat].cards, tuple(h.board), beliefs, samples=samples,
            pot_layers=layers, hero_seat=seat if layers else None,
        )

    def _projected_call(self, seat: int) -> tuple[list[dict[str, Any]], int]:
        """``(pot layers, chips returned)`` as they would stand if everyone still able to act called now.

        Everyone still able to act is assumed to call the current bet in full,
        limited by the chips it has: a short stack that has not acted yet is
        capped at what it can call, exactly like a stack that is already all in
        for less, and a caller who is itself short only reaches its own limit
        while the seats behind it still pay the whole price. Dead money stays
        where it was put in, and the part of a bet nobody can match is returned
        when the street is collected. Layers therefore split wherever the
        showdown would split them under this one assumption.
        """
        h = self._require(); player = self.players[seat]
        call = min(max(0, h.current_bet - player.street_put_in), player.stack)
        here: dict[int, int] = {}  # what each seat will have put in on this street
        for other in self.players:
            if other.seat == seat:
                amount = other.street_put_in + call
            elif other.folded or other.all_in:
                amount = other.street_put_in  # dead money or a capped stack: nothing more can come
            else:
                # Owes the full price and pays as much of it as its chips allow.
                amount = min(h.current_bet, other.street_put_in + other.stack)
            here[other.seat] = amount
        # The part of a bet nobody else could match goes back to its owner when
        # the street is collected (_collect_unmatched_bets), so it is not a pot.
        paid = sorted(here.values())
        returned = 0
        if len(paid) > 1:
            returned = max(0, paid[-1] - paid[-2])
            here = {owner: min(amount, paid[-2]) for owner, amount in here.items()}
        projected = [
            _Projection(other.seat, other.total_put_in - other.street_put_in + here[other.seat], other.folded)
            for other in self.players
        ]
        return _build_pot_layers(projected), returned

    def _projected_pot_layers(self, seat: int) -> tuple[tuple[int, tuple[int, ...]], ...] | None:
        """Layers of ``_projected_call`` as ``(amount, eligible seats)``.

        ``None`` when every layer has the same contenders and the overall equity
        already is the right quantity.
        """
        layers, _ = self._projected_call(seat)
        if len(layers) <= 1:
            return None
        return tuple((layer["amount"], layer["eligible"]) for layer in layers)

    def _eligible_pot(self, seat: int) -> int | None:
        """Chips ``seat`` could win if it called now, under the same assumption.

        ``None`` when every layer has the same contenders and nothing will be
        returned, so the ordinary pot is the right basis for the call price.
        Otherwise the caller pays for a
        share of this amount only (a short stack beside it, or a bet that will
        be returned because nobody can match it), and both the layered equity
        and the call price must be read against it.
        """
        layers, returned = self._projected_call(seat)
        if len(layers) <= 1 and not returned:
            return None
        return sum(layer["amount"] for layer in layers if seat in layer["eligible"])

    def _policy_context(
        self,
        seat: int,
        beliefs: tuple[RangeBelief, ...],
        modeled_equity: float | None,
    ) -> BotContext:
        h = self._require(); player = self.players[seat]
        facing = h.current_bet - player.street_put_in
        raise_bounds = self._raise_bounds(seat)
        street_actions = [event for event in h.action_log if event["street"] == h.street]
        aggressive_actions = [event for event in h.action_log if event["action"] in {"bet", "raise"}]
        last_aggressor = aggressive_actions[-1]["seat"] if aggressive_actions else None
        calls_before = sum(event["action"] == "call" for event in street_actions)
        calls_after_raise = _street_calls_after_raise(street_actions)
        effective_stack = min(player.stack, max(
            (other.stack for other in self.players if other.seat != seat and not other.folded),
            default=0,
        ))
        return BotContext(
            seat=seat,
            hole_cards=player.cards,
            board=tuple(h.board),
            legal_actions=tuple(self.legal_actions(seat)),
            to_call=facing,
            big_blind=BIG_BLIND,
            min_raise_to=raise_bounds[0] if raise_bounds else None,
            max_raise_to=raise_bounds[1] if raise_bounds else None,
            pot=h.pot,
            street_put_in=player.street_put_in,
            position=self._position(seat),
            street=h.street,
            active_players=sum(not candidate.folded for candidate in self.players),
            aggression_count=sum(event["action"] in {"bet", "raise"} for event in street_actions),
            checks_before=sum(event["action"] == "check" for event in street_actions),
            calls_before=calls_before,
            last_action=street_actions[-1]["action"] if street_actions else None,
            has_initiative=last_aggressor == seat,
            modeled_equity=modeled_equity,
            range_confidence="medium" if any(belief.confidence != "低" for belief in beliefs) else "low",
            hero_tendency=self._hero_tendency() if seat != 0 else "neutral",
            hero_in_hand=not self.players[0].folded,
            remaining_stack=player.stack,
            contestable_pot=self._contestable_call_pot(seat, facing) if facing > player.stack else None,
            eligible_pot=self._eligible_pot(seat) if facing else None,
            limpers=max(0, calls_before - calls_after_raise),
            callers_after_raise=calls_after_raise,
            raise_sizes=tuple(event["amount"] for event in street_actions if event["action"] in {"bet", "raise"}),
            facing_stack_behind=self._facing_stack_behind(street_actions, h.current_bet, facing),
            table_style=self.table_style,
            effective_stack=effective_stack,
            called_first_raise=h.street == "preflop" and _called_first_raise(street_actions, seat),
            closes_action=h.pending == [seat],
        )

    def open_coach(self, kind: str) -> None:
        h = self._require()
        if not self.table_style or not self.settings.teaching_mode or not self.legal_actions(0):
            raise ValueError("no_active_coaching_decision")
        if "facts" not in h.pending_coach:
            h.pending_coach["facts"] = self._decision_facts(0)
        if kind == "hint":
            h.pending_coach["hint"] = True
        elif "answer" not in h.pending_coach:
            h.pending_coach["answer"] = self._safe_coach(0, h.pending_coach["facts"])

    def prepare_direct_coach(self) -> None:
        if self.table_style and self.settings.teaching_mode and not self.settings.independent_practice and self.legal_actions(0):
            try:
                self.open_coach("answer")
            except Exception:
                self._require().pending_coach["answer"] = self._coach_unavailable()

    def reveal_review(self, seat_id: str | None = None) -> None:
        h = self._require()
        if not h.terminal or (seat_id is None and self.table_style is None):
            raise ValueError("review_reveal_requires_terminal_hand")
        if seat_id is None:
            h.review_cards_revealed = True
            return
        seat = next((player.seat for player in self.players if player.policy and seat_id == f"bot-{player.seat}"), None)
        if seat is None:
            raise ValueError("review_reveal_invalid_seat")
        if seat not in h.review_revealed_seats:
            h.review_revealed_seats.append(seat)

    @staticmethod
    def _coach_unavailable() -> dict[str, str]:
        return {
            "status": "unavailable",
            "message": "教学建议暂不可用，你仍可按合法动作正常继续。",
            "disclaimer": "范围模型估计，非精确 GTO。",
        }

    def _safe_coach(self, seat: int, facts: dict[str, Any] | None = None) -> dict[str, Any]:
        try:
            return self._teaching_advice(seat, facts)
        except Exception:
            return self._coach_unavailable()

    def _teaching_advice(self, seat: int, facts: dict[str, Any] | None = None) -> dict[str, Any]:
        h = self._require(); player = self.players[seat]
        facts = self._decision_facts(seat) if facts is None else facts
        ranges = facts["range_summaries"]
        equity = facts["weighted_equity"] if ranges else None
        error_margin = facts["equity_ci_pct"]
        context = self._policy_context(seat, (), equity)
        decision = POLICIES["tag"].decide(context, Random(0))
        public_actions = {"bet": "raise"}
        mix_by_action: dict[str, float] = {}
        for action, probability in decision.probabilities.items():
            public_action = public_actions.get(action, action)
            mix_by_action[public_action] = mix_by_action.get(public_action, 0.0) + probability
        action_mix = [
            {"type": action, "percentage": round(probability * 100, 1)}
            for action, probability in mix_by_action.items()
        ]
        primary = max(action_mix, key=lambda item: item["percentage"])
        primary["percentage"] = round(primary["percentage"] + 100 - sum(item["percentage"] for item in action_mix), 1)
        primary_action = primary["type"]
        closes_river = h.street == "river" and h.pending == [seat]
        to_call = context.call_amount
        pot_odds = context.pot_odds
        spr = facts["spr"]
        evidence = [f"{context.position} · SPR {spr:.1f}" if spr is not None else context.position]
        if equity is not None:
            price_label = "可争底池赔率" if context.eligible_pot is not None else "底池赔率"
            evidence.append(
                f"范围权益 {equity * 100:.1f}% ± {error_margin:.1f}% · {price_label} {pot_odds * 100:.1f}%"
            )
        if "locked_split" in decision.factors:
            evidence.insert(0, "公共牌已是最大，任何对手都无法改善：必定平分")
        blockers = river_blockers(player.cards, tuple(h.board))
        if blockers.reasons:
            evidence.append(f"阻断牌：{blockers.reasons[0]}")
        elif not h.board:
            evidence.append("翻前依据手牌类别、位置与当前行动压力")
        else:
            evidence.append("翻后依据公开行动推断范围，不使用对手真实底牌")
        opponent_count = len(ranges)
        observed_actions = sum(item["public_actions"] for item in ranges)
        raiser_label = None
        if h.street == "river" and context.to_call and context.active_players == 2:
            last_aggression = next((
                event for event in reversed(h.action_log)
                if event["street"] == h.street and event["action"] in {"bet", "raise"}
            ), None)
            if last_aggression and last_aggression["action"] == "raise":
                raiser = self.players[last_aggression["seat"]]
                if raiser.seat != seat:
                    raiser_label = (
                        f"{raiser.name}（{ROLE_LABELS[raiser.policy]}）"
                        if self.table_style is None and raiser.policy else raiser.name
                    )
        reason = explain_recommendation(
            context, primary_action, decision.range_bucket, decision.factors, closes_river=closes_river,
            river_raiser=raiser_label,
        )
        basis = None
        if equity is not None and "locked_split" not in decision.factors:
            guidance = final_river_call(
                context, error_margin, closes_river=closes_river, river_raiser=raiser_label,
            )
            if guidance:
                price_action, reason = guidance
                basis = "river_price" if price_action else "river_borderline"
                primary_action = price_action or primary_action
        return {
            "status": "ready",
            "action_mix": action_mix,
            "primary_action": primary_action,
            **({"basis": basis} if basis else {}),
            "raise_to": decision.raise_to,
            "call_amount": to_call,
            "weighted_equity_pct": round(equity * 100, 1) if equity is not None else None,
            "equity_ci_pct": round(error_margin, 1) if equity is not None else None,
            "pot_odds_pct": round(pot_odds * 100, 1),
            "confidence": "中" if opponent_count <= 2 and observed_actions >= opponent_count * 2 else "低",
            "reason": reason,
            "evidence": evidence[:3],
            "disclaimer": "范围模型估计，非精确 GTO。",
            **({"public_facts": facts["public"], "river_showdown": facts.get("river_showdown"),
                "table_style": facts["table_style"]} if self.table_style else {}),
        }

    def _decision_facts(self, seat: int) -> dict[str, Any]:
        h = self._require(); player = self.players[seat]
        facing = max(0, h.current_bet - player.street_put_in)
        # A short stack only commits what it has; review, odds and loss share this cost.
        to_call = min(facing, player.stack)
        contestable_pot = self._contestable_call_pot(seat, facing)
        eligible = self._eligible_pot(seat) if facing else None
        opponents = [other.stack for other in self.players if other.seat != seat and not other.folded]
        effective_stack = min(player.stack, max(opponents, default=player.stack))
        street_actions = [event for event in h.action_log if event["street"] == h.street]
        beliefs = self._range_beliefs(seat)
        board = tuple(h.board)
        exact = None
        if (self.table_style and h.street == "river" and h.pending == [seat] and to_call
                and len(beliefs) == 1 and self._projected_pot_layers(seat) is None):
            exact = river_showdown(player.cards, board, beliefs[0])
        weighted_equity = self._weighted_equity(seat, beliefs, samples=160) if beliefs and not exact else None
        range_summaries = [
            belief.public_summary(self.players[belief.target_seat].name)
            for belief in beliefs
        ]
        blocker_profile = river_blockers(player.cards, board)
        winnable = eligible if eligible is not None else contestable_pot + to_call
        price = to_call / winnable if to_call and winnable else 0.0
        facts = {
            "index": len(h.decision_snapshots) + 1,
            "street": h.street,
            "position": self._position(seat),
            "pot": h.pot,
            "to_call": to_call,
            "contestable_pot": contestable_pot,
            "eligible_pot": eligible,
            # Price of the call against what it can actually win; the same basis
            # the layered equity uses, so the two can be compared directly.
            "pot_odds": price,
            "effective_stack": effective_stack,
            "spr": effective_stack / h.pot if h.pot else None,
            "hole_cards": list(player.cards),
            "board": list(h.board),
            "legal_actions": list(self.legal_actions(seat)),
            "prior_actions": [dict(event) for event in h.action_log],
            "aggression_count": sum(event["action"] in {"bet", "raise"} for event in street_actions),
            "range_model_version": PUBLIC_STYLE_VERSION if self.table_style else MODEL_VERSION,
            "range_summaries": range_summaries,
            "weighted_equity": exact["equity"] if exact else weighted_equity.equity if weighted_equity else 1.0,
            "equity_samples": exact["combinations"] if exact else weighted_equity.samples if weighted_equity else 160,
            "equity_ci_pct": weighted_equity.ci_pct if weighted_equity else 0.0,
            "blocker_reasons": list(blocker_profile.reasons),
            "blocker_bluff_score": blocker_profile.bluff_score,
            "blocker_catch_score": blocker_profile.bluff_catch_score,
        }
        if self.table_style:
            facts["table_style"] = asdict(self.table_style)
            facts["river_showdown"] = exact
            facts["public"] = {
                "winnable_pot": winnable, "to_call": to_call, "pot_odds_pct": round(price * 100, 1),
                "behind": [self.players[index].name for index in h.pending[1:]],
                "opponents": [
                    {"name": other.name, "position": self._position(other.seat),
                     "effective_stack": min(player.stack, other.stack), "all_in": other.all_in}
                    for other in self.players if other.seat != seat and not other.folded
                ],
            }
        return facts

    def _decision_snapshot(self, seat: int, action: str, amount: int | None) -> dict[str, Any]:
        h = self._require()
        facts = h.pending_coach.get("facts") or self._decision_facts(seat)
        elapsed_ms = None
        if self.hero_turn_started_at is not None:
            elapsed_ms = max(0, round((monotonic() - self.hero_turn_started_at) * 1000))
        chosen_amount = None
        if action == "call":
            chosen_amount = facts["to_call"]
        elif action in {"bet", "raise"}:
            bounds = self._raise_bounds(seat)
            chosen_amount = amount if amount is not None else (bounds[0] if bounds else None)
        record = {**facts, "chosen_action": action, "chosen_amount": chosen_amount, "decision_ms": elapsed_ms,
                  "assisted": self.settings.teaching_mode}
        if self.table_style:
            answer = h.pending_coach.get("answer") or {}
            saw_answer = answer.get("status") == "ready"
            saw_hint = bool(h.pending_coach.get("hint"))
            record.update(assisted=saw_hint or saw_answer, coach={"hint": saw_hint, "answer": saw_answer, "used": False})
        return record

    def _review_decision(self, snapshot: dict[str, Any]) -> dict[str, Any]:
        action_labels = {"fold": "弃牌", "check": "过牌", "call": "跟注", "bet": "下注", "raise": "加注"}
        street_labels = {"preflop": "翻牌前", "flop": "翻牌", "turn": "转牌", "river": "河牌"}
        attention: list[str] = []
        if snapshot["street"] == "preflop" and snapshot["chosen_action"] == "call" and snapshot["aggression_count"] == 0:
            attention.append("翻前跟入：复盘时比较加注或弃牌")
        if snapshot["chosen_action"] == "call" and snapshot["pot_odds"] >= 0.35:
            attention.append("高价格跟注")
        equity = snapshot["weighted_equity"]
        ci = snapshot["equity_ci_pct"] / 100
        lower, upper = max(0.0, equity - ci), min(1.0, equity + ci)
        if snapshot["to_call"]:
            if upper < snapshot["pot_odds"]:
                if snapshot["street"] == "river":
                    recommended = "模型偏向弃牌"
                else:
                    # Cards remain to come; instant equity alone ignores implied
                    # odds, so a raw fold verdict would overstate confidence.
                    recommended = "即时赔率不足：跟注需隐含赔率或位置补偿"
            elif lower >= snapshot["pot_odds"]:
                recommended = "模型权益覆盖即时赔率"
            else:
                recommended = "临界决策：范围误差可能改变答案"
        elif equity >= 0.68:
            recommended = "检查价值下注或加注尺度"
        elif equity <= 0.28:
            recommended = "默认偏向过牌；主动下注需要弃牌率依据"
        else:
            recommended = "中等权益：结合范围优势选择过牌或小尺度"
        if (
            snapshot["chosen_action"] == "call"
            and upper < snapshot["pot_odds"]
            and snapshot["street"] == "river"
        ):
            attention.append("模型范围下跟注可能偏宽")
        if snapshot["chosen_action"] == "fold" and lower > snapshot["pot_odds"] + 0.08:
            attention.append("模型范围下弃牌可能偏紧")
        if (
            snapshot["chosen_action"] in {"bet", "raise"}
            and equity < 0.28
            and not snapshot["blocker_reasons"]
        ):
            attention.append("低权益主动下注且缺少明显阻断牌")
        opponent_count = len(snapshot["range_summaries"])
        public_actions = sum(item["public_actions"] for item in snapshot["range_summaries"])
        model_confidence = "中" if opponent_count <= 2 and public_actions >= opponent_count * 2 else "低"
        return {
            "index": snapshot["index"],
            "street": street_labels[snapshot["street"]],
            "position": snapshot["position"],
            "pot": snapshot["pot"],
            "to_call": snapshot["to_call"],
            "pot_odds_pct": round(snapshot["pot_odds"] * 100, 1),
            "effective_stack": snapshot["effective_stack"],
            "spr": round(snapshot["spr"], 1) if snapshot["spr"] is not None else None,
            "hole_cards": [_display_card(card) for card in snapshot["hole_cards"]],
            "board": [_display_card(card) for card in snapshot["board"]],
            "action": action_labels[snapshot["chosen_action"]],
            "amount": snapshot["chosen_amount"],
            "assisted": snapshot["assisted"],
            "decision_ms": snapshot["decision_ms"],
            "attention": attention,
            "weighted_equity_pct": round(equity * 100, 1),
            "equity_samples": snapshot["equity_samples"],
            "equity_ci_pct": round(snapshot["equity_ci_pct"], 1),
            "model_confidence": model_confidence,
            "recommended": recommended,
            "range_summaries": snapshot["range_summaries"],
            "blocker_reasons": snapshot["blocker_reasons"],
            **({"public_facts": snapshot["public"], "river_showdown": snapshot.get("river_showdown"),
                "coach": snapshot.get("coach")} if "public" in snapshot else {}),
        }


def _street_calls_after_raise(street_events: list[dict[str, Any]]) -> int:
    """Count calls made after the first bet/raise among the street's logged events."""
    seen_raise = False
    count = 0
    for event in street_events:
        if event["action"] in {"bet", "raise"}:
            seen_raise = True
        elif event["action"] == "call" and seen_raise:
            count += 1
    return count


def _called_first_raise(street_actions: list[dict[str, Any]], seat: int) -> bool:
    return any(event["seat"] == seat and event["action"] == "call" and event.get("aggression_before") == 1
               for event in street_actions)


def _split_awards(amount: int, winners: list[int]) -> list[tuple[int, int, bool]]:
    share, remainder = divmod(amount, len(winners))
    return [(seat, share + (index < remainder), index < remainder) for index, seat in enumerate(winners)]


def _build_pot_layers(players: list[Player]) -> list[dict[str, Any]]:
    """Split committed chips into independently awardable main/side pots."""
    levels = sorted({player.total_put_in for player in players if player.total_put_in > 0})
    layers: list[dict[str, Any]] = []
    previous = 0
    for level in levels:
        contributors = [player for player in players if player.total_put_in >= level]
        amount = (level - previous) * len(contributors)
        eligible = tuple(player.seat for player in contributors if not player.folded)
        if amount and eligible:
            if layers and layers[-1]["eligible"] == eligible:
                layers[-1]["amount"] += amount
            else:
                layers.append({"amount": amount, "eligible": eligible})
        previous = level
    return layers


def _display_card(card: str) -> str:
    return f"{card[0]}{SUIT_SYMBOLS[card[1]]}"
