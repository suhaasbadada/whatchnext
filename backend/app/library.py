"""Local library, with serialized per-profile edits and one-step undo."""

import json
import sqlite3
from contextlib import closing, contextmanager
from uuid import uuid4

from fastapi import HTTPException

from .config import DATABASE
from .schemas import Title


def initialize():
    DATABASE.parent.mkdir(mode=0o700, parents=True, exist_ok=True)
    with closing(sqlite3.connect(DATABASE)) as db:
        db.execute("PRAGMA journal_mode = WAL")
        db.executescript("""
            CREATE TABLE IF NOT EXISTS titles (
                profile TEXT, key TEXT, title TEXT NOT NULL,
                status TEXT, loved INTEGER NOT NULL, passed INTEGER NOT NULL,
                tonight INTEGER NOT NULL, updated INTEGER NOT NULL,
                PRIMARY KEY (profile, key)
            );
            CREATE TABLE IF NOT EXISTS last_action (
                profile TEXT PRIMARY KEY, token TEXT NOT NULL, key TEXT NOT NULL,
                previous TEXT
            );
        """)


@contextmanager
def connection(write=False):
    with closing(sqlite3.connect(DATABASE, timeout=8)) as db, db:
        db.row_factory = sqlite3.Row
        db.execute("BEGIN IMMEDIATE" if write else "BEGIN")
        yield db


def _state(db, profile):
    rows = db.execute(
        "SELECT * FROM titles WHERE profile = ? ORDER BY updated DESC", (profile,),
    ).fetchall()
    action = db.execute("SELECT token FROM last_action WHERE profile = ?", (profile,)).fetchone()
    return {
        "entries": [
            {"title": Title.model_validate_json(row["title"]).model_dump(), "status": row["status"], "loved": bool(row["loved"]),
             "tonight": bool(row["tonight"])}
            for row in rows if row["status"] or row["tonight"]
        ],
        "excluded": [row["key"] for row in rows],
        "undo": action["token"] if action else None,
    }


def state(profile):
    with connection() as db:
        return _state(db, profile)


def _store(db, row):
    db.execute("""
        INSERT INTO titles (profile, key, title, status, loved, passed, tonight, updated)
        VALUES (:profile, :key, :title, :status, :loved, :passed, :tonight, :updated)
        ON CONFLICT (profile, key) DO UPDATE SET title=excluded.title, status=excluded.status,
            loved=excluded.loved, passed=excluded.passed, tonight=excluded.tonight, updated=excluded.updated
    """, row)


def apply(profile, action):
    title, choice = action.title, action.choice
    with connection(write=True) as db:
        existing = db.execute(
            "SELECT * FROM titles WHERE profile = ? AND key = ?", (profile, title.key),
        ).fetchone()
        previous = dict(existing) if existing else None
        row = previous.copy() if previous else dict(status=None, loved=0, passed=0, tonight=0)
        original_flags = tuple(row[field] for field in ("status", "loved", "passed", "tonight"))
        if choice in ("watched", "watching", "watchlist"):
            row.update(status=choice, passed=0)
            if choice == "watched":
                row["tonight"] = 0
        elif choice == "save":
            row.update(status=row["status"] or "watchlist", passed=0)
        elif choice == "skip":
            row["passed"] = 1
        elif choice == "tonight" and not row["tonight"]:
            if row["status"] == "watched":
                raise HTTPException(409, "That title is already marked watched.")
            count = db.execute(
                "SELECT count(*) FROM titles WHERE profile = ? AND tonight = 1", (profile,),
            ).fetchone()[0]
            if count >= 3:
                raise HTTPException(409, "Tonight is full. Remove a pick before adding another.")
            row.update(status=row["status"] or "watchlist", tonight=1, passed=0)
        elif choice == "unshortlist":
            row["tonight"] = 0
        elif choice == "love":
            if not row["status"]:
                raise HTTPException(409, "Add the title to your library first.")
            row["loved"] = int(not row["loved"])
        elif choice == "remove":
            row.update(status=None, loved=0, passed=0, tonight=0)

        if original_flags == tuple(row[field] for field in ("status", "loved", "passed", "tonight")):
            return _state(db, profile)
        updated = db.execute("SELECT coalesce(max(updated), 0) + 1 FROM titles WHERE profile = ?", (profile,)).fetchone()[0]
        row.update(profile=profile, key=title.key, title=title.model_dump_json(exclude={"genre_names"}), updated=updated)
        _save_or_delete(db, row)
        db.execute(
            "INSERT OR REPLACE INTO last_action VALUES (?, ?, ?, ?)",
            (profile, uuid4().hex, title.key, json.dumps(previous) if previous else None),
        )
        return _state(db, profile)


def _save_or_delete(db, row):
    if row["status"] or row["passed"] or row["tonight"]:
        _store(db, row)
    else:
        db.execute("DELETE FROM titles WHERE profile = ? AND key = ?", (row["profile"], row["key"]))


def undo(profile, token):
    with connection(write=True) as db:
        action = db.execute("SELECT * FROM last_action WHERE profile = ?", (profile,)).fetchone()
        if not action or action["token"] != token:
            raise HTTPException(409, "This action is no longer the latest. Refresh to see the current library.")
        if action["previous"]:
            _store(db, json.loads(action["previous"]))
        else:
            db.execute("DELETE FROM titles WHERE profile = ? AND key = ?", (profile, action["key"]))
        db.execute("DELETE FROM last_action WHERE profile = ?", (profile,))
        return _state(db, profile)
