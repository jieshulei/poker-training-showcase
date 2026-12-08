"""Serve a built candidate alongside its API for loopback-only playtesting."""
from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path

import uvicorn
from fastapi.responses import Response
from fastapi.staticfiles import StaticFiles


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--backend", type=Path, required=True)
    parser.add_argument("--dist", type=Path, required=True)
    parser.add_argument("--database", type=Path, required=True)
    parser.add_argument("--port", required=True, type=int)
    args = parser.parse_args()
    backend = args.backend.resolve(strict=True)
    dist = args.dist.resolve(strict=True)
    db = args.database.resolve()
    if db.is_relative_to(dist):
        parser.error("keep the database outside the public files")
    os.environ["POKER_SESSION_DB"] = str(db)
    os.environ["POKER_DIST"] = str(dist)
    os.environ["POKER_ENABLE_DOCS"] = ""
    sys.path.insert(0, str(backend))
    from app.main import app

    @app.middleware("http")
    async def prevent_stale_app_files(request, call_next) -> Response:
        response = await call_next(request)
        if request.url.path in {"/", "/index.html", "/release.json"}:
            response.headers["Cache-Control"] = "no-store"
        return response

    app.mount("/", StaticFiles(directory=dist, html=True), name="preview")
    uvicorn.run(app, host="127.0.0.1", port=args.port, workers=1)


if __name__ == "__main__":
    main()
