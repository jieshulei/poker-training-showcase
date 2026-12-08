"""M3e production shadow boundary for legal actions and street transitions.

The production table keeps running on :mod:`app.engine`.  This module drives a
pinned PokerKit 0.7.4 cash-game state in lockstep purely as a *shadow of
record* for the card-independent rule facts validated by
:mod:`app.rules_differential`: the acting seat, street transitions, chips and
the current actor's legal action envelope.  A PokerKit ``State`` never leaves
this module — callers only ever receive the frozen, primitive-only
:class:`MirrorFacts`; on any PokerKit-side problem the table fails closed and
keeps serving the internal engine's result.
"""
from __future__ import annotations

from dataclasses import dataclass
from typing import Optional

from pokerkit import State

from .engine import BIG_BLIND, SMALL_BLIND, PokerTable
from .pokerkit_contract import create_cash_state

_STREET_INDEX = {"preflop": 0, "flop": 1, "turn": 2, "river": 3}


@dataclass(frozen=True)
class MirrorFacts:
    """Card-independent rule facts in the table's internal seat order."""

    street_index: Optional[int]
    actor: Optional[int]
    terminal: bool
    end_reason: Optional[str]
    stacks: tuple[int, ...]
    street_bets: tuple[int, ...]
    folded: tuple[bool, ...]
    all_in: tuple[bool, ...]
    pot: int
    can_fold: bool
    can_check_call: bool
    can_raise: bool
    call_amount: int
    min_raise_to: Optional[int]
    max_raise_to: Optional[int]


def _folded_from_operations(state: State, player_count: int) -> tuple[bool, ...]:
    folded = [False] * player_count
    for operation in state.operations:
        if type(operation).__name__ == "Folding":
            folded[int(operation.player_index)] = True
    return tuple(folded)


class ProductionRulesMirror:
    """Owns one PokerKit state per hand and exposes plain facts only."""

    def __init__(self, preblind_stacks: tuple[int, ...], sb_seat: int):
        self.n = len(preblind_stacks)
        self.sb_seat = sb_seat
        self.preblind_stacks = preblind_stacks
        pk_stacks = tuple(preblind_stacks[(pk + sb_seat) % self.n] for pk in range(self.n))
        blinds = (SMALL_BLIND, BIG_BLIND, *((0,) * (self.n - 2)))
        self._state: State = create_cash_state(
            player_count=self.n, starting_stacks=pk_stacks, blinds=blinds,
        )

    def _to_pk(self, internal_seat: int) -> int:
        return (internal_seat - self.sb_seat) % self.n

    def _to_internal(self, pk_seat: Optional[int]) -> Optional[int]:
        return None if pk_seat is None else (pk_seat + self.sb_seat) % self.n

    def _internal_order(self, values) -> tuple:
        # Internal seat i maps to PokerKit seat (i - sb); invert that so the
        # returned vector is indexed by internal seat.
        return tuple(values[(i - self.sb_seat) % self.n] for i in range(self.n))

    def apply(self, internal_seat: int, action: str, target: Optional[int]) -> None:
        """Feed one already-validated internal action to the shadow state."""
        state = self._state
        if action == "fold":
            state.fold()
        elif action in {"check", "call"}:
            state.check_or_call()
        else:
            assert target is not None
            state.complete_bet_or_raise_to(target)

    def facts(self) -> MirrorFacts:
        state = self._state
        terminal = not bool(state.status)
        actor_pk = state.actor_index
        stacks = tuple(int(v) for v in self._internal_order(state.stacks))
        street_bets = tuple(int(v) for v in self._internal_order(state.bets))
        folded_pk = _folded_from_operations(state, self.n)
        folded = self._internal_order(folded_pk)
        all_in_pk = tuple(
            bool(standing) and stack == 0
            for standing, stack in zip(state.statuses, state.stacks)
        )
        all_in = self._internal_order(all_in_pk)
        can_fold = can_check_call = can_raise = False
        call_amount = 0
        min_to: Optional[int] = None
        max_to: Optional[int] = None
        if actor_pk is not None and not terminal:
            # Warning-free fold legality: a fold is meaningful only when the
            # actor faces a larger bet (cash State.can_fold warns otherwise).
            can_fold = int(state.bets[actor_pk]) < int(max(state.bets))
            can_check_call = bool(state.can_check_or_call())
            can_raise = bool(state.can_complete_bet_or_raise_to())
            call_amount = int(state.checking_or_calling_amount)
            min_to = state.min_completion_betting_or_raising_to_amount
            max_to = state.max_completion_betting_or_raising_to_amount
        end_reason: Optional[str] = None
        if terminal:
            end_reason = "fold" if state.folded_status else "showdown"
        return MirrorFacts(
            street_index=None if terminal else state.street_index,
            actor=self._to_internal(actor_pk),
            terminal=terminal,
            end_reason=end_reason,
            stacks=stacks,
            street_bets=street_bets,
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


def compare_table_to_mirror(table: PokerTable, facts: MirrorFacts) -> list[str]:
    """Card-independent consistency check; empty list means agreement.

    Final stacks are card-dependent at a showdown (independently shuffled
    decks) and are therefore compared strictly only for fold terminals.
    """
    h = table._require()
    diffs: list[str] = []
    internal_actor = h.pending[0] if h.pending else None
    if internal_actor != facts.actor:
        diffs.append(f"actor: internal={internal_actor} mirror={facts.actor}")
    internal_street = None if h.terminal else _STREET_INDEX[h.street]
    if internal_street != facts.street_index:
        diffs.append(f"street: internal={internal_street} mirror={facts.street_index}")
    if h.terminal != facts.terminal:
        diffs.append(f"terminal: internal={h.terminal} mirror={facts.terminal}")
    internal_bets = tuple(p.street_put_in for p in table.players)
    if internal_bets != facts.street_bets:
        diffs.append(f"street_bets: internal={internal_bets} mirror={facts.street_bets}")
    internal_folded = tuple(p.folded for p in table.players)
    if internal_folded != facts.folded:
        diffs.append(f"folded: internal={internal_folded} mirror={facts.folded}")
    # all-in flags are settled/cleared differently once the hand terminates;
    # they are only meaningful while betting is live.
    if not h.terminal:
        internal_allin = tuple(p.all_in for p in table.players)
        if internal_allin != facts.all_in:
            diffs.append(f"all_in: internal={internal_allin} mirror={facts.all_in}")
    if h.pot != facts.pot:
        diffs.append(f"pot: internal={h.pot} mirror={facts.pot}")
    compare_stacks = not (
        h.terminal
        and facts.terminal
        and (h.result or {}).get("reason") == "showdown"
        and facts.end_reason == "showdown"
    )
    if compare_stacks:
        internal_stacks = tuple(p.stack for p in table.players)
        if internal_stacks != facts.stacks:
            diffs.append(f"stacks: internal={internal_stacks} mirror={facts.stacks}")
    if internal_actor is not None and not h.terminal:
        legal = table.legal_actions(internal_actor)
        player = table.players[internal_actor]
        facing = max(0, h.current_bet - player.street_put_in)
        internal_call = min(facing, player.stack)
        internal_can_fold = "fold" in legal
        internal_can_call = "check" in legal or "call" in legal
        bounds = table._raise_bounds(internal_actor)
        checks = (
            ("can_fold", internal_can_fold, facts.can_fold),
            ("can_check_call", internal_can_call, facts.can_check_call),
            ("can_raise", bounds is not None, facts.can_raise),
            ("call_amount", internal_call, facts.call_amount),
            ("min_raise_to", None if bounds is None else bounds[0], facts.min_raise_to),
            ("max_raise_to", None if bounds is None else bounds[1], facts.max_raise_to),
        )
        for name, left, right in checks:
            if left != right:
                diffs.append(f"{name}: internal={left!r} mirror={right!r}")
    return diffs
