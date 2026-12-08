"""Export the public demo branches from the real engine at a fixed seed."""

import argparse
import json
import os
import sys
from pathlib import Path

from fastapi.testclient import TestClient


ROOT = Path(__file__).resolve().parents[1]
SEED = 6
STYLE = {"version": 1, "tightness": "loose", "opening": "large"}
FIELDS = ("street", "pot", "community_cards", "hero_cards", "hero_id", "terminal")
SEAT_FIELDS = ("id", "name", "stack", "bet", "position", "isHero", "isDealer", "isFolded")
ACTION_FIELDS = ("actor", "action", "amount", "street", "position")
REVIEW_FIELDS = ("street", "position", "pot", "to_call", "pot_odds_pct", "action", "attention")


def select(item, keys):
    return {key: item[key] for key in keys if key in item}


def request(client, path, *, previous=None, payload=None):
    if previous is None:
        response = client.get(path)
    else:
        response = client.post(path, json=payload, headers={"X-Table-Revision": previous["table_revision"]})
    response.raise_for_status()
    return response.json()


def trail(client, actions):
    state = request(client, "/api/table")
    state = request(client, "/api/table/new", previous=state, payload={
        "seed": SEED, "player_count": 9, "table_style": STYLE,
    })
    hand = state["hand_id"]
    for action, amount in actions:
        state = request(client, "/api/table/action", previous=state, payload={"action": action, "amount": amount})
        if state["hand_id"] != hand:
            raise ValueError("a published branch left the seeded hand")
    return state


def choices(state, *, first):
    available = {action["type"]: action for action in state["legal_actions"]}
    for key in ("fold", "check", "call"):
        if key in available:
            yield key, available[key].get("amount") if key == "call" else None
    if first and "raise" in available:
        raise_to = available["raise"]
        amount = max(raise_to["min"], 800)
        if amount < raise_to["max"]:
            yield "raise", amount


def capture(client, nodes, path=()):
    state = trail(client, path)
    if len(path) > 18 or len(nodes) > 70:
        raise ValueError("the fixed demo exceeded its expected size")
    if len(state["seats"]) != 9 or any(seat.get("cards") for seat in state["seats"] if not seat.get("isHero")):
        raise ValueError("expected nine seats with opponents' cards hidden")
    node_id = len(nodes)
    node = select(state, FIELDS)
    node["seats"] = [select(seat, SEAT_FIELDS) for seat in state["seats"]]
    node["actions"] = [select(action, ACTION_FIELDS) for action in state["actions"]]
    node["choices"] = []
    nodes.append(node)

    if state.get("terminal"):
        node["result"] = select(state["result"], ("reason", "winners", "pot", "hero_net"))
        node["review"] = [select(decision, REVIEW_FIELDS) for decision in state["review"]["decisions"]]
        opponents = {}
        for seat in state["seats"]:
            if not seat.get("isHero"):
                state = request(client, "/api/review/reveal", previous=state, payload={"seat_id": seat["id"]})
                cards = next(row.get("cards", []) for row in state["seats"] if row["id"] == seat["id"])
                if len(cards) != 2:
                    raise ValueError(f"missing terminal reveal for {seat['id']}")
                opponents[seat["id"]] = cards
        node["reveals"] = opponents
    else:
        for action, amount in choices(state, first=not path):
            successor = capture(client, nodes, (*path, (action, amount)))
            node["choices"].append({"action": action, "amount": amount, "next": successor})
        if not node["choices"]:
            raise ValueError("every non-terminal demo state must offer an action")
    return node_id


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    os.environ.pop("POKER_SESSION_DB", None)
    os.environ["POKER_ISOLATED_SESSIONS"] = "1"
    sys.path.insert(0, str(ROOT / "backend"))
    from app.main import app

    nodes = []
    with TestClient(app) as client:
        root = capture(client, nodes)
    if {entry["action"] for entry in nodes[root]["choices"]} != {"fold", "call", "raise"}:
        raise ValueError("the first decision must offer the three advertised choices")
    demo = {"root": root, "nodes": nodes}
    args.output.write_text(json.dumps(demo, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Exported {len(nodes)} states from seed {SEED}.")


if __name__ == "__main__":
    main()
