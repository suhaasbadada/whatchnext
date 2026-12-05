import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import books, library, provider
from app.catalog_cache import CatalogCache
from app.main import app


def doc(work, title="A Book", author="An Author"):
    return {"key": f"/works/{work}", "title": title, "author_name": [author],
            "first_publish_year": 1971, "cover_i": 42}


class BooksTest(unittest.TestCase):
    def setUp(self):
        path = Path(self.enterContext(TemporaryDirectory()))
        self.enterContext(patch.object(library, "DATABASE", path / "library.sqlite3"))
        self.enterContext(patch.object(provider, "cache", CatalogCache(path / "cache.sqlite3")))

    def client(self, cookies=None):
        return TestClient(app, base_url="http://127.0.0.1", cookies=cookies)

    def test_title_author_and_isbn_search_unique_works(self):
        upstream = {"docs": [doc("OL125W"), doc("OL125W"), doc("OL44M"), {"key": "OL24W", "title": "Another"}]}
        with patch.object(books, "open_library_search", return_value=upstream) as lookup, self.client() as client:
            result = client.get("/api/books/search", params={"q": "A Book!"}).json()
            self.assertEqual([book["id"] for book in result], ["OL125W", "OL24W"])
            lookup.assert_called_with(q='"A" "Book"')
            self.assertIsNone(result[1]["cover"])
            self.assertEqual(result[1]["authors"], [])
            client.get("/api/books/search", params={"q": "An Author"}).raise_for_status()
            lookup.assert_called_with(q='"An" "Author"')
            client.get("/api/books/search", params={"q": "ISBN: 978-0-441-47812-5"}).raise_for_status()
            lookup.assert_called_with(isbn="9780441478125")

    def test_shelf_is_work_based_private_and_separate_from_cinema_undo(self):
        book = {"id": "OL125W", "title": "A Book"}
        with self.client() as client:
            client.get("/api/state")
            cookie = dict(client.cookies)
            film = client.post("/api/actions", json={"title": {"id": 125, "type": "movie", "name": "A Film"},
                                                    "choice": "watched"}).json()
            for status in ["to_read", "reading", "read"]:
                response = client.post("/api/books/shelf", json={"book": book, "status": status})
                self.assertEqual(response.headers["cache-control"], "private, no-store")
                self.assertEqual([entry["status"] for entry in response.json()], [status])
            self.assertEqual(client.get("/api/state").json(), film)
        with self.client(cookie) as client:
            self.assertEqual(client.get("/api/books/shelf").json()[0]["status"], "read")
            client.post("/api/undo", json={"token": film["undo"]}).raise_for_status()
            self.assertEqual(client.get("/api/books/shelf").json()[0]["book"]["id"], "OL125W")
            with self.client() as other:
                self.assertEqual(other.get("/api/books/shelf").json(), [])
            self.assertEqual(client.post("/api/books/shelf", json={"book": book, "status": "remove"}).json(), [])

    def test_next_read_one_author_lookup_excludes_saved_and_unrelated_works(self):
        book = {"id": "OL125W", "title": "A Book", "authors": ["An Author"]}
        results = {"docs": [doc("OL125W"), doc("OL127W", "Another Book"), doc("OL128W", author="Someone Else")]}
        with patch.object(books, "open_library_search", return_value=results) as lookup, self.client() as client:
            starter = client.get("/api/books/next").json()
            self.assertEqual(starter["subject"], "fiction")
            self.assertEqual(len(starter["books"]), 3)
            lookup.assert_called_once_with(subject="fiction", page=1)
            lookup.reset_mock()
            client.post("/api/books/shelf", json={"book": book, "status": "reading"}).raise_for_status()
            found = client.get("/api/books/next").json()
            self.assertEqual(found["author"], "An Author")
            self.assertEqual([book["id"] for book in found["books"]], ["OL127W"])
            lookup.assert_called_once_with(author='"An" "Author"')

    def test_book_deck_pass_status_and_undo_stay_out_of_cinema_history(self):
        book = {"id": "OL125W", "title": "A Book"}
        with patch.object(books, "open_library_search", return_value={"docs": [doc("OL125W")]}), self.client() as client:
            initial = client.get("/api/state").json()
            for choice in ("pass", "to_read", "reading", "read"):
                self.assertEqual(client.get("/api/books/next").json()["books"][0]["id"], book["id"])
                result = client.post("/api/books/deck/action", json={"book": book, "choice": choice})
                self.assertEqual(result.status_code, 200)
                self.assertEqual(client.get("/api/books/next").json()["books"], [])
                self.assertEqual(client.post("/api/books/deck/action", json={"book": book, "choice": choice}).status_code, 409)
                self.assertEqual([e["status"] for e in result.json()["entries"]], [] if choice == "pass" else [choice])
                undone = client.post("/api/books/deck/undo", json={"token": result.json()["undo"]})
                self.assertEqual(undone.json()["restored"]["id"], book["id"])
                self.assertEqual(undone.json()["excluded"], [])
            self.assertEqual(client.get("/api/state").json(), initial)

    def test_open_library_uses_identified_cached_provider(self):
        with patch.object(provider, "_get", return_value={"docs": [doc("OL125W")]}) as upstream, self.client():
            first = books.search("A Book")
            self.assertEqual(first, books.search("a BOOK"))
        upstream.assert_called_once()
        args = upstream.call_args.args
        self.assertEqual(args[0], "https://openlibrary.org/search.json")
        self.assertIn("WhatchNext", args[2]["User-Agent"])
