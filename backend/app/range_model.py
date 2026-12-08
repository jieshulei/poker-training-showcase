"""Readable 169-class preflop ranges for the local live-pool bots."""
from __future__ import annotations

from dataclasses import dataclass
from functools import lru_cache

RANKS_DESC = "AKQJT98765432"


@lru_cache(maxsize=1_326)
def hand_class(cards: tuple[str, str]) -> str:
    a, b = cards[0][0], cards[1][0]
    if a == b:
        return a + b
    high, low = sorted((a, b), key=RANKS_DESC.index)
    return f"{high}{low}{'s' if cards[0][1] == cards[1][1] else 'o'}"


PREMIUM = {"AA", "KK", "QQ", "JJ", "AKs", "AKo", "AQs"}
STRONG = {
    "TT", "99", "88", "AQo", "AJs", "ATs", "KQs", "KJs", "KTs",
    "QJs", "QTs", "JTs",
}
PLAYABLE = {
    "77", "66", "55", "44", "33", "22",
    "A9s", "A8s", "A7s", "A6s", "A5s", "A4s", "A3s", "A2s",
    "AJo", "ATo", "KQo", "KJo", "QJo",
    "K9s", "K8s", "K7s", "Q9s", "Q8s", "J9s", "J8s",
    "T9s", "T8s", "98s", "97s", "87s", "86s", "76s", "75s", "65s", "64s", "54s",
}
SPECULATIVE = {
    "A9o", "A8o", "A7o", "A6o", "A5o", "A4o", "A3o", "A2o",
    "KTo", "K9o", "QTo", "Q9o", "JTo", "J9o", "T9o", "98o",
    "K6s", "K5s", "K4s", "K3s", "K2s",
    "Q7s", "Q6s", "Q5s", "Q4s", "Q3s", "Q2s",
    "J7s", "J6s", "J5s", "T7s", "T6s", "96s", "95s",
    "85s", "74s", "63s", "53s", "43s",
}
TIER_NAMES = ("premium", "strong", "playable", "speculative", "fringe")


@lru_cache(maxsize=1_326)
def range_tier(cards: tuple[str, str]) -> int:
    notation = hand_class(cards)
    for tier, group in enumerate((PREMIUM, STRONG, PLAYABLE, SPECULATIVE)):
        if notation in group:
            return tier
    return 4


def is_light_three_bet_candidate(cards: tuple[str, str]) -> bool:
    return hand_class(cards) in {
        "A5s", "A4s", "A3s", "A2s", "K9s", "K8s", "Q9s",
        "T9s", "98s", "87s", "76s", "65s",
    }


@dataclass(frozen=True)
class RangePlan:
    full_tier_by_position: dict[str, int]
    fringe_frequency: float
    open_raise_frequency: float
    cold_call_frequency: float
    value_three_bet_tier: int
    light_three_bet_frequency: float
    four_bet_value_tier: int = 0

    def full_tier(self, position: str) -> int:
        if position.startswith("UTG"):
            return self.full_tier_by_position["UTG"]
        if position == "LJ":
            return self.full_tier_by_position["HJ"]
        return self.full_tier_by_position.get(position, self.full_tier_by_position["HJ"])


TAG_RANGE = RangePlan(
    {"UTG": 1, "HJ": 2, "CO": 2, "BTN": 3, "SB": 3, "BB": 2},
    0.30, 0.88, 0.34, 1, 0.14,
)
LAG_RANGE = RangePlan(
    {"UTG": 2, "HJ": 2, "CO": 3, "BTN": 3, "SB": 3, "BB": 3},
    0.30, 0.92, 0.39, 1, 0.48,
)
LIVE_AGGRESSOR_RANGE = RangePlan(
    {"UTG": 2, "HJ": 3, "CO": 3, "BTN": 3, "SB": 3, "BB": 3},
    0.52, 0.78, 0.52, 1, 0.60,
)
LOOSE_CALLER_RANGE = RangePlan(
    {"UTG": 2, "HJ": 3, "CO": 3, "BTN": 3, "SB": 3, "BB": 3},
    0.48, 0.24, 0.72, 0, 0.05,
)
NIT_RANGE = RangePlan(
    {"UTG": 0, "HJ": 1, "CO": 1, "BTN": 2, "SB": 1, "BB": 1},
    0.12, 0.82, 0.18, 0, 0.02,
)
