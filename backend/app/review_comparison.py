"""Read-only paired review. Keep the frozen reveals out of the question response."""
from __future__ import annotations

import json
from functools import lru_cache
from pathlib import Path
from typing import Annotated, Literal

from fastapi import APIRouter, HTTPException, Response
from pydantic import BaseModel, ConfigDict, StringConstraints

router = APIRouter(prefix="/api/review/comparisons")
Reason = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=240)]


class Choice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["fold", "check", "call", "bet", "raise"]
    reason: Reason


class Choices(BaseModel):
    model_config = ConfigDict(extra="forbid")
    a: Choice
    b: Choice


@lru_cache(maxsize=1)
def _cards() -> dict:
    return json.loads(Path(__file__).with_name("review_comparison_cards.json").read_text(encoding="utf8"))


@router.get("")
def comparisons():
    return [case["public"] for case in _cards().values()]


@lru_cache(maxsize=1)
def _river_cases() -> dict:
    return json.loads(Path(__file__).with_name("river_practice_cards.json").read_text(encoding="utf8"))


_RIVER_COACH = {
    "price-small": {
        "line": "劫位翻牌面对下注和跟注仍加注，转牌再跟小盲。河牌大注能代表从翻牌起就很强的两对或三条。",
        "wider": "如果劫位会用失败听牌（例如 A♦5♦）延续施压，你的一对能赢过其中一些牌。",
        "narrower": "如果这条加注再跟注的线很少带失败听牌，或身后小盲有不少会继续的强牌，跟注的理由变弱。",
        "check": "小盲先过牌，仍可对大注继续行动。先问他的转牌领打范围里还有哪些比你强的牌。",
    },
    "price-large": {
        "line": "枪口位跟了翻牌领打，转牌向两家下注。河牌 A♥ 给你顶对，也让 KT 成顺，并改善 AQ、AJ。",
        "wider": "如果枪口位也会把失败听牌（例如 K9）用这个尺寸下注，顶对有更多能抓到的诈唬。",
        "narrower": "如果三人河牌的大尺寸主要来自强牌，或大盲短跟的范围偏强，单靠顶对和表面价格不足以支持跟注。",
        "check": "若短码大盲只争主池，主池要赢两家，边池只与下注者比较。先分别判断你能赢过谁。",
    },
    "transfer": {
        "line": "转牌在第三张梅花出现后，劫位前一位下注、劫位加注。河牌大盲先下注，劫位已经跟进，你最后行动。",
        "wider": "即使大盲可能用失败听牌施压，仍要赢过下注者和已跟注者。两家的范围都够宽时，跟注才更有依据。",
        "narrower": "如果已跟注者很少用弱牌继续，梅花同花、顺子和强一对会压低 KK 的摊牌机会。",
        "check": "用‘已经有人跟’和‘身后没人待行动’分别判断。关门消除了后续加注，已入池对手仍会影响摊牌。",
    },
}


def _river_facts(cases: dict, key: str) -> dict:
    return {**cases[key]["facts"], "coach": _RIVER_COACH[key]}


class RiverChoice(BaseModel):
    model_config = ConfigDict(extra="forbid")
    action: Literal["fold", "call"]
    reason: Reason


class RiverPair(BaseModel):
    model_config = ConfigDict(extra="forbid")
    a: RiverChoice
    b: RiverChoice


@router.get("/river")
def river_pair():
    cases = _river_cases()
    return {"a": cases["price-small"]["public"], "b": cases["price-large"]["public"]}


@router.post("/river/feedback")
def river_feedback(choices: RiverPair, response: Response):
    cases = _river_cases()
    response.headers["Cache-Control"] = "no-store"
    return {"a": _river_facts(cases, "price-small"), "b": _river_facts(cases, "price-large"),
            "choices": choices.model_dump(), "next_case": cases["transfer"]["public"]}


@router.post("/river/transfer")
def river_transfer(choice: RiverChoice, response: Response):
    response.headers["Cache-Control"] = "no-store"
    return {"facts": _river_facts(_river_cases(), "transfer"), "choice": choice.model_dump()}


@router.post("/{case_id}/reveal")
def reveal_comparison(case_id: str, choices: Choices, response: Response):
    case = _cards().get(case_id)
    if case is None:
        raise HTTPException(404, "unknown_comparison")
    if any(choice.action not in case["public"][side]["legal_actions"] for side, choice in (
        ("a", choices.a), ("b", choices.b)
    )):
        raise HTTPException(422, "illegal_comparison_action")
    response.headers["Cache-Control"] = "no-store"
    return {**case["reveal"], "choices": choices.model_dump()}
