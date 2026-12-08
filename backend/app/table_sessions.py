"""Browser tables for the single-worker invitation preview."""
from __future__ import annotations

import hashlib
import hmac
import secrets
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import closing, contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from time import monotonic

from .engine import PokerTable
from .table_snapshot import InvalidTableSnapshot, load_snapshot, save_snapshot

SESSION_COOKIE = "poker_training_session"
SAVED_SESSION_COOKIE = "poker_training_saved_session"


class SessionStorageError(RuntimeError):
    """Training data could not be safely accessed."""


class SessionWriteConflict(RuntimeError):
    def __init__(self, instance: str, version: int | None):
        self.instance = instance
        self.version = version


@dataclass
class TableSession:
    table: PokerTable
    instance: str = field(default_factory=lambda: secrets.token_hex(16))
    version: int = 0
    lock: threading.Lock = field(default_factory=threading.Lock)
    last_used: float = field(default_factory=monotonic)
    in_use: int = 0


class TableSessions:
    mode = "in_memory_per_browser_no_persistence"
    cookie_name = SESSION_COOKIE
    cookie_max_age: int | None = None

    def __init__(self, create_table: Callable[[], PokerTable], *, capacity: int = 32, idle_seconds: float = 86400):
        self._create_table = create_table
        self._capacity = capacity
        self._idle_seconds = idle_seconds
        self._sessions: dict[str, TableSession] = {}
        self._lock = threading.Lock()

    @contextmanager
    def use(self, token: str | None, *, create: bool = False) -> Iterator[tuple[str, TableSession] | None]:
        with self._lock:
            now = monotonic()
            expired = [
                key for key, session in self._sessions.items()
                if session.in_use == 0 and now - session.last_used >= self._idle_seconds
            ]
            for key in expired:
                del self._sessions[key]
            session = self._sessions.get(token) if token else None
            if session is None and create and len(self._sessions) < self._capacity:
                token = secrets.token_urlsafe(32)
                session = self._sessions[token] = TableSession(self._create_table())
            if session is not None:
                session.in_use += 1

        if session is None or token is None:
            yield None
            return
        try:
            with session.lock:
                yield token, session
        finally:
            with self._lock:
                session.last_used = monotonic()
                session.in_use -= 1


class SQLiteTableSessions:
    """Load a detached table and atomically replace its checkpoint on a write."""

    mode = "sqlite_per_browser_persistent"
    cookie_name = SAVED_SESSION_COOKIE
    cookie_max_age = 90 * 24 * 60 * 60

    def __init__(self, path: Path, create_table: Callable[[], PokerTable], *, capacity: int = 32):
        self._uri = path.resolve().as_uri()
        self._create_table = create_table
        self._capacity = capacity
        self._epoch = secrets.token_bytes(16)
        with self._connect(initialize=True) as database:
            database.execute("BEGIN IMMEDIATE")
            schema_version = database.execute("PRAGMA user_version").fetchone()[0]
            if schema_version == 0:
                if database.execute("SELECT 1 FROM sqlite_schema LIMIT 1").fetchone():
                    raise SessionStorageError("Choose a dedicated database for browser training sessions")
                database.execute(
                    "CREATE TABLE browser_sessions ("
                    "lookup_key BLOB PRIMARY KEY, version INTEGER NOT NULL CHECK(version >= 0), "
                    "checkpoint TEXT NOT NULL) WITHOUT ROWID"
                )
                database.execute("PRAGMA user_version = 1")
            elif schema_version != 1:
                raise SessionStorageError("Unsupported browser session database schema")
            database.execute("SELECT lookup_key, version, checkpoint FROM browser_sessions LIMIT 0")

    @contextmanager
    def _connect(self, *, initialize: bool = False) -> Iterator[sqlite3.Connection]:
        mode = "rwc" if initialize else "rw"
        try:
            with closing(sqlite3.connect(f"{self._uri}?mode={mode}", uri=True, timeout=3)) as database, database:
                database.execute("PRAGMA synchronous = FULL")
                yield database
        except sqlite3.Error as error:
            raise SessionStorageError("Browser session database unavailable") from error

    def is_ready(self) -> bool:
        try:
            with self._connect() as database:
                database.execute("SELECT lookup_key, version, checkpoint FROM browser_sessions LIMIT 0")
        except SessionStorageError:
            return False
        return True

    def _create(self, lookup_key: bytes, checkpoint: str) -> bool:
        with self._connect() as database:
            inserted = database.execute(
                "INSERT INTO browser_sessions (lookup_key, version, checkpoint) "
                "SELECT ?, 0, ? WHERE (SELECT count(*) FROM browser_sessions) < ?",
                (lookup_key, checkpoint, self._capacity),
            )
            return inserted.rowcount == 1

    def _save(self, lookup_key: bytes, previous_version: int, session: TableSession) -> None:
        checkpoint = save_snapshot(session.table, self._epoch.hex())
        with self._connect() as database:
            updated = database.execute(
                "UPDATE browser_sessions SET version = ?, checkpoint = ? WHERE lookup_key = ? AND version = ?",
                (session.version, checkpoint, lookup_key, previous_version),
            )
            if updated.rowcount != 1:
                latest = database.execute(
                    "SELECT version FROM browser_sessions WHERE lookup_key = ?", (lookup_key,),
                ).fetchone()
                raise SessionWriteConflict(session.instance, latest[0] if latest is not None else None)

    @contextmanager
    def use(self, token: str | None, *, create: bool = False) -> Iterator[tuple[str, TableSession] | None]:
        record = None
        if token:
            lookup_key = hashlib.sha256(token.encode()).digest()
            with self._connect() as database:
                record = database.execute(
                    "SELECT version, checkpoint FROM browser_sessions WHERE lookup_key = ?", (lookup_key,),
                ).fetchone()

        try:
            if record is not None:
                original_version, checkpoint = record
                table = load_snapshot(checkpoint, self._epoch.hex())
            elif create:
                token = secrets.token_urlsafe(32)
                lookup_key = hashlib.sha256(token.encode()).digest()
                table = self._create_table()
                if not self._create(lookup_key, save_snapshot(table, self._epoch.hex())):
                    yield None
                    return
                original_version = 0
            else:
                yield None
                return

            # The credential is per-table and changes on every backend start.
            instance = hmac.digest(self._epoch, lookup_key, "sha256").hex()[:32]
            session = TableSession(table, instance=instance, version=original_version)
            yield token, session
            if session.version != original_version:
                self._save(lookup_key, original_version, session)
        except InvalidTableSnapshot as error:
            raise SessionStorageError("Browser session checkpoint unavailable") from error
