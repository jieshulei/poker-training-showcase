"""M3e lockstep differential harness between the internal engine and PokerKit.

The production table still runs :mod:`app.engine`.  This module is an offline
verification oracle: it drives the internal ``PokerTable`` and a pinned
PokerKit 0.7.4 cash-game ``State`` through the *same* scripted action sequence
and compares a normalized, seat-aligned rule projection after every action.

Nothing here is exposed over HTTP and a PokerKit ``State`` never leaves the
module.  Each engine shuffles its own deck, so card-dependent showdown awards
cannot be compared: at a showdown terminal the harness skips final stacks
(which depend on board/hole cards) while still comparing every card-independent
fact.  Fold terminals are card-independent, so final stacks are compared
strictly there.  Who folded is reconstructed from the operation log because
PokerKit's live ``statuses`` vector also marks mucked/killed hands at terminal.
"""
from __future__ import annotations

from dataclasses import dataclass
from random import Random
from typing import Callable, Optional

from pokerkit import State

from .engine import Hand, Player, PokerTable, _build_pot_layers
from .pokerkit_contract import create_cash_state

STREET_INDEX = {"preflop": 0, "flop": 1, "turn": 2, "river": 3}


@dataclass(frozen=True)
class RulesProjection:
    """Seat-aligned rule facts. All per-seat vectors use PokerKit seat order,
    where seat 0 posts the small blind and seat 1 the big blind."""

    street: Optional[int]
    actor: Optional[int]
    terminal: bool
    end_reason: Optional[str]
    stacks: tuple[int, ...]
    street_bets: tuple[int, ...]
    contributions: tuple[int, ...]
    folded: tuple[bool, ...]
    all_in: tuple[bool, ...]
    pot: int
    can_fold: bool
    can_check_call: bool
    can_raise: bool
    call_amount: int
    min_raise_to: Optional[int]
    max_raise_to: Optional[int]


def _aligned_order(n: int, sb_seat: int) -> list[int]:
    """Internal seat for each PokerKit index."""
    return [(pk + sb_seat) % n for pk in range(n)]


def _pokerkit_folded(state: State) -> tuple[bool, ...]:
    """True fold vector at any point, including terminal.

    ``state.statuses`` conflates folds with hands PokerKit kills/mucks at
    showdown, so the fold set is reconstructed from the recorded Folding
    operations instead.
    """
    folded = [False] * state.player_count
    for operation in state.operations:
        if type(operation).__name__ == "Folding":
            folded[int(operation.player_index)] = True
    return tuple(folded)


def _pokerkit_can_fold(state: State, actor: int) -> bool:
    """Warning-free copy of PokerKit's *meaningful* fold legality.

    In cash games ``State.can_fold()`` returns True (while emitting
    "There is no reason for this player to fold") when the actor already matches
    the outstanding bet.  That warning marks a nonsensical fold rather than a
    legal option: a fold is a real choice exactly when the actor faces a larger
    bet, i.e. ``bets[actor] < max(bets)`` — the same rule as the internal
    engine.  Computing the condition directly avoids triggering the warning
    without dropping the ``can_fold`` comparison.
    """
    return int(state.bets[actor]) < int(max(state.bets))


def project_pokerkit(state: State, starting_stacks: tuple[int, ...]) -> RulesProjection:
    terminal = not bool(state.status)
    actor = state.actor_index
    stacks = tuple(int(value) for value in state.stacks)
    street_bets = tuple(int(value) for value in state.bets)
    contributions = tuple(start - now for start, now in zip(starting_stacks, stacks))
    folded = _pokerkit_folded(state)
    all_in = tuple(
        bool(standing) and stack == 0
        for standing, stack in zip(state.statuses, stacks)
    )
    can_fold = can_check_call = can_raise = False
    call_amount = 0
    min_to: Optional[int] = None
    max_to: Optional[int] = None
    if actor is not None and not terminal:
        can_fold = _pokerkit_can_fold(state, actor)
        can_check_call = bool(state.can_check_or_call())
        can_raise = bool(state.can_complete_bet_or_raise_to())
        call_amount = int(state.checking_or_calling_amount)
        min_to = state.min_completion_betting_or_raising_to_amount
        max_to = state.max_completion_betting_or_raising_to_amount
    end_reason: Optional[str] = None
    if terminal:
        end_reason = "fold" if state.folded_status else "showdown"
    return RulesProjection(
        street=None if terminal else state.street_index,
        actor=actor,
        terminal=terminal,
        end_reason=end_reason,
        stacks=stacks,
        street_bets=street_bets,
        contributions=contributions,
        folded=folded,
        all_in=all_in,
        pot=int(state.total_pot_amount),
        can_fold=can_fold,
        can_check_call=can_check_call,
        can_raise=can_raise,
        call_amount=call_amount,
        min_raise_to=min_to,
        max_raise_to=max_to,
    )


def project_internal(table: PokerTable, starting_stacks: tuple[int, ...]) -> RulesProjection:
    h: Hand = table.hand
    n = len(table.players)
    sb_seat = (h.dealer + 1) % n
    order = _aligned_order(n, sb_seat)
    by_internal = {pk: seat for pk, seat in enumerate(order)}

    def reorder(attr: Callable[[Player], object]) -> tuple:
        return tuple(attr(table.players[by_internal[pk]]) for pk in range(n))

    actor_internal = h.pending[0] if h.pending else None
    actor = None if actor_internal is None else (actor_internal - sb_seat) % n
    can_fold = can_check_call = can_raise = False
    call_amount = 0
    min_to: Optional[int] = None
    max_to: Optional[int] = None
    if actor_internal is not None and not h.terminal:
        legal = table.legal_actions(actor_internal)
        player = table.players[actor_internal]
        facing = max(0, h.current_bet - player.street_put_in)
        # A short stack only commits the chips it actually has.
        call_amount = min(facing, player.stack)
        can_fold = "fold" in legal
        can_check_call = "check" in legal or "call" in legal
        bounds = table._raise_bounds(actor_internal)
        can_raise = bounds is not None
        if bounds is not None:
            min_to, max_to = bounds
    end_reason = h.result["reason"] if h.terminal and h.result else None
    return RulesProjection(
        street=None if h.terminal else STREET_INDEX[h.street],
        actor=actor,
        terminal=bool(h.terminal),
        end_reason=end_reason,
        stacks=reorder(lambda p: p.stack),
        street_bets=reorder(lambda p: p.street_put_in),
        contributions=reorder(lambda p: starting_stacks[p.seat] - p.stack),
        folded=reorder(lambda p: p.folded),
        all_in=reorder(lambda p: p.all_in),
        pot=h.pot,
        can_fold=can_fold,
        can_check_call=can_check_call,
        can_raise=can_raise,
        call_amount=call_amount,
        min_raise_to=min_to,
        max_raise_to=max_to,
    )


# Fields that are only meaningful before awards settle the hand.
_PRE_SETTLEMENT_FIELDS = ("street", "contributions", "all_in")
_COMPARED_FIELDS = (
    "street", "actor", "terminal", "end_reason", "stacks", "street_bets",
    "contributions", "folded", "all_in", "pot", "can_fold", "can_check_call",
    "can_raise", "call_amount", "min_raise_to", "max_raise_to",
)


def projection_diff(internal: RulesProjection, oracle: RulesProjection) -> list[str]:
    """Return human-readable mismatches; empty list means the projections agree."""
    mismatches: list[str] = []
    for field in _COMPARED_FIELDS:
        if internal.terminal and field in _PRE_SETTLEMENT_FIELDS:
            continue
        # Final stacks at a showdown depend on the independently shuffled board
        # and hole cards; they are compared strictly for fold terminals only.
        if (
            field == "stacks"
            and internal.terminal
            and oracle.terminal
            and internal.end_reason == "showdown"
            and oracle.end_reason == "showdown"
        ):
            continue
        left = getattr(internal, field)
        right = getattr(oracle, field)
        if left != right:
            mismatches.append(f"{field}: internal={left!r} pokerkit={right!r}")
    return mismatches


def side_pot_diff(table: PokerTable, state: State) -> list[str]:
    """Compare aggregated main/side-pot amounts and eligibility once PokerKit
    has materialized awardable pots with positive amounts. Card-independent."""
    # PokerKit only materializes pots when a betting round closes and chips
    # are collected; compare solely at that boundary (the internal engine has
    # just zeroed street bets) so current-street live wagers never leak in.
    if any(player.street_put_in for player in table.players):
        return []
    pk_pots = list(state.pots)
    oracle_summary: dict[frozenset[int], int] = {}
    for pot in pk_pots:
        eligible = frozenset(int(index) for index in pot.player_indices)
        oracle_summary[eligible] = oracle_summary.get(eligible, 0) + int(pot.amount)
    # PokerKit exposes empty in-progress pot layers before chips are collected;
    # there is nothing materialized to compare until at least one holds chips.
    if len(pk_pots) < 2 or not any(amount > 0 for amount in oracle_summary.values()):
        return []
    h: Hand = table.hand
    n = len(table.players)
    sb_seat = (h.dealer + 1) % n

    internal_summary: dict[frozenset[int], int] = {}
    for layer in _build_pot_layers(table.players):
        eligible = frozenset((seat - sb_seat) % n for seat in layer["eligible"])
        # A singleton layer is the actor's unmatched live bet: PokerKit trims
        # it at bet collection and never materializes it as an awardable pot.
        if len(eligible) < 2:
            continue
        internal_summary[eligible] = internal_summary.get(eligible, 0) + layer["amount"]

    diffs: list[str] = []
    if internal_summary != oracle_summary:
        diffs.append(f"side_pots: internal={internal_summary!r} pokerkit={oracle_summary!r}")
    if sum(internal_summary.values()) != sum(oracle_summary.values()):
        diffs.append(
            f"side_pot_total: layers={sum(internal_summary.values())} "
            f"pokerkit={sum(oracle_summary.values())}"
        )
    return diffs


class DifferentialHand:
    """Drive one internal hand and one PokerKit hand in lockstep."""

    def __init__(self, seed: int, stacks_internal: tuple[int, ...]):
        if any(stack <= 0 for stack in stacks_internal):
            raise ValueError("differential stacks must be positive")
        self.seed = seed
        self.table = PokerTable(seed)
        n = len(self.table.players)
        if len(stacks_internal) != n:
            raise ValueError(f"expected {n} stacks, got {len(stacks_internal)}")
        for player, stack in zip(self.table.players, stacks_internal):
            player.stack = stack
        self.starting_internal = tuple(stacks_internal)
        self.sb_seat = 1
        # Atomic, rule-only lockstep: suppress bot auto-play and heavyweight
        # teaching/review snapshots that are irrelevant to rule comparison.
        self.table._advance_bots = lambda: None  # type: ignore[method-assign]
        self.table._decision_snapshot = lambda seat, action, amount: {}  # type: ignore[method-assign]
        self.table._archive_session_review = lambda: None  # type: ignore[method-assign]
        pk_stacks = tuple(stacks_internal[(pk + self.sb_seat) % n] for pk in range(n))
        blinds = (50, 100, *((0,) * (n - 2)))
        self.state = create_cash_state(
            player_count=n, starting_stacks=pk_stacks, blinds=blinds,
        )
        self.starting_pk = pk_stacks
        self.table.new_hand(seed, manage_buyins=False)
        self.steps = 0

    def projections(self) -> tuple[RulesProjection, RulesProjection]:
        return (
            project_internal(self.table, self.starting_internal),
            project_pokerkit(self.state, self.starting_pk),
        )

    def diff(self) -> list[str]:
        internal, oracle = self.projections()
        return projection_diff(internal, oracle) + side_pot_diff(self.table, self.state)

    def _apply_pokerkit(self, action: str, target: Optional[int]) -> None:
        if action == "fold":
            self.state.fold()
        elif action in {"check", "call"}:
            self.state.check_or_call()
        else:
            assert target is not None
            self.state.complete_bet_or_raise_to(target)

    def step(self, action: str, amount: Optional[int] = None) -> list[str]:
        h = self.table.hand
        actor = h.pending[0]
        target = amount
        if action in {"bet", "raise"} and target is None:
            bounds = self.table._raise_bounds(actor)
            assert bounds is not None
            target = bounds[0]
        self._apply_pokerkit(action, target)
        self.table.act(actor, action, target)
        self.steps += 1
        return self.diff()

    def random_walk(self, rng: Random, *, max_steps: int = 240) -> list[str]:
        """Play to terminal with deterministic legal actions, comparing after
        every decision point and after every action. Raises on first mismatch."""
        while not self.table.hand.terminal:
            before = self.diff()
            if before:
                raise AssertionError("pre-action mismatch: " + "; ".join(before))
            h = self.table.hand
            actor = h.pending[0]
            legal = self.table.legal_actions(actor)
            bounds = self.table._raise_bounds(actor)
            action, amount = self._choose(rng, legal, bounds, actor)
            diffs = self.step(action, amount)
            if diffs:
                raise AssertionError(
                    f"post-action {action} {amount} by seat {actor}: " + "; ".join(diffs)
                )
            if self.steps > max_steps:
                raise AssertionError(f"seed {self.seed} did not terminate within {max_steps} steps")
        return self._terminal_checks()

    def _choose(
        self,
        rng: Random,
        legal: list[str],
        bounds: Optional[tuple[int, int]],
        actor: int,
    ) -> tuple[str, Optional[int]]:
        aggressive = [action for action in legal if action in {"bet", "raise"}]
        can_fold = "fold" in legal
        passive = "check" if "check" in legal else "call"
        roll = rng.random()
        if aggressive and roll < 0.38:
            minimum, maximum = bounds  # type: ignore[misc]
            # Exercise min raises, all-ins and an in-between size.
            midpoint = minimum + (maximum - minimum) // 2
            target = rng.choice([minimum, maximum, midpoint, maximum])
            target = max(minimum, min(maximum, int(target)))
            return aggressive[0], target
        if can_fold and roll >= 0.82:
            return "fold", None
        return passive, None

    def _terminal_checks(self) -> list[str]:
        internal, oracle = self.projections()
        diffs = projection_diff(internal, oracle)
        if diffs:
            raise AssertionError("terminal mismatch: " + "; ".join(diffs))
        total = sum(self.starting_internal)
        if sum(internal.stacks) != total:
            raise AssertionError(f"internal chips not conserved: {sum(internal.stacks)} != {total}")
        if sum(oracle.stacks) != total:
            raise AssertionError(f"pokerkit chips not conserved: {sum(oracle.stacks)} != {total}")
        reason = self.table.hand.result["reason"] if self.table.hand.result else None
        if internal.end_reason != oracle.end_reason:
            raise AssertionError(
                f"terminal reason differs: internal={internal.end_reason} pokerkit={oracle.end_reason}"
            )
        if reason == "fold":
            # Fold settlements are card-independent: final stacks must agree.
            if internal.stacks != oracle.stacks:
                raise AssertionError(
                    f"fold final stacks differ: internal={internal.stacks} pokerkit={oracle.stacks}"
                )
        return [reason or "unknown", self.steps]


def random_stacks(rng: Random, n: int = 6) -> tuple[int, ...]:
    """Small, sometimes unequal stacks so all-ins and side pots occur often."""
    profiles = [
        tuple(rng.randint(200, 2_000) for _ in range(n)),
        (rng.randint(200, 600),) * n,
        tuple(sorted(rng.randint(200, 1_500) for _ in range(n))),
    ]
    stacks = rng.choice(profiles)
    # Round to whole chips and keep everyone above the big blind.
    return tuple(max(150, int(stack)) for stack in stacks)
