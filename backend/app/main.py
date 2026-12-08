"""HTTP boundary for local training and opt-in isolated browser tables."""
from __future__ import annotations

import json
import os
import secrets
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Literal

from fastapi import FastAPI, Header, HTTPException, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from pydantic import BaseModel, ConfigDict, Field

from .engine import PokerTable
from .review_comparison import router as comparison_router
from .table_sessions import SessionStorageError, SessionWriteConflict, SQLiteTableSessions, TableSessions
from .table_style import TableStylePayload

RELEASE_VERSION = json.loads(Path(__file__).with_name("release.json").read_text(encoding="utf-8"))["version"]


def _deal_seed(explicit: int | None = None) -> int:
    return secrets.randbits(128) if explicit is None else explicit


def _new_training_table() -> PokerTable:
    active = PokerTable(seed=_deal_seed(), player_count=9)
    active.new_hand()
    active.awaiting_setup = True
    return active


_DOCS = os.environ.get("POKER_ENABLE_DOCS", "").lower() in {"1", "true", "yes"}
app = FastAPI(
    title="Poker Training System",
    docs_url="/docs" if _DOCS else None,
    redoc_url="/redoc" if _DOCS else None,
    openapi_url="/openapi.json" if _DOCS else None,
)
app.include_router(comparison_router)
# Preserve the default single local table and use it for the rule probe.
table = _new_training_table()
_table_lock = threading.RLock()
_table_version = 0
# New on every process start. Never persisted, never reused across restarts.
_table_instance = secrets.token_hex(16)
_database_path = os.environ.get("POKER_SESSION_DB")
_browser_tables: TableSessions | SQLiteTableSessions | None = None
if _database_path:
    database_path = Path(_database_path).expanduser().resolve()
    static_path = os.environ.get("POKER_DIST")
    if static_path and database_path.is_relative_to(Path(static_path).expanduser().resolve()):
        raise SessionStorageError("Keep the training database outside the served frontend directory")
    _browser_tables = SQLiteTableSessions(database_path, _new_training_table)
elif os.environ.get("POKER_ISOLATED_SESSIONS") == "1":
    _browser_tables = TableSessions(_new_training_table)
app.add_middleware(
    CORSMiddleware,
    allow_origins=[
        "http://127.0.0.1:15173", "http://localhost:15173",
        "http://127.0.0.1:15184", "http://localhost:15184",
        "http://127.0.0.1:15185", "http://localhost:15185",
    ],
    allow_credentials=False,
    allow_methods=["GET", "POST"],
    allow_headers=["Content-Type", "X-Table-Revision", "X-Table-Version", "Authorization"],
)


class NewHand(BaseModel):
    seed: int | None = None
    player_count: int | None = None
    table_style: TableStylePayload | None = None


class Action(BaseModel):
    action: str
    amount: int | None = None
    via_coach: bool = False


class CoachAccess(BaseModel):
    kind: Literal["hint", "answer"]


class ReviewReveal(BaseModel):
    model_config = ConfigDict(extra="forbid")

    seat_id: str


class StudyUpdate(BaseModel):
    operation: Literal["mark", "recall", "note"]
    identifier: int = 0
    action: Literal["fold", "check", "call", "raise"] | None = None
    seat: str = ""
    text: str = Field(default="", max_length=280)


class SettingsUpdate(BaseModel):
    auto_rebuy: bool | None = None
    reveal_all_cards: bool | None = None
    auto_show_review: bool | None = None
    teaching_mode: bool | None = None
    fixed_depth: bool | None = None
    show_bot_styles: bool | None = None
    independent_practice: bool | None = None


def current_revision() -> str:
    return f"{_table_instance}:{_table_version}"


def _stale(reason: str, expected: str | None, instance: str, version: int) -> HTTPException:
    return HTTPException(409, {
        "code": "stale_table",
        "reason": reason,
        "expected": expected,
        "current": version,
        "current_revision": f"{instance}:{version}",
        "message": "牌桌已在别处更新或后端已重启，本次变更未执行；请重新读取牌桌。",
    })


def _session_required() -> HTTPException:
    return HTTPException(409, {
        "code": "stale_table",
        "reason": "session_required",
        "message": "当前训练会话已失效，请刷新牌桌。",
    })


def _check_revision(
    raw_revision: str | None,
    raw_version: str | None,
    instance: str,
    version: int,
    *,
    required: bool = False,
) -> None:
    """Reject an obsolete or restart-era snapshot before touching the table."""
    if raw_revision is None and raw_version is None and not required:
        return  # legacy local tools: documented compatibility, no protection
    if raw_revision is None:
        # A numeric-only credential cannot detect a restart; never accept it.
        raise _stale("revision_required", raw_version, instance, version)
    claimed_instance, separator, claimed_version = raw_revision.partition(":")
    if not separator or not claimed_instance or not (claimed_version.isascii() and claimed_version.isdigit()):
        raise HTTPException(400, {
            "code": "invalid_table_revision",
            "message": "X-Table-Revision 必须是 <实例标识>:<整数版本>",
        })
    if claimed_instance != instance:
        raise _stale("restarted", raw_revision, instance, version)
    if (claimed_version.lstrip("0") or "0") != str(version):
        raise _stale("stale", raw_revision, instance, version)


def _view(active: PokerTable, instance: str, version: int) -> dict:
    """Serialize a table under its lock or on an isolated copy."""
    view = active.frontend_view()
    view["table_version"] = version
    view["table_revision"] = f"{instance}:{version}"
    if isinstance(_browser_tables, SQLiteTableSessions):
        view["session_persistent"] = True
    return view


@app.exception_handler(SessionStorageError)
async def session_storage_failed(_request: Request, _error: SessionStorageError) -> JSONResponse:
    return JSONResponse(
        {"detail": {"code": "session_storage_unavailable", "message": "暂时无法读取或保存训练进度，请稍后重试。"}},
        status_code=503,
        headers={"Cache-Control": "no-store"},
    )


def _mutate(
    request: Request,
    raw_revision: str | None,
    raw_version: str | None,
    operation: Callable[[PokerTable], PokerTable | None],
) -> dict:
    """Validate credential, mutate, bump version and snapshot atomically."""
    global table, _table_version
    if _browser_tables is not None:
        try:
            with _browser_tables.use(request.cookies.get(_browser_tables.cookie_name)) as entry:
                if entry is None:
                    raise _session_required()
                _, session = entry
                _check_revision(raw_revision, raw_version, session.instance, session.version, required=True)
                session.table = operation(session.table) or session.table
                session.table.prepare_direct_coach()
                session.version += 1
                return _view(session.table, session.instance, session.version)
        except SessionWriteConflict as error:
            if error.version is None:
                raise _session_required() from error
            raise _stale("stale", raw_revision, error.instance, error.version) from error

    with _table_lock:
        _check_revision(raw_revision, raw_version, _table_instance, _table_version)
        table = operation(table) or table
        table.prepare_direct_coach()
        _table_version += 1
        return _view(table, _table_instance, _table_version)


@app.get("/api/health")
def health():
    # Kept for existing tools: process liveness only, never a release verdict.
    with _table_lock:
        return {
            "status": "ok",
            "engine": "internal_adapter_with_side_pots",
            "pokerkit": "legal_action_shadow_validated",
            "rule_boundary": table.rule_boundary_status(),
        }


@app.get("/api/ready")
def readiness():
    """Rule readiness, distinct from process liveness."""
    store = _browser_tables
    storage_unavailable = isinstance(store, SQLiteTableSessions) and not store.is_ready()
    with _table_lock:
        boundary = table.rule_boundary_status()
        reasons = []
        if boundary.get("mode") != "pokerkit_shadow_validated":
            reasons.append("rule_shadow_inactive")
        if boundary.get("mismatch_count", 0) > 0:
            reasons.append("rule_shadow_mismatch")
        if table.hand is None:
            reasons.append("no_active_hand")
        if storage_unavailable:
            reasons.append("session_storage_unavailable")
        return {
            "status": "ready" if not reasons else "degraded",
            "ready": not reasons,
            "reasons": reasons,
            "rule_boundary": boundary,
            "table_version": _table_version,
            "table_revision": current_revision(),
            "engine": "internal_adapter_with_side_pots",
            "state": store.mode if store is not None else "in_memory_single_process_no_persistence",
            "workers": 1,
            "release_version": RELEASE_VERSION,
        }


@app.post("/api/table/new")
def new_table(
    http: Request,
    request: NewHand | None = None,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    def operation(active: PokerTable) -> PokerTable | None:
        seed = _deal_seed(request.seed if request else None)
        count = request.player_count if request and request.player_count is not None else active.player_count
        style = request.table_style if request else None
        if count != active.player_count or style is not None:
            replacement = PokerTable(
                seed, count, table_style=style.to_style() if style is not None else active.table_style,
            )
            if replacement.table_style is not None:
                replacement.settings = active.settings
                replacement.saved_decisions = active.saved_decisions
            replacement.new_hand()
            return replacement
        active.new_hand(seed)
        return None

    try:
        return _mutate(http, x_table_revision, x_table_version, operation)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.get("/api/table")
def table_state(request: Request, response: Response):
    try:
        if _browser_tables is None:
            with _table_lock:
                return _view(table, _table_instance, _table_version)

        cookie_name = _browser_tables.cookie_name
        cookie_max_age = _browser_tables.cookie_max_age
        previous_token = request.cookies.get(cookie_name)
        with _browser_tables.use(previous_token, create=True) as entry:
            if entry is None:
                raise HTTPException(503, {
                    "code": "session_capacity",
                    "message": "试玩牌桌已满，请稍后重试。",
                })
            token, session = entry
            snapshot = _view(session.table, session.instance, session.version)
            if token != previous_token or cookie_max_age is not None:
                response.set_cookie(
                    cookie_name, token, path="/api", httponly=True, samesite="strict",
                    secure=request.url.scheme == "https", max_age=cookie_max_age,
                )
            response.headers["Cache-Control"] = "no-store"
            return snapshot
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.post("/api/table/action")
def table_action(
    http: Request,
    request: Action,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    def operation(active: PokerTable) -> None:
        legal = active.legal_actions(0)
        backend_action = request.action
        if request.action == "raise" and "bet" in legal and "raise" not in legal:
            backend_action = "bet"
        active.act(0, backend_action, request.amount, via_coach=request.via_coach)
        active._advance_bots()
        active.awaiting_setup = False

    try:
        return _mutate(http, x_table_revision, x_table_version, operation)
    except ValueError as error:
        raise HTTPException(422, str(error)) from error


@app.post("/api/settings")
def update_settings(
    http: Request,
    request: SettingsUpdate,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    def operation(active: PokerTable) -> None:
        active.update_settings(
            auto_rebuy=request.auto_rebuy,
            reveal_all_cards=request.reveal_all_cards,
            auto_show_review=request.auto_show_review,
            teaching_mode=request.teaching_mode,
            fixed_depth=request.fixed_depth,
            show_bot_styles=request.show_bot_styles,
            independent_practice=request.independent_practice,
        )

    return _mutate(http, x_table_revision, x_table_version, operation)


@app.post("/api/coach/access")
def coach_access(
    http: Request,
    request: CoachAccess,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    try:
        return _mutate(http, x_table_revision, x_table_version, lambda active: active.open_coach(request.kind))
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.post("/api/review/reveal")
def review_reveal(
    http: Request,
    request: ReviewReveal | None = None,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    try:
        seat_id = request.seat_id if request is not None else None
        return _mutate(http, x_table_revision, x_table_version, lambda active: active.reveal_review(seat_id))
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.post("/api/table/study")
def update_study(
    http: Request,
    request: StudyUpdate,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    def operation(active: PokerTable) -> None:
        if active.table_style is None:
            raise ValueError("study_requires_styled_table")
        if request.operation == "mark":
            active.mark_decision()
        elif request.operation == "recall":
            active.recall_decision(request.identifier, request.action or "")
        else:
            active.note_opponent(request.seat, request.text.strip())

    try:
        return _mutate(http, x_table_revision, x_table_version, operation)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error


@app.post("/api/session/reset")
def reset_session(
    request: Request,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    return _mutate(request, x_table_revision, x_table_version, lambda active: active.reset_session_stats())


@app.post("/api/table/rebuy")
def rebuy(
    request: Request,
    x_table_revision: str | None = Header(default=None, alias="X-Table-Revision"),
    x_table_version: str | None = Header(default=None, alias="X-Table-Version"),
):
    def operation(active: PokerTable) -> None:
        active.rebuy_hero()
        active.new_hand()

    try:
        return _mutate(request, x_table_revision, x_table_version, operation)
    except ValueError as error:
        raise HTTPException(409, str(error)) from error
