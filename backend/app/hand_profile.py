"""Board-relative hand features shared by decisions and public range inference."""
from bisect import bisect_right
from collections import Counter, defaultdict
from functools import lru_cache
from itertools import combinations

from .equity import RANKS, SUITS, evaluate

# Share of the other holdings on the same board that beat ours, used to grade a
# straight or better. Up to 4% (a nut flush on a paired board, a straight only one
# connector beats) is effectively the nuts; up to 10% is strong but beatable; beyond that, medium.
NUT_SHARE = 0.04
STRONG_SHARE = 0.10
# Before the river a made straight or flush on a board that can still change a
# lot is graded no higher than this share, even when nothing beats it right now.
VULNERABLE_SHARE = 0.06


def _straight_ranks(ranks: frozenset[int]) -> frozenset[int]:
    return ranks | {1} if 14 in ranks else ranks


_WINDOWS = tuple(frozenset(range(start, start + 5)) for start in range(1, 11))


@lru_cache(maxsize=2048)
def _public_straight_outs(board_ranks: frozenset[int]) -> dict[int, int]:
    outs = {}
    for window in _WINDOWS:
        missing = window - board_ranks
        if len(missing) == 1:
            rank = next(iter(missing))
            outs[14 if rank == 1 else rank] = max(window)
    return outs


def _has_private_straight_draw(board_ranks: frozenset[int], private: list[int]) -> bool:
    available = board_ranks | _straight_ranks(frozenset(private))
    public_outs = _public_straight_outs(board_ranks)
    for window in _WINDOWS:
        missing = window - available
        if len(missing) == 1:
            rank = next(iter(missing))
            if max(window) > public_outs.get(14 if rank == 1 else rank, 0):
                return True
    return False


def _unseen(board: tuple[str, ...], hole: tuple[str, ...] = ()) -> list[str]:
    seen = set(board) | set(hole)
    return [rank + suit for rank in RANKS for suit in SUITS if rank + suit not in seen]


@lru_cache(maxsize=32_768)
def _board_ranks(board: tuple[str, ...], hole: tuple[str, ...] = ()) -> list[tuple[int, ...]]:
    """Every five- or seven-card rank the other seats could hold on this board, sorted.

    ``hole`` is the viewer's own hand: cards the viewer can see cannot be in
    another seat, so the table lists only holdings drawn from the cards the
    viewer cannot see. Reference form, used by tests; decisions go through
    ``_beaten``, which answers the same question from one index per board.
    """
    return sorted(evaluate(combo + board) for combo in combinations(_unseen(board, hole), 2))


@lru_cache(maxsize=2048)
def _board_index(board: tuple[str, ...]):
    """One ranking of every holding on this board, plus a per-card view of it.

    ``(stronger_than_rank_for_each_card)``: for a card, the sorted ranks of the
    holdings that contain it. The number of holdings stronger than some hand and
    avoiding a given two-card hole then follows by inclusion-exclusion, without
    re-ranking the board for every hole.
    """
    by_card: dict[str, list[int]] = defaultdict(list)
    ranks: list[int] = []
    for combo in combinations(_unseen(board), 2):
        rank = evaluate(combo + board)
        ranks.append(rank)
        by_card[combo[0]].append(rank)
        by_card[combo[1]].append(rank)
    for card in by_card:
        by_card[card].sort()
    return sorted(ranks), tuple(sorted((card, tuple(values)) for card, values in by_card.items()))


@lru_cache(maxsize=200_000)
def _beaten(board: tuple[str, ...], hole: tuple[str, str], hand: tuple[int, ...]) -> tuple[int, int]:
    """``(holdings stronger than ``hand``, holdings possible)`` for a seat holding ``hole``.

    Only cards this seat cannot see are dealt to the others, so the count is the
    one this seat could work out for itself.
    """
    ranks, per_card = _board_index(board)
    index = dict(per_card)
    deck_size = 52 - len(board)

    def stronger(values):
        return len(values) - bisect_right(values, hand)
    total_stronger = stronger(ranks)
    first, second = hole
    # Holdings using a card of the hole cannot exist; the hole itself is counted
    # in both card lists and is never stronger than itself, so it cancels.
    count = total_stronger - stronger(index[first]) - stronger(index[second])
    possible = deck_size * (deck_size - 1) // 2 - 2 * (deck_size - 1) + 1
    return count, possible


def board_locked(board: tuple[str, ...], hole: tuple[str, ...]) -> bool:
    """True on the river when no possible opposing holding beats or improves on the board.

    Every seat still in then plays exactly the board and the pot is split among
    them whatever anyone does; calling can only add chips to the caller's share.
    """
    if len(board) != 5:
        return False
    return _beaten(board, hole, evaluate(board))[0] == 0


def _vulnerable_board(board: tuple[str, ...]) -> bool:
    """Before the river: one card can bring a flush, a higher straight or a full house."""
    suits = Counter(card[1] for card in board)
    counts = Counter(RANKS.index(card[0]) + 2 for card in board)
    if max(suits.values()) >= 3 or max(counts.values()) >= 2:
        return True
    ranks = sorted(counts)
    for low, high in zip(ranks, ranks[2:]):
        if high - low <= 4:  # three board ranks inside a five-rank window: many straights live
            return True
    return False


def _straight_or_better(
    hole: tuple[str, str], board: tuple[str, ...], hand: tuple[int, ...], factors: list[str],
) -> tuple[float, str, tuple[str, ...]]:
    """Grade a straight, flush, full house or better by what the board allows against it."""
    if len(board) == 5 and hand == evaluate(board):
        # The five public cards already make the hand: nobody still in can be
        # worse, so the most this hand can do is split. Betting it is a bluff.
        if board_locked(board, hole):
            # Nor can anybody be better: the split is certain and folding gives
            # up chips for nothing.
            return 0.50, "weak_made", tuple(factors + ["board_plays", "locked_split"])
        return 0.30, "weak_made", tuple(factors + ["board_plays"])
    stronger, possible = _beaten(board, hole, hand)
    beaten = stronger / possible
    factors.append("improved_over_board")
    if beaten <= NUT_SHARE and len(board) < 5 and _vulnerable_board(board):
        beaten, factors = VULNERABLE_SHARE, factors + ["vulnerable_board"]
    if beaten <= NUT_SHARE:
        return 0.93, "monster", tuple(factors + ["near_nuts"])
    if beaten <= STRONG_SHARE:
        return 0.80, "strong_made", tuple(factors)
    return 0.62, "medium_made", tuple(factors + ["beaten_on_board"])


@lru_cache(maxsize=100_000)
def postflop_profile(hole: tuple[str, str], board: tuple[str, ...]) -> tuple[float, str, tuple[str, ...]]:
    hand = evaluate(hole + board)
    category = hand[0]
    factors = ["made_hand_category"]
    if category >= 4:
        return _straight_or_better(hole, board, hand, factors)

    public = Counter(RANKS.index(card[0]) + 2 for card in board)
    private = [RANKS.index(card[0]) + 2 for card in hole]
    public_high = max(public)
    flush_draw = straight_draw = False
    if len(board) < 5:
        suits = Counter(card[1] for card in hole + board)
        flush_draw = any(suits[card[1]] == 4 for card in hole)
        board_ranks = _straight_ranks(frozenset(public))
        straight_draw = _has_private_straight_draw(board_ranks, private)
        if flush_draw:
            factors.append("flush_draw")
        if straight_draw:
            factors.append("straight_draw")

    # Only the best five play. A pocket pair below both public pairs
    # does not give its owner private two-pair value.
    made_ranks = hand[1:3] if category == 2 else hand[1:2]
    private_groups = [rank for rank in made_ranks if rank in private] if category else []
    if (category == 3 and private_groups) or (category == 2 and len(private_groups) == 2):
        return (0.82 if category == 3 else 0.72), "strong_made", tuple(factors)
    if private_groups:
        paired_rank = max(private_groups)
        if category == 2:
            factors.append("shared_pair")
        if paired_rank == public_high:
            return 0.57, "medium_made", tuple(factors + ["top_pair"])
        if paired_rank > public_high:
            return 0.61, "medium_made", tuple(factors + ["overpair"])
        return 0.42, "weak_made", tuple(factors)

    if category == 2 and hand[3] in private:
        # Both pairs are public, so only the kicker is ours. It is the best one
        # only if no rank above it is still off the board; otherwise count the
        # live kickers that beat it.
        kicker = hand[3]
        off_board = [rank for rank in range(2, 15) if rank not in public]
        live = [card for card in _unseen(board, hole) if RANKS.index(card[0]) + 2 in off_board]
        stronger = sum(RANKS.index(card[0]) + 2 > kicker for card in live)
        if kicker == max(off_board):
            return 0.55, "medium_made", tuple(factors + ["top_kicker_over_board"])
        share = stronger / max(1, len(live))
        return round(0.55 - 0.30 * share, 4), "weak_made", tuple(factors + ["board_two_pair_kicker"])
    if category:
        factors.append("board_pair_only" if category == 1 else "shared_made_ranks")
    if flush_draw and straight_draw:
        return 0.58, "strong_draw", tuple(factors)
    if flush_draw or straight_draw:
        return 0.48, "draw", tuple(factors)
    if category:
        return 0.25, "weak_made", tuple(factors)
    overcards = sum(rank > public_high for rank in private)
    return 0.18 + overcards * 0.035, "air", tuple(factors + (["overcards"] if overcards else []))
