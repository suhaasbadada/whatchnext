import json
import sqlite3
import unittest
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from tempfile import TemporaryDirectory
from threading import Barrier, Event, Lock
from unittest.mock import patch

import requests
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app import library, provider
from app.catalog_cache import CachePolicy, CatalogCache, UpstreamError
from app.main import app


class CatalogCacheTest(unittest.TestCase):
    def setUp(self):
        directory = Path(self.enterContext(TemporaryDirectory()))
        self.path = directory / "catalog.sqlite3"
        self.now = 100
        self.cache = CatalogCache(self.path, clock=lambda: self.now)
        self.cache.initialize()
        self.enterContext(patch.object(library, "DATABASE", directory / "library.sqlite3"))
        self.enterContext(patch.object(provider, "cache", self.cache))
        self.enterContext(patch.object(provider, "TMDB_READ_TOKEN", None))
        self.enterContext(patch.object(provider, "TMDB_API_KEY", "test-only"))

    def test_feature_requests_are_cached_from_the_first_lookup_and_across_restart(self):
        calls = Counter()

        def upstream(url, params, **_kwargs):
            endpoint = url.split("/3/")[-1]
            signature = (endpoint, tuple(sorted((key, value) for key, value in params.items() if key != "api_key")))
            calls[signature] += 1
            year = params.get("primary_release_year") or params.get("first_air_date_year") or "2021"
            title = {"id": 567, "title": "Fixture", "release_date": f"{year}-02-01", "genre_ids": [18]}
            if endpoint == "movie/567/watch/providers":
                payload = {"results": {"US": {"flatrate": [{"provider_name": "Fixture US"}]},
                                       "GB": {"flatrate": [{"provider_name": "Fixture GB"}]}}}
            elif endpoint == "tv/567":
                payload = {"id": 567, "vote_count": 25, "vote_average": 8, "genres": [{"id": 35}]}
            else:
                payload = {"results": [{**title, **({"media_type": "movie"} if endpoint == "trending/all/week" else {})}],
                           "total_pages": 3}
            return make_response(payload)

        with patch.object(provider.requests, "get", side_effect=upstream):
            with TestClient(app, base_url="http://127.0.0.1") as client:
                client.get("/api/state")
                cookies = dict(client.cookies)
                for _ in range(2):
                    self.assertEqual(client.get("/api/search?q=Fixture&kind=movie&year=2021").status_code, 200)
                    self.assertEqual(client.get("/api/showing?region=US&page=1").status_code, 200)
                    self.assertEqual(client.get("/api/availability/movie/567?region=US").json()["groups"][0]["names"], ["Fixture US"])
                # One raw TMDB response contains multiple countries; the app still isolates the projections.
                self.assertEqual(client.get("/api/availability/movie/567?region=GB").json()["groups"][0]["names"], ["Fixture GB"])
                client.post("/api/actions", json={"title": {"id": 567, "type": "tv", "name": "Fixture"}, "choice": "watched"})
                for _ in range(2):
                    self.assertEqual(client.post("/api/library/metadata").json()["entries"][0]["title"]["vote_count"], 25)
                self.assertEqual(sum(calls.values()), 4)
                for _ in range(2):
                    self.assertEqual(client.get("/api/showing?region=US&page=1").status_code, 200)
                self.assertEqual(sum(calls.values()), 6)

            restarted = CatalogCache(self.path, clock=lambda: self.now)
            with patch.object(provider, "cache", restarted), TestClient(
                app, base_url="http://127.0.0.1", cookies=cookies,
            ) as client:
                client.get("/api/search?q=fixture&year=2021&kind=movie")
                client.get("/api/showing?region=US&page=1")
                client.get("/api/availability/movie/567?region=GB")
                client.post("/api/library/metadata")
                self.assertEqual(sum(calls.values()), 6)
                client.get("/api/search?q=Fixture&kind=movie&year=2020")
                client.get("/api/search?q=Fixture&kind=tv&year=2021")
                client.get("/api/showing?region=US&page=2")
                for country in ("US", "GB", "US"):
                    client.get(f"/api/showing?region={country}&provider=8&page=1")
                self.assertEqual(sum(calls.values()), 15)
                self.assertTrue(all(count == 1 for count in calls.values()))
            with sqlite3.connect(self.path) as db:
                keys = db.execute("SELECT key FROM responses").fetchall()
                self.assertTrue(all(len(key) == 64 and "Fixture" not in key and "test-only" not in key for key, in keys))

    def test_concurrent_duplicates_share_one_request(self):
        entered = Event()
        release = Event()
        group = Barrier(8)
        calls = Counter()
        lock = Lock()

        def upstream(*_args, **_kwargs):
            with lock:
                calls["upstream"] += 1
            entered.set()
            if not release.wait(5):
                self.fail("upstream wasn't released")
            return make_response({"results": []})

        def lookup():
            group.wait(5)
            return provider.tmdb_get("/search/movie/", query="  A   Title ", page=1)

        with patch.object(provider.requests, "get", side_effect=upstream), ThreadPoolExecutor(8) as pool:
            jobs = [pool.submit(lookup) for _ in range(8)]
            try:
                self.assertTrue(entered.wait(5))
            finally:
                release.set()
            self.assertEqual([job.result(5) for job in jobs], [{"results": []}] * 8)
            provider.tmdb_get("search/movie", page="1", query="a title", api_key="excluded")
        self.assertEqual(calls["upstream"], 1)

    def test_expiry_stale_window_and_failure_cooldown(self):
        policy = CachePolicy(fresh=10, stale=50)
        attempts = []

        def refresh():
            attempts.append(self.now)
            if len(attempts) == 1:
                return {"results": [1]}
            raise UpstreamError("network failure", temporary=True)

        def lookup():
            return self.cache.get("tmdb", "search/movie", {}, policy, refresh)

        self.assertEqual(lookup(), {"results": [1]})
        self.now = 109
        self.assertEqual(lookup(), {"results": [1]})
        self.now = 110
        self.assertEqual(lookup(), {"results": [1]})
        self.now = 115
        self.assertEqual(lookup(), {"results": [1]})
        self.now = 160
        with self.assertRaises(UpstreamError):
            lookup()
        with self.assertRaises(UpstreamError):
            lookup()
        self.assertEqual(attempts, [100, 110, 160])

    def test_rate_limit_waits_across_keys_and_restart_but_fresh_hits_survive(self):
        responses = [make_response({"results": []}), make_response({}, 429, {"Retry-After": "45"}),
                     make_response({"id": 1})]
        with patch.object(provider.requests, "get", side_effect=responses) as upstream:
            provider.tmdb_get("trending/all/week", page=1)
            with self.assertRaises(HTTPException) as error:
                provider.tmdb_get("search/movie", query="a")
            self.assertEqual(error.exception.headers, {"Retry-After": "45"})
            restarted = CatalogCache(self.path, clock=lambda: self.now)
            with patch.object(provider, "cache", restarted):
                self.assertEqual(provider.tmdb_get("trending/all/week", page=1), {"results": []})
                with self.assertRaises(HTTPException):
                    provider.tmdb_get("movie/1")
                self.assertEqual(upstream.call_count, 2)
                self.now += 45
                self.assertEqual(provider.tmdb_get("movie/1"), {"id": 1})
                self.assertEqual(upstream.call_count, 3)

    def test_bounded_storage_and_wikipedia_empty_vs_error(self):
        small = CatalogCache(self.path, clock=lambda: self.now, max_entries=2, max_bytes=128)
        for number in range(5):
            self.now += 1
            small.get("tmdb", f"movie/{number}", {}, CachePolicy(30, 10), lambda: {"result": "x" * 40})
        with sqlite3.connect(self.path) as db:
            self.assertEqual(db.execute("SELECT count(*) FROM responses").fetchone()[0], 2)
        with patch.object(provider.requests, "get", side_effect=[
            make_response({"query": {"pages": []}}), make_response({"error": {"code": "bad"}}),
        ]) as get:
            for _ in range(2):
                self.assertEqual(provider.telugu_wiki("దంగల్"), {"query": {"pages": []}})
                with self.assertRaises(UpstreamError):
                    provider.telugu_wiki("మరొకటి")
            self.assertEqual(get.call_count, 2)


def make_response(payload, status=200, headers=None):
    response = requests.Response()
    response.status_code = status
    response._content = json.dumps(payload).encode()
    response.headers.update(headers or {})
    return response
