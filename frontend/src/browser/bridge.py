"""Run the original ASGI API in a single Web Worker without OS threads."""
from __future__ import annotations

import json
import traceback

import anyio.to_thread


async def _run_sync(function, *args, abandon_on_cancel=False, cancellable=None, limiter=None):
    return function(*args)


# Starlette's run_in_threadpool delegates here. The worker already isolates
# blocking engine work from the UI, and requests enter it in sequence.
anyio.to_thread.run_sync = _run_sync

from app import main


def _json(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


async def _dispatch(request):
    path, method = request["path"], request["method"]
    headers = {name.lower(): value for name, value in request.get("headers", [])}
    mutates_table = method == "POST" and not path.startswith("/api/review/comparisons/")
    if mutates_table and "x-table-revision" not in headers:
        return {
            "status": 409,
            "headers": [["content-type", "application/json"]],
            "body": _json({"detail": {"code": "stale_table", "reason": "revision_required"}}),
        }

    outcome = {"status": 500, "headers": [], "body": ""}
    fragments = []
    body = request.get("body", "").encode("utf-8")
    body_received = False

    async def receive():
        nonlocal body_received
        if body_received:
            return {"type": "http.disconnect"}
        body_received = True
        return {"type": "http.request", "body": body, "more_body": False}

    async def send(event):
        if event["type"] == "http.response.start":
            outcome["status"] = event["status"]
            outcome["headers"] = [(name.decode("latin1"), value.decode("latin1")) for name, value in event["headers"]]
        if event["type"] == "http.response.body":
            fragments.append(event.get("body", b""))

    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "scheme": "https",
        "server": ("browser", 443),
        "client": ("browser", 0),
        "root_path": "",
        "path": path,
        "raw_path": path.encode("utf-8"),
        "query_string": request.get("query", "").encode("utf-8"),
        "method": method,
        "headers": [(name.encode("latin1"), value.encode("latin1")) for name, value in headers.items()],
    }
    try:
        await main.app(scope, receive, send)
    except Exception:
        if not fragments:
            raise
        # ExceptionMiddleware already produced an HTTP response for this error.
        traceback.print_exc()
    outcome["body"] = b"".join(fragments).decode("utf-8")
    return outcome


async def start_browser_game(encoded):
    readiness = await _dispatch({"method": "GET", "path": "/api/ready"})
    if readiness["status"] != 200 or not json.loads(readiness["body"])["ready"]:
        raise RuntimeError(f"Browser engine is not ready: {readiness['body']}")
    opening = await _dispatch({"method": "GET", "path": "/api/table"})
    if opening["status"] != 200:
        raise RuntimeError(f"Could not read the initial training table: {opening['body']}")
    table = json.loads(opening["body"])
    started = await _dispatch({
        "method": "POST",
        "path": "/api/table/new",
        "headers": [["content-type", "application/json"], ["x-table-revision", table["table_revision"]]],
        "body": _json({"player_count": table["player_count"], "table_style": json.loads(encoded)["style"]}),
    })
    if started["status"] != 200:
        raise RuntimeError(f"Could not start training table: {started['body']}")


async def browser_request(encoded):
    return _json(await _dispatch(json.loads(encoded)))
