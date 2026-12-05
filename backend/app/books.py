"""Open Library work search and an independent per-profile reading shelf."""

import re
from typing import Literal
from uuid import uuid4

from fastapi import HTTPException
from pydantic import BaseModel, Field

from .library import connection
from .provider import open_library_search

ReadingStatus = Literal["to_read", "reading", "read"]


class Book(BaseModel):
    id: str = Field(pattern=r"^OL[1-9]\d*W$", max_length=28)
    title: str = Field(min_length=1, max_length=500)
    authors: list[str] = Field(default_factory=list, max_length=8)
    year: int | None = None
    cover: int | None = Field(default=None, gt=0)


class BookEdit(BaseModel):
    book: Book
    status: ReadingStatus | Literal["remove"]


class ReadingChoice(BaseModel):
    book: Book
    choice: ReadingStatus | Literal["pass"]


def initialize():
    with connection(write=True) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS reading_shelf (
                profile TEXT NOT NULL, work_id TEXT NOT NULL, book TEXT NOT NULL,
                status TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (profile, work_id)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS reading_pass (
                profile TEXT NOT NULL, work_id TEXT NOT NULL, PRIMARY KEY (profile, work_id)
            )
        """)
        db.execute("""
            CREATE TABLE IF NOT EXISTS reading_deck_undo (
                profile TEXT PRIMARY KEY, token TEXT NOT NULL, book TEXT NOT NULL
            )
        """)


def _shelf(db, profile):
    return [
        {"book": Book.model_validate_json(row["book"]), "status": row["status"]}
        for row in db.execute(
            "SELECT book, status FROM reading_shelf WHERE profile = ? ORDER BY updated DESC", (profile,),
        )
    ]


def shelf(profile):
    with connection() as db:
        return _shelf(db, profile)


def edit(profile, change):
    book, status = change.book, change.status
    with connection(write=True) as db:
        db.execute("DELETE FROM reading_pass WHERE profile = ? AND work_id = ?", (profile, book.id))
        db.execute("DELETE FROM reading_deck_undo WHERE profile = ? AND json_extract(book, '$.id') = ?",
                   (profile, book.id))
        if status == "remove":
            db.execute("DELETE FROM reading_shelf WHERE profile = ? AND work_id = ?", (profile, book.id))
        else:
            _store(db, profile, book, status)
        return _shelf(db, profile)


def _store(db, profile, book, status):
    db.execute("""
        INSERT INTO reading_shelf VALUES (
            ?, ?, ?, ?, (SELECT coalesce(max(updated), 0) + 1 FROM reading_shelf WHERE profile = ?)
        )
        ON CONFLICT(profile, work_id) DO UPDATE
        SET book = excluded.book, status = excluded.status, updated = excluded.updated
        WHERE reading_shelf.status != excluded.status OR reading_shelf.book != excluded.book
    """, (profile, book.id, book.model_dump_json(), status, profile))


def _blocked(db, profile):
    return {row["work_id"] for row in db.execute("""
        SELECT work_id FROM reading_shelf WHERE profile = ?
        UNION SELECT work_id FROM reading_pass WHERE profile = ?
    """, (profile, profile))}


def deck_state(profile):
    with connection() as db:
        return _decision_state(db, profile)


def _decision_state(db, profile):
    action = db.execute("SELECT token FROM reading_deck_undo WHERE profile = ?", (profile,)).fetchone()
    return {"entries": _shelf(db, profile), "excluded": sorted(_blocked(db, profile)),
            "undo": action["token"] if action else None}


def decide(profile, change):
    with connection(write=True) as db:
        book, choice = change.book, change.choice
        if book.id in _blocked(db, profile):
            raise HTTPException(409, "This book is already on your shelf or has been passed.")
        if choice == "pass":
            db.execute("INSERT INTO reading_pass VALUES (?, ?)", (profile, book.id))
        else:
            _store(db, profile, book, choice)
        token = uuid4().hex
        db.execute("INSERT OR REPLACE INTO reading_deck_undo VALUES (?, ?, ?)",
                   (profile, token, book.model_dump_json()))
        return _decision_state(db, profile)


def undo(profile, token):
    with connection(write=True) as db:
        action = db.execute("SELECT token, book FROM reading_deck_undo WHERE profile = ?", (profile,)).fetchone()
        if not action or action["token"] != token:
            raise HTTPException(409, "That Next Read choice is no longer the latest.")
        book = Book.model_validate_json(action["book"])
        for table in ("reading_shelf", "reading_pass"):
            db.execute(f"DELETE FROM {table} WHERE profile = ? AND work_id = ?", (profile, book.id))
        db.execute("DELETE FROM reading_deck_undo WHERE profile = ?", (profile,))
        return {**_decision_state(db, profile), "restored": book}


def search(query):
    query = " ".join(query.split())
    if not query:
        return []
    isbn = re.sub(r"[\s-]", "", re.sub(r"^isbn\s*:?\s*", "", query, flags=re.I)).upper()
    if re.fullmatch(r"(?:\d{9}[\dX]|\d{13})", isbn):
        return _results(open_library_search(isbn=isbn))
    terms = _search_terms(query)
    return _results(open_library_search(q=terms)) if terms else []


def next_read(profile, page=1):
    entries = shelf(profile)
    # One deliberate lookup using the latest active/completed author's name, never the whole shelf.
    author = next(
        (entry["book"].authors[0] for entry in entries if entry["status"] in ("reading", "read")
         and entry["book"].authors), None,
    )
    terms = _search_terms(author) if author and page == 1 else ""
    if terms:
        try:
            payload = open_library_search(author=terms)
        except HTTPException:
            payload = None
        if payload is not None:
            found = [book for book in _results(payload) if author.casefold() in {name.casefold() for name in book.authors}]
            eligible, token = _deck_state(profile, found)
            if eligible:
                return {"author": author, "books": eligible, "next_page": 2, "undo": token}

    # One bounded, cacheable subject lookup; rotate categories as the reader advances.
    subjects = ("fiction", "science fiction", "mystery", "biography", "fantasy", "history")
    subject = subjects[(page - 1) % len(subjects)]
    payload = open_library_search(subject=subject, page=(page - 1) // len(subjects) + 1)
    eligible, token = _deck_state(profile, _results(payload))
    return {"author": None, "subject": subject, "books": eligible, "undo": token,
            "next_page": page + 1 if page < 24 else None}


def _deck_state(profile, candidates):
    with connection() as db:
        excluded = _blocked(db, profile)
        action = db.execute("SELECT token FROM reading_deck_undo WHERE profile = ?", (profile,)).fetchone()
        return [book for book in candidates if book.id not in excluded], action["token"] if action else None


def _search_terms(query):
    # Treat all tokens as text rather than passing through Solr fields/operators.
    return " ".join(f'"{word}"' for word in re.findall(r"[^\W_]+", query))


def _results(payload):
    books = {}
    for doc in payload.get("docs", []):
        if not isinstance(doc, dict):
            continue
        key = doc.get("key")
        name = doc.get("title")
        if not isinstance(key, str) or not isinstance(name, str) or not name.strip():
            continue
        key = key.removeprefix("/works/")
        if key in books or not re.fullmatch(r"OL[1-9]\d{0,24}W", key):
            continue
        authors = doc.get("author_name")
        year = doc.get("first_publish_year")
        cover = doc.get("cover_i")
        books[key] = Book(
            id=key, title=name.strip()[:500],
            authors=[author[:300] for author in authors[:8] if isinstance(author, str) and author.strip()]
            if isinstance(authors, list) else [],
            year=year if type(year) is int else None,
            cover=cover if type(cover) is int and cover > 0 else None,
        )
    return list(books.values())
