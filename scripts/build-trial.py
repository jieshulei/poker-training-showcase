"""Record and package a quick, deterministic trial of the real beta.19 table."""
from __future__ import annotations

import argparse
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from record_showcase import request

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "frontend" / "dist-trial"
OPENING = {"seed": 6, "player_count": 9, "table_style": {"version": 1, "tightness": "balanced", "opening": "medium"}}
RAISE_TO = 800


def trace(client, actions):
    before = request(client, "/api/table")
    state = request(client, "/api/table/new", previous=before, payload=OPENING)
    hand = state["hand_id"]
    for kind, amount in actions:
        state = request(client, "/api/table/action", previous=state, payload={"action": kind, "amount": amount})
        if state["hand_id"] != hand:
            raise ValueError("A recorded branch left the seeded hand")
    return state


def record(client):
    nodes = []
    cards = {}
    showdown = {}

    def capture(path=()):
        if len(nodes) >= 48 or len(path) >= 20:
            raise ValueError("The trial exceeded its one-hand budget")
        state = trace(client, path)
        opponents = [seat for seat in state["seats"] if not seat["isHero"]]
        if len(opponents) != 8 or any(seat.get("cards") for seat in opponents):
            raise ValueError("A public state lost its original seats or disclosed an opponent's cards")

        index = len(nodes)
        node = {"view": {key: value for key, value in state.items() if key not in {"table_revision", "table_version"}}, "choices": []}
        nodes.append(node)
        if state["terminal"]:
            if not state.get("result") or not state.get("review"):
                raise ValueError("A terminal view lacks its real result or review")
            after = state
            for seat in opponents:
                seat_id = seat["id"]
                after = request(client, "/api/review/reveal", previous=after, payload={"seat_id": seat_id})
                hand = next(row["cards"] for row in after["seats"] if row["id"] == seat_id)
                if len(hand) != 2 or (seat_id in cards and cards[seat_id] != hand):
                    raise ValueError("Recorded branches disagree about the seeded deal")
                cards[seat_id] = hand
            if state["result"]["reason"] == "showdown":
                showdown[index] = after["result"]
            return index

        for action in state["legal_actions"]:
            kind = action["type"]
            if kind == "raise":
                if path or not action["min"] <= RAISE_TO < action["max"]:
                    continue
                amount = RAISE_TO
            elif kind in {"fold", "check", "call"}:
                amount = action.get("amount") if kind == "call" else None
            else:
                continue
            node["choices"].append({"kind": kind, "amount": amount, "next": capture((*path, (kind, amount)))})
        if not node["choices"]:
            raise ValueError("A live branch has no playable action")
        return index

    capture()
    if {choice["kind"] for choice in nodes[0]["choices"]} != {"fold", "call", "raise"}:
        raise ValueError("The opening must offer fold, call and a fixed raise")
    passive = 0
    while not nodes[passive]["view"]["terminal"]:
        choice = next(choice for choice in nodes[passive]["choices"] if choice["kind"] in {"check", "call"})
        passive = choice["next"]
    if nodes[passive]["view"]["result"]["reason"] != "showdown":
        raise ValueError("The follow-through branch must reach a showdown")
    return nodes, {"cards": cards, "showdown": showdown}


def inline(id_, payload) -> str:
    data = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")
    return f'<script id="{id_}" type="application/json">{data}</script>'


def main() -> None:
    argparse.ArgumentParser(description=__doc__).parse_args()
    for key in ("POKER_SESSION_DB", "POKER_ISOLATED_SESSIONS", "POKER_DIST", "POKER_ENABLE_DOCS"):
        os.environ.pop(key, None)
    sys.path.insert(0, str(ROOT / "backend"))
    from app.main import app

    with TestClient(app) as client:
        nodes, reveals = record(client)
    npm = shutil.which("npm.cmd" if os.name == "nt" else "npm")
    if npm is None:
        raise FileNotFoundError("npm")
    subprocess.run(
        [npm, "--prefix", str(ROOT / "frontend"), "run", "build", "--", "--base", "./", "--outDir", str(OUT)],
        check=True, env={**os.environ, "VITE_TRIAL_PLAY": "1", "VITE_BROWSER_PLAY": "0"},
    )
    page = OUT / "index.html"
    html = page.read_text(encoding="utf-8")
    if html.count("</body>") != 1:
        raise ValueError("The entry page has no unique end of body")
    content = inline("poker-trial-recording", nodes)
    title = html.replace("牌桌手记 · 本地扑克训练桌", "牌桌手记 · 单手试玩")
    page.write_text(title.replace("</body>", f"{content}\n</body>"), encoding="utf-8", newline="\n")
    (OUT / "trial-reveals.json").write_text(
        json.dumps(reveals, ensure_ascii=False, separators=(",", ":")), encoding="utf-8", newline="\n",
    )
    print(f"Recorded {len(nodes)} engine states with a reachable showdown. Output: {OUT}")


if __name__ == "__main__":
    main()
