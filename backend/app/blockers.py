"""River blocker signals derived only from private hole cards and public board."""
from __future__ import annotations

from collections import Counter
from dataclasses import dataclass
from functools import lru_cache
from itertools import combinations

from .equity import evaluate

RANKS = "23456789TJQKA"
SUITS = "cdhs"


@dataclass(frozen=True)
class RiverBlockers:
    bluff_score: float
    bluff_catch_score: float
    reasons: tuple[str, ...]


@lru_cache(maxsize=2_048)
def _nut_value_combos(board: tuple[str, ...], category: int) -> tuple[tuple[str, str], ...]:
    deck = [rank + suit for rank in RANKS for suit in SUITS if rank + suit not in board]
    ranked = [(combo, evaluate(combo + board)) for combo in combinations(deck, 2)]
    candidates = [(combo, rank) for combo, rank in ranked if rank[0] == category]
    if not candidates:
        return ()
    best = max(rank for _, rank in candidates)
    return tuple(combo for combo, rank in candidates if rank == best)


def _blocked_fraction(hole: tuple[str, str], combos: tuple[tuple[str, str], ...]) -> float:
    if not combos:
        return 0.0
    return sum(bool(set(hole).intersection(combo)) for combo in combos) / len(combos)


@lru_cache(maxsize=8_192)
def river_blockers(hole: tuple[str, str], board: tuple[str, ...]) -> RiverBlockers:
    if len(board) != 5:
        return RiverBlockers(0.0, 0.0, ())

    reasons: list[str] = []
    bluff_score = 0.0
    catch_score = 0.0
    suit_counts = Counter(card[1] for card in board)

    three_flush_suit = next((suit for suit, count in suit_counts.items() if count == 3), None)
    if three_flush_suit:
        suited_hole = [card for card in hole if card[1] == three_flush_suit]
        if len(suited_hole) == 1 and suited_hole[0][0] in {"A", "K"}:
            bluff_score += 0.75 if suited_hole[0][0] == "A" else 0.45
            reasons.append("阻断高同花价值组合")

    straight_block = _blocked_fraction(hole, _nut_value_combos(board, 4))
    if straight_block >= 0.18:
        bluff_score += min(0.50, straight_block * 1.5)
        reasons.append("阻断坚果顺子组合")

    full_house_block = _blocked_fraction(hole, _nut_value_combos(board, 6))
    if full_house_block >= 0.18:
        bluff_score += min(0.45, full_house_block)
        reasons.append("阻断顶端葫芦组合")

    missed_suits = [suit for suit, count in suit_counts.items() if count == 2]
    if missed_suits and any(all(card[1] != suit for card in hole) for suit in missed_suits):
        catch_score += 0.35
        reasons.append("未阻断失败同花听牌")

    top_rank = max((RANKS.index(card[0]) for card in board), default=-1)
    if any(RANKS.index(card[0]) == top_rank for card in hole):
        catch_score += 0.25
        reasons.append("阻断部分顶对价值组合")

    return RiverBlockers(min(1.0, bluff_score), min(1.0, catch_score), tuple(reasons))
