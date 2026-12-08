"""Private, versioned checkpoints of the engine, independent of the public API."""
from __future__ import annotations

import json
from collections import Counter
from dataclasses import asdict, fields

from .engine import Hand, Player, PokerTable, TrainingSettings
from .table_style import TableStylePayload

SNAPSHOT_VERSION = 2
TABLE_FIELDS = (
    "hand_number", "completed_hands", "dealer", "session_decisions",
    "session_assisted_decisions", "hero_faced_bets", "hero_folded_to_bets",
    "session_net_history", "session_start_value", "session_rebuys",
    "session_withdrawn", "rule_mismatch_count", "rule_mismatches",
)
HAND_FIELDS = tuple(item.name for item in fields(Hand) if item.name not in {"players", "review_revealed_seats"})


class InvalidTableSnapshot(ValueError):
    """A checkpoint cannot be restored safely."""


def _restore_action_boards(actions: list[dict]) -> None:
    for event in actions:
        event["board"] = tuple(event["board"])


def save_snapshot(table: PokerTable, clock_epoch: str) -> str:
    hand = table._require()
    mirror = table.rule_mirror
    checkpoint = {
        "format": SNAPSHOT_VERSION if table.table_style or table.awaiting_setup or table.settings.show_bot_styles else 1,
        "seed": table.seed,
        "player_count": table.player_count,
        "bot_buyins": table.bot_buyins,
        "rng": table.rng.getstate(),
        "players": [asdict(player) for player in table.players],
        "hand": {name: getattr(hand, name) for name in HAND_FIELDS},
        "settings": asdict(table.settings),
        "session_tags": dict(table.session_tags),
        "session_classes": table.session_classes,
        "table": {name: getattr(table, name) for name in TABLE_FIELDS},
        "mirror": [mirror.preblind_stacks, mirror.sb_seat] if mirror is not None else None,
        "turn_clock": [clock_epoch, table.hero_turn_started_at],
    }
    if checkpoint["format"] == SNAPSHOT_VERSION:
        checkpoint["table_style"] = asdict(table.table_style) if table.table_style else None
        checkpoint["awaiting_setup"] = table.awaiting_setup
        checkpoint["coach_session"] = dict(table.session_coach_events)
        checkpoint["study"] = {
            "decisions": table.saved_decisions, "marked": table.marked_decision, "notes": table.opponent_notes,
        }
    else:
        for name in ("show_bot_styles", "independent_practice", "auto_show_review"):
            checkpoint["settings"].pop(name)
        for name in ("pending_coach", "review_cards_revealed"):
            checkpoint["hand"].pop(name)
    if hand.review_revealed_seats:
        # Older readers unpack the hand object directly into Hand, so keep this
        # optional extension alongside it in both existing checkpoint formats.
        checkpoint["review_revealed_seats"] = hand.review_revealed_seats
    try:
        return json.dumps(checkpoint, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    except (ValueError, TypeError) as error:
        raise InvalidTableSnapshot("Could not encode training checkpoint") from error


def load_snapshot(blob: str, clock_epoch: str) -> PokerTable:
    try:
        checkpoint = json.loads(blob)
        if checkpoint["format"] not in {1, SNAPSHOT_VERSION}:
            raise InvalidTableSnapshot("Unsupported training checkpoint format")
        style = checkpoint["table_style"] if checkpoint["format"] == SNAPSHOT_VERSION else None
        table = PokerTable(
            seed=checkpoint["seed"], player_count=checkpoint["player_count"],
            table_style=TableStylePayload.model_validate(style).to_style() if style is not None else None,
        )
        if checkpoint["format"] == SNAPSHOT_VERSION:
            table.awaiting_setup = checkpoint["awaiting_setup"]
        table.bot_buyins = tuple(checkpoint["bot_buyins"])
        rng_version, rng_state, cached_gaussian = checkpoint["rng"]
        table.rng.setstate((rng_version, tuple(rng_state), cached_gaussian))
        table.players = [Player(**{**data, "cards": tuple(data["cards"])}) for data in checkpoint["players"]]
        hand = checkpoint["hand"]
        hand["acted_bet"] = {int(seat): bet for seat, bet in hand["acted_bet"].items()}
        _restore_action_boards(hand["action_log"])
        for decision in hand["decision_snapshots"]:
            _restore_action_boards(decision["prior_actions"])
        if pending := hand.get("pending_coach", {}).get("facts"):
            _restore_action_boards(pending["prior_actions"])
        table.hand = Hand(
            players=table.players, review_revealed_seats=checkpoint.get("review_revealed_seats", []), **hand,
        )
        table.settings = TrainingSettings(**checkpoint["settings"])
        table.session_tags = Counter(checkpoint["session_tags"])
        table.session_coach_events = Counter(checkpoint.get("coach_session", {}))
        study = checkpoint.get("study", {})
        table.saved_decisions = study.get("decisions", [])
        table.marked_decision = study.get("marked")
        table.opponent_notes = study.get("notes", {})
        table.session_classes = checkpoint["session_classes"]
        for categories in table.session_classes.values():
            for bucket in categories.values():
                bucket["tags"] = Counter(bucket["tags"])
        for name in TABLE_FIELDS:
            setattr(table, name, checkpoint["table"][name])
        epoch, started_at = checkpoint["turn_clock"]
        # A pending decision survives a restart, but the old timer does not.
        table.hero_turn_started_at = started_at if epoch == clock_epoch else None

        if checkpoint["mirror"] is not None:
            from .rules_mirror import ProductionRulesMirror, compare_table_to_mirror

            starts, small_blind = checkpoint["mirror"]
            table.rule_mirror = ProductionRulesMirror(tuple(starts), small_blind)
            for event in table.hand.action_log:
                table.rule_mirror.apply(event["seat"], event["action"], event["amount"])
            differences = compare_table_to_mirror(table, table.rule_mirror.facts())
            if differences and table.rule_mismatch_count == 0:
                raise InvalidTableSnapshot("Rule shadow differs from the saved table")
    except InvalidTableSnapshot:
        raise
    except (KeyError, ValueError, TypeError, IndexError, AttributeError, AssertionError) as error:
        raise InvalidTableSnapshot("Could not restore training checkpoint") from error
    return table
