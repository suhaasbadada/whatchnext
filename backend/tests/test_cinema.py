import json
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from fastapi.testclient import TestClient

from app import catalog, library, recommendations
from app.catalog import normalize
from app.main import app


def title(number):
    return {"id": number, "type": "movie", "name": f"Title {number}"}


class LocalLibraryTest(unittest.TestCase):
    def setUp(self):
        directory = self.enterContext(TemporaryDirectory())
        self.enterContext(patch.object(library, "DATABASE", Path(directory) / "test.sqlite3"))

    def client(self, cookies=None):
        return TestClient(app, base_url="http://127.0.0.1", cookies=cookies)

    def test_dedupe_undo_and_restart(self):
        with self.client() as client:
            self.assertEqual(client.get("/api/state").json()["entries"], [])
            edit = {"title": title(1), "choice": "watched"}
            first = client.post("/api/actions", json=edit).json()
            self.assertEqual(client.post("/api/actions", json=edit).json(), first)
            cookie = client.cookies.get("whatchnext_profile")
        with self.client({"whatchnext_profile": cookie}) as client:
            self.assertEqual(client.get("/api/state").json(), first)
            self.assertEqual(client.post("/api/undo", json={"token": first["undo"]}).json()["entries"], [])
        with self.client() as other:
            self.assertNotEqual(other.get("/api/state").cookies.get("whatchnext_profile"), cookie)

    def test_legacy_library_metadata_is_read_without_rewriting_saved_titles(self):
        legacy = {**title(1), "genres": [10770, 999999]}
        with self.client() as client:
            client.get("/api/state")
            profile = client.cookies.get("whatchnext_profile")
            with library.connection(write=True) as db:
                db.execute("INSERT INTO titles VALUES (?, ?, ?, 'watched', 1, 0, 0, 1)",
                           (profile, "movie:1", json.dumps(legacy)))
            entry = client.get("/api/state").json()["entries"][0]
            self.assertEqual(entry["title"]["genre_names"], ["TV movie"])
            self.assertIsNone(entry["title"]["vote_average"])
            self.assertIsNone(entry["title"]["vote_count"])
            self.assertTrue(entry["loved"])
            with library.connection() as db:
                self.assertEqual(json.loads(db.execute("SELECT title FROM titles").fetchone()[0]), legacy)

    def test_movie_and_tv_results_use_upstream_votes_and_known_genres(self):
        movie = catalog.convert({
            "id": 1, "title": "Movie", "genre_ids": [28, 999999, 28],
            "vote_average": 7.84, "vote_count": 1234,
        }, "movie")
        series = catalog.convert({"id": 2, "name": "Series", "genre_ids": [10765, 10768]}, "tv")
        self.assertEqual((movie.vote_average, movie.vote_count, movie.genre_names), (7.84, 1234, ["Action"]))
        self.assertEqual(series.genre_names, ["Sci-fi & fantasy", "War & politics"])
        self.assertIsNone(series.vote_count)

    def test_three_saved_picks_and_undo_restore_previous_status(self):
        with self.client() as client:
            client.get("/api/state")
            client.post("/api/actions", json={"title": title(1), "choice": "watching"})
            for number in range(1, 4):
                self.assertEqual(client.post("/api/actions", json={"title": title(number), "choice": "tonight"}).status_code, 200)
            self.assertEqual(client.post("/api/actions", json={"title": title(4), "choice": "tonight"}).status_code, 409)
            state = client.post("/api/actions", json={"title": title(3), "choice": "unshortlist"}).json()
            self.assertEqual([entry["status"] for entry in state["entries"]], ["watchlist", "watchlist", "watching"])
            self.assertEqual(sum(entry["tonight"] for entry in state["entries"]), 2)
            restored = client.post("/api/undo", json={"token": state["undo"]}).json()
            self.assertEqual(sum(entry["tonight"] for entry in restored["entries"]), 3)

    def test_exhausted_batch_refills_and_excludes_future_and_processed_titles(self):
        def upstream(_path, page):
            return {"total_pages": 2, "results": [
                {"id": page, "media_type": "movie", "title": f"Page {page}"},
                {"id": 10, "media_type": "movie", "title": "Unreleased", "release_date": "2099-01-01"},
            ]}

        with patch.object(recommendations, "tmdb_get", upstream), self.client() as client:
            client.get("/api/state")
            first = client.get("/api/showing?region=US").json()
            self.assertEqual([item["title"]["id"] for item in first["items"]], [1])
            skipped = client.post("/api/actions", json={"title": title(1), "choice": "skip"}).json()
            self.assertEqual(skipped["entries"], [])
            empty = client.get("/api/showing?region=US").json()
            self.assertEqual(empty, {"items": [], "next_page": 2})
            second = client.get(f"/api/showing?region=US&page={empty['next_page']}").json()
            self.assertEqual([item["title"]["id"] for item in second["items"]], [2])

    def test_normalization_preserves_telugu_marks(self):
        self.assertEqual(normalize("Léon: The Professional"), "leon the professional")
        self.assertEqual(normalize("దంగల్"), "దంగల్")

    def test_year_can_be_part_of_the_title(self):
        response = {"results": [{"id": 1, "title": "Blade Runner 2049", "release_date": "2017-10-06"}]}
        with patch.object(catalog, "tmdb_get", return_value=response):
            self.assertEqual(catalog.search("Blade Runner 2049", "movie", None)[0].year, "2017")

    def test_telugu_alias_is_checked_against_tmdb_title_type_and_year(self):
        rows = [
            {"id": 1, "title": "Dangal", "release_date": "1996-01-01"},
            {"id": 2, "title": "Dangal", "release_date": "2016-12-23"},
        ]
        with patch.object(catalog, "telugu_alias", return_value=("Dangal", 2016, "movie")), \
             patch.object(catalog, "tmdb_get", side_effect=lambda _endpoint, query, **_:
                          {"results": rows if query == "Dangal" else []}):
            self.assertEqual([title.id for title in catalog.search("దంగల్", None, None)], [2])
            self.assertEqual(catalog.search("దంగల్", "tv", None), [])
