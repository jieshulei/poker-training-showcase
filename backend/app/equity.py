"""Deterministic Monte Carlo equity used as a postflop sanity guard.

Opponents are sampled from an explicitly broad unknown-card range.  The value
is model-dependent and must never be presented as exact GTO EV.
"""
from __future__ import annotations

from functools import lru_cache
from hashlib import blake2b
from itertools import combinations
from random import Random

RANKS = "23456789TJQKA"
SUITS = "cdhs"


def _five_rank(cards: tuple[str, ...]) -> tuple[int, ...]:
    values = sorted((RANKS.index(card[0]) + 2 for card in cards), reverse=True)
    groups = sorted(((values.count(value), value) for value in set(values)), reverse=True)
    flush = len({card[1] for card in cards}) == 1
    unique = sorted(set(values), reverse=True)
    straight_high = 5 if set(values) == {14, 2, 3, 4, 5} else (
        unique[0] if len(unique) == 5 and unique[0] - unique[-1] == 4 else 0
    )
    if flush and straight_high: return (8, straight_high)
    if groups[0][0] == 4: return (7, groups[0][1], groups[1][1])
    if groups[0][0] == 3 and groups[1][0] == 2: return (6, groups[0][1], groups[1][1])
    if flush: return (5, *values)
    if straight_high: return (4, straight_high)
    if groups[0][0] == 3:
        return (3, groups[0][1], *sorted((v for v in values if v != groups[0][1]), reverse=True))
    pairs = sorted((value for count, value in groups if count == 2), reverse=True)
    if len(pairs) == 2: return (2, *pairs, next(v for v in values if v not in pairs))
    if len(pairs) == 1:
        return (1, pairs[0], *sorted((v for v in values if v != pairs[0]), reverse=True))
    return (0, *values)


@lru_cache(maxsize=50_000)
def evaluate(cards: tuple[str, ...]) -> tuple[int, ...]:
    return max(_five_rank(combo) for combo in combinations(cards, 5))


def best_five(board: tuple[str, ...], hole: tuple[str, ...]) -> tuple[tuple[str, ...], tuple[int, ...]]:
    """Choose a highest-ranking five, preferring the board when it plays."""
    cards = max(combinations(board + hole, 5), key=_five_rank)
    return cards, _five_rank(cards)


def estimate_equity(
    hole: tuple[str, str],
    board: tuple[str, ...],
    active_players: int,
    *,
    samples: int = 96,
) -> float:
    opponents = max(1, active_players - 1)
    needed = 5 - len(board) + opponents * 2
    deck = [rank + suit for rank in RANKS for suit in SUITS if rank + suit not in hole + board]
    if needed > len(deck):
        raise ValueError("not enough unknown cards for equity sample")
    material = "|".join((*hole, *board, str(active_players), str(samples))).encode()
    rng = Random(int.from_bytes(blake2b(material, digest_size=8).digest()))
    share = 0.0
    for _ in range(samples):
        drawn = rng.sample(deck, needed)
        runout = tuple(drawn[: 5 - len(board)])
        complete_board = board + runout
        hero_rank = evaluate(hole + complete_board)
        opponent_ranks = []
        offset = 5 - len(board)
        for opponent in range(opponents):
            opponent_hole = tuple(drawn[offset + opponent * 2: offset + opponent * 2 + 2])
            opponent_ranks.append(evaluate(opponent_hole + complete_board))
        best = max((hero_rank, *opponent_ranks))
        if hero_rank == best:
            share += 1.0 / (1 + sum(rank == best for rank in opponent_ranks))
    return share / samples
