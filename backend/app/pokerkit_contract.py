"""Narrow, tested boundary for the future PokerKit-backed rules adapter.

The production table still uses ``app.engine``.  Keeping PokerKit construction
here prevents its version-specific API from leaking into HTTP or bot policy
code while M2 migration work is incremental.
"""

from dataclasses import dataclass

from pokerkit import Automation, Mode, NoLimitTexasHoldem, State

CHIPS_PER_BB = 100
DEFAULT_STACK_BB = 400

FULL_HAND_AUTOMATIONS = tuple(Automation)


@dataclass(frozen=True)
class RulesContractSnapshot:
    actor_index: int | None
    stacks: tuple[int, ...]
    bets: tuple[int, ...]
    pot: int
    min_raise_to: int | None
    max_raise_to: int | None
    can_fold: bool
    can_check_or_call: bool
    can_raise: bool


def create_cash_state(
    *,
    player_count: int = 6,
    starting_stacks: tuple[int, ...] | None = None,
    blinds: tuple[int, ...] | None = None,
) -> State:
    """Create the pinned PokerKit 0.7.4 NLHE cash-game state.

    Seat zero posts the small blind and seat one posts the big blind.  Button
    rotation and observer-facing seat names remain responsibilities of the
    outer table adapter.
    """

    if player_count < 2 or player_count > 9:
        raise ValueError("player_count must be between 2 and 9")

    stacks = starting_stacks or (DEFAULT_STACK_BB * CHIPS_PER_BB,) * player_count
    blind_values = blinds or (50, 100, *((0,) * (player_count - 2)))
    if len(stacks) != player_count or len(blind_values) != player_count:
        raise ValueError("stack and blind vectors must match player_count")
    if any(stack <= 0 for stack in stacks):
        raise ValueError("starting stacks must be positive")

    return NoLimitTexasHoldem.create_state(
        FULL_HAND_AUTOMATIONS,
        True,
        0,
        blind_values,
        CHIPS_PER_BB,
        stacks,
        player_count,
        mode=Mode.CASH_GAME,
    )


def contract_snapshot(state: State) -> RulesContractSnapshot:
    """Return only the rule facts the future engine adapter may depend on."""

    actor = state.actor_index
    # Cash-game State.can_fold() emits "no reason to fold" while still
    # returning True when the actor already matches; derive the meaningful
    # fold legality warning-free (a fold needs a larger outstanding bet).
    can_fold = actor is not None and int(state.bets[actor]) < int(max(state.bets))
    return RulesContractSnapshot(
        actor_index=actor,
        stacks=tuple(state.stacks),
        bets=tuple(state.bets),
        pot=state.total_pot_amount,
        min_raise_to=state.min_completion_betting_or_raising_to_amount,
        max_raise_to=state.max_completion_betting_or_raising_to_amount,
        can_fold=can_fold,
        can_check_or_call=bool(state.can_check_or_call()),
        can_raise=bool(state.can_complete_bet_or_raise_to()),
    )
