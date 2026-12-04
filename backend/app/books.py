"""Open Library work search and an independent per-profile reading shelf."""

import re
from typing import Literal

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


def initialize():
    with connection(write=True) as db:
        db.execute("""
            CREATE TABLE IF NOT EXISTS reading_shelf (
                profile TEXT NOT NULL, work_id TEXT NOT NULL, book TEXT NOT NULL,
                status TEXT NOT NULL, updated INTEGER NOT NULL, PRIMARY KEY (profile, work_id)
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
        if status == "remove":
            db.execute("DELETE FROM reading_shelf WHERE profile = ? AND work_id = ?", (profile, book.id))
        else:
            db.execute("""
                INSERT INTO reading_shelf VALUES (
                    ?, ?, ?, ?, (SELECT coalesce(max(updated), 0) + 1 FROM reading_shelf WHERE profile = ?)
                )
                ON CONFLICT(profile, work_id) DO UPDATE
                SET book = excluded.book, status = excluded.status, updated = excluded.updated
                WHERE reading_shelf.status != excluded.status OR reading_shelf.book != excluded.book
            """, (profile, book.id, book.model_dump_json(), status, profile))
        return _shelf(db, profile)


def search(query):
    query = " ".join(query.split())
    if not query:
        return []
    isbn = re.sub(r"[\s-]", "", re.sub(r"^isbn\s*:?\s*", "", query, flags=re.I)).upper()
    if re.fullmatch(r"(?:\d{9}[\dX]|\d{13})", isbn):
        return _results(open_library_search(isbn=isbn))
    terms = _search_terms(query)
    return _results(open_library_search(q=terms)) if terms else []


def next_read(profile):
    entries = shelf(profile)
    # One deliberate lookup using the latest active/completed author's name, never the whole shelf.
    author = next(
        (entry["book"].authors[0] for entry in entries if entry["status"] in ("reading", "read")
         and entry["book"].authors), None,
    )
    if not author:
        return {"author": None, "books": []}
    seen = {entry["book"].id for entry in entries}
    terms = _search_terms(author)
    finds = _results(open_library_search(author=terms)) if terms else []
    return {
        "author": author,
        "books": [book for book in finds if book.id not in seen and author.casefold() in
                  {name.casefold() for name in book.authors}][:3],
    }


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
