"""Bounded persistent responses, with one in-flight request per key per process."""

import hashlib
import json
import sqlite3
from concurrent.futures import Future
from contextlib import closing, contextmanager
from dataclasses import dataclass
from threading import Lock
from time import time
from typing import Any, Callable

Payload = dict[str, Any]


class UpstreamError(Exception):
    def __init__(self, message: str, *, temporary: bool = False, retry_after: int | None = None):
        super().__init__(message)
        self.temporary = temporary
        self.retry_after = retry_after


@dataclass(frozen=True)
class CachePolicy:
    fresh: int
    stale: int


class CatalogCache:
    def __init__(self, path, *, clock=time, max_entries=1024, max_bytes=32 * 1024**2):
        self.path = path
        self.clock = clock
        self.max_entries = max_entries
        self.max_bytes = max_bytes
        self._lock = Lock()
        self._flights: dict[str, Future[Payload]] = {}

    @contextmanager
    def _connect(self):
        with closing(sqlite3.connect(self.path, timeout=3)) as db, db:
            db.row_factory = sqlite3.Row
            yield db

    def initialize(self):
        self.path.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
        with self._connect() as db:
            db.execute("PRAGMA auto_vacuum = INCREMENTAL")
            db.execute("PRAGMA journal_mode = WAL")
            db.executescript("""
                CREATE TABLE IF NOT EXISTS responses (
                    key TEXT PRIMARY KEY, payload TEXT, saved REAL NOT NULL,
                    fresh_until REAL NOT NULL, stale_until REAL NOT NULL,
                    retry_at REAL NOT NULL
                );
                CREATE TABLE IF NOT EXISTS provider_cooldown (
                    provider TEXT PRIMARY KEY, retry_at REAL NOT NULL
                );
            """)
            self._prune(db, self.clock())

    def get(self, provider: str, endpoint: str, params: dict[str, str], policy: CachePolicy,
            load: Callable[[], Payload]) -> Payload:
        # Keep private query strings out of the key store and credentials out of the key entirely.
        canonical = json.dumps([provider, endpoint, params], sort_keys=True, ensure_ascii=False)
        key = hashlib.sha256(canonical.encode()).hexdigest()
        hit = self._response(key)
        if hit and hit["fresh_until"] > self.clock():
            return json.loads(hit["payload"])

        with self._lock:
            flight = self._flights.get(key)
            leader = flight is None
            if leader:
                flight = self._flights[key] = Future()
        if not leader:
            return flight.result()
        try:
            value = self._refresh(provider, key, policy, load)
            flight.set_result(value)
            return value
        except BaseException as error:
            flight.set_exception(error)
            raise
        finally:
            with self._lock:
                self._flights.pop(key)

    def _response(self, key):
        with self._connect() as db:
            return db.execute("SELECT * FROM responses WHERE key = ?", (key,)).fetchone()

    def _refresh(self, provider, key, policy, load):
        # A different flight may have completed since the first cache read.
        hit = self._response(key)
        now = self.clock()
        if hit and hit["fresh_until"] > now:
            return json.loads(hit["payload"])
        with self._connect() as db:
            cooldown = db.execute(
                "SELECT retry_at FROM provider_cooldown WHERE provider = ?", (provider,),
            ).fetchone()
        retry_at = max(hit["retry_at"] if hit else 0, cooldown["retry_at"] if cooldown else 0)
        if retry_at > now:
            if hit and hit["stale_until"] > now:
                return json.loads(hit["payload"])
            raise UpstreamError("The catalog is temporarily unavailable. Try again shortly.",
                                temporary=True, retry_after=max(1, int(retry_at - now)))
        try:
            value = load()
        except UpstreamError as error:
            if not error.temporary:
                raise
            now = self.clock()
            retry_at = now + (error.retry_after or 15)
            with self._connect() as db:
                db.execute("""
                    INSERT INTO responses VALUES (?, NULL, ?, 0, 0, ?)
                    ON CONFLICT(key) DO UPDATE SET retry_at = excluded.retry_at
                """, (key, now, retry_at))
                if error.retry_after:
                    db.execute("""
                        INSERT INTO provider_cooldown VALUES (?, ?)
                        ON CONFLICT(provider) DO UPDATE SET retry_at = max(retry_at, excluded.retry_at)
                    """, (provider, retry_at))
                self._prune(db, now)
            if hit and hit["stale_until"] > now:
                return json.loads(hit["payload"])
            raise
        payload = json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        if len(payload.encode()) <= min(512 * 1024, self.max_bytes):
            now = self.clock()
            with self._connect() as db:
                db.execute("INSERT OR REPLACE INTO responses VALUES (?, ?, ?, ?, ?, 0)",
                           (key, payload, now, now + policy.fresh, now + policy.fresh + policy.stale))
                self._prune(db, now)
        return value

    def _prune(self, db, now):
        db.execute("DELETE FROM provider_cooldown WHERE retry_at <= ?", (now,))
        db.execute("DELETE FROM responses WHERE max(stale_until, retry_at) <= ?", (now,))
        db.execute("""
            DELETE FROM responses WHERE key IN (
                SELECT key FROM (
                    SELECT key, row_number() OVER newest AS n,
                        sum(coalesce(length(CAST(payload AS BLOB)), 0)) OVER newest AS bytes
                    FROM responses WINDOW newest AS (ORDER BY saved DESC, key)
                ) WHERE n > ? OR bytes > ?
            )
        """, (self.max_entries, self.max_bytes))
        db.execute("PRAGMA incremental_vacuum(16)")
