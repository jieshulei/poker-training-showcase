"""Plain-language coaching derived only from the current policy context."""
from .equity import evaluate
from .hand_profile import postflop_profile
from .policies import BotContext
from .range_inference import RangeBelief


def practice_question(street: str, facing: bool, hole: tuple[str, str], board: tuple[str, ...], players: int) -> str:
    if street == "preflop":
        return "计算跟注价格，再看身后还有谁能加注。你愿意用这手牌继续吗？" if facing else (
            "如果你现在加注，哪些位置还有机会回应？你希望哪些牌跟进？"
        )
    if street == "river":
        return "对手的下注里要有多少你打得过的牌，跟注才能回本？" if facing else (
            "哪些更弱的牌会跟你的下注？哪些更强的牌有可能弃掉？"
        )
    _, bucket, factors = postflop_profile(hole, board)
    if bucket in {"draw", "strong_draw"} or any(factor.endswith("_draw") for factor in factors):
        question = "这张听牌要补中哪类牌？补中后仍可能输给谁？"
    elif bucket in {"weak_made", "medium_made"}:
        question = "当前这手牌还领先哪些牌？哪条下注或跟注让你重新考虑？"
    else:
        question = "哪类牌会和你继续争这个底池？你有哪些公开证据？"
    context = f"{players} 人仍在争池。" if players >= 3 else ""
    return context + question + ("再把你的判断和跟注门槛对照。" if facing else "")


def river_showdown(
    hole: tuple[str, str], board: tuple[str, ...], opponent: RangeBelief,
) -> dict:
    """Enumerate the weighted showdown with one opponent using public cards only."""
    hero = evaluate(hole + board)
    wins = ties = losses = 0.0
    for combo in opponent.combos:
        villain = evaluate(combo.cards + board)
        if hero > villain:
            wins += combo.weight
        elif hero == villain:
            ties += combo.weight
        else:
            losses += combo.weight
    return {
        "equity": wins + ties / 2, "combinations": len(opponent.combos),
        "win_pct": round(wins * 100, 1), "split_pct": round(ties * 100, 1), "lose_pct": round(losses * 100, 1),
    }


def final_river_call(
    context: BotContext, ci_pct: float, *, closes_river: bool, river_raiser: str | None = None,
) -> tuple[str | None, str] | None:
    equity = context.modeled_equity
    if not closes_river or set(context.legal_actions) != {"fold", "call"} or equity is None:
        return None

    price = context.pot_odds
    margin = equity - price
    tolerance = max(0.05, ci_pct / 100)
    opponent = river_raiser or "对手"
    evidence = (
        f"再跟 {context.call_amount / context.big_blind:g} bb 就直接摊牌。"
        f"按{opponent}的公开行动估算权益 {equity:.1%}，跟注门槛 {price:.1%}。"
    )
    if margin > tolerance:
        return "call", evidence + "估算权益足以覆盖这次跟注。"
    if margin < -tolerance:
        return "fold", evidence + "按这条下注线，这个价格偏贵。"
    return None, evidence + "差距处在估计误差附近。对手会不会用更弱的牌下这么大，会改变答案。"


def explain_recommendation(
    context: BotContext, action: str, bucket: str, factors: tuple[str, ...] = (),
    *, closes_river: bool = False, river_raiser: str | None = None,
) -> str:
    locked = "locked_split" in factors
    plays_board = "board_plays" in factors and not locked
    if action == "check":
        if locked:
            return "公共牌已经是最大的牌，谁也无法改善，这手牌注定平分。过牌即可，不必把筹码推出去。"
        if closes_river:
            return "河牌这轮行动到你为止。过牌就直接摊牌，不用再投入筹码。"
        return "现在不用再投入筹码，先过牌，看看对手下一步怎么做。"
    if (
        river_raiser and context.modeled_equity is not None and action in {"fold", "call"}
        and not locked and not plays_board
    ):
        all_in = action == "call" and context.call_amount == context.remaining_stack
        threshold = "跟注全下门槛" if all_in else "跟注门槛"
        return (
            f"{river_raiser}在河牌加注。按这条行动线估算权益 {context.modeled_equity:.0%}，"
            f"{threshold} {context.pot_odds:.0%}。"
        )
    if action == "fold":
        if context.aggression_count >= 2:
            return "对手已经再次加注，模型更倾向于放弃这手，留筹码等更合适的机会。"
        if not context.board and bucket in {"speculative", "fringe", "weak"}:
            return "这手起手牌不太适合在当前局面继续，先弃牌，不必每手都参与。"
        return "面对这次下注，模型更倾向于先弃牌，不必勉强投入更多筹码。"
    if action == "call":
        if locked:
            return "公共牌已经是最大的牌，任何对手都只能和你打同样的公共牌：跟注必然平分，底池里的筹码比跟注付出得多，弃牌只会白白让出自己的一份。"
        if plays_board:
            return "你现在只是在打公共牌，最好结果是平分。跟注是为了在对手同样没有改善时分到底池；对手一旦用底牌改善，这手就跟不上。"
        if context.remaining_stack is not None and context.to_call >= context.remaining_stack:
            return "模型更倾向于跟住；这会用完你的剩余筹码，之后不能再退出这手。"
        if context.street == "river":
            return "公共牌已经发完，模型更倾向于跟注，看看对手是不是在用更弱的牌下注。"
        if not context.board:
            return "这手牌可以继续，但先不用把底池抬高。跟住这次，再看公共牌。"
        if bucket in {"draw", "strong_draw"}:
            return "你还有机会补成更强的牌。先跟住；下一张没帮上忙时，要重新判断。"
        return "模型更倾向于先跟住，保留继续打的机会；后面遇到大下注再重新判断。"
    if not context.board:
        if bucket in {"premium", "strong"}:
            return "这手起手牌较强，主动加注，争取让更弱的牌付出筹码。"
        return "模型更倾向于主动加注，争取让对手弃牌；被跟住后，再看公共牌。"
    if bucket in {"draw", "strong_draw"}:
        return "你有补成强牌的机会。主动加注也能争取让对手弃牌，但还不能当作已经成牌。"
    if bucket in {"strong_made", "monster"}:
        return "当前牌型较强，模型更倾向于主动加注，争取让较弱的牌继续付出筹码。"
    if locked:
        return "公共牌已是最大，没有更弱的牌会跟注；这次加注只能争取让对手弃牌，被跟注就只是多付一半。"
    if plays_board:
        return "你只是在打公共牌，对手最多和你平分、或者已经比你强；这次加注只能争取让同样打公共牌的对手弃牌。"
    return "模型更倾向于主动加注，争取让对手弃牌；若对手再加注，要重新判断。"
