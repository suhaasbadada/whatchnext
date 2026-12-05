import unittest
from collections import Counter
from unittest.mock import patch

from fastapi import HTTPException

from app import recommendations
from app.schemas import Title
from app.taste import Candidate, history_seeds, quality, rank, source_seeds


def row(number, name, genres, *, kind="movie", rating=7.5, votes=300, year="2020", language="en"):
    return {
        "id": number, "media_type": kind, "title" if kind == "movie" else "name": name,
        "release_date" if kind == "movie" else "first_air_date": f"{year}-01-01",
        "genre_ids": genres, "vote_average": rating, "vote_count": votes,
        "original_language": language,
    }


def entry(number, name, genres, *, status="watched", loved=False, tonight=False, kind="movie"):
    return {
        "title": {"id": number, "name": name, "type": kind, "genres": genres, "language": "en"},
        "status": status, "loved": loved, "tonight": tonight,
    }


def envelope(rows, pages=1):
    return {"total_pages": pages, "results": rows}


class RecommendationTest(unittest.TestCase):
    def test_watched_history_changes_order_and_includes_distinct_tastes_and_wildcard(self):
        baseline = [
            row(1, "Drama Only", [18], votes=900, rating=8.3),
            row(2, "Quiet Laughs", [35], kind="tv"),
            row(3, "Orbit: First Flight", [878, 12]),
            row(4, "Orbit: Return", [878, 12]),
            row(5, "Dark Lab", [27, 878]),
            row(6, "Midnight House", [27, 9648]),
            row(8, "Watched Already", [878]),
            row(9, "Passed Already", [27]),
            row(10, "Upcoming", [878], year="2099"),
        ]
        history = [entry(8, "Watched Already", [878, 12])] + [
            entry(20 + i, f"Older science fiction {i}", [878, 12, 18]) for i in range(15)
        ] + [entry(50 + i, f"Older horror {i}", [27, 9648, 18]) for i in range(9)]

        def upstream(endpoint, **kwargs):
            if endpoint == "trending/all/week":
                return envelope(baseline)
            if kwargs.get("with_genres") == 27:
                return envelope([row(11, "Night Train", [27, 9648])])
            if kwargs.get("with_genres") == 878:
                return envelope([row(12, "Deep Space", [878, 12])])
            return envelope([])

        with patch.object(recommendations, "tmdb_get", side_effect=upstream):
            cold = recommendations.showing({"entries": [], "excluded": ["movie:8", "movie:9"]}, "US", None, 1)
            personalized = recommendations.showing({"entries": history, "excluded": ["movie:9"]}, "US", None, 1)
        self.assertEqual(cold["items"][0]["title"].name, "Drama Only")
        names = [pick["title"].name for pick in personalized["items"]]
        self.assertNotEqual(names[0], "Drama Only")
        self.assertTrue(set(names) & {"Midnight House", "Night Train"})
        self.assertTrue(set(names) & {"Orbit: First Flight", "Deep Space"})
        self.assertTrue(any(pick["title"].type == "tv" for pick in personalized["items"]))
        self.assertEqual(sum(name.startswith("Orbit:") for name in names), 1)
        self.assertFalse(set(names) & {"Watched Already", "Passed Already", "Upcoming"})
        reasons = [pick["reason"] for pick in personalized["items"]]
        self.assertTrue(any(reason.startswith("Based on your watch history:") for reason in reasons))
        self.assertTrue(any(reason.startswith("Wildcard") for reason in reasons))
        self.assertFalse(any("Drama in common" in reason or "loved" in reason for reason in reasons))

    def test_quality_and_sparse_or_broad_signals(self):
        tiny = Title(id=1, type="movie", name="Tiny", vote_average=10, vote_count=2, genres=[18])
        established = Title(id=2, type="movie", name="Established", vote_average=8, vote_count=1000, genres=[18])
        self.assertGreater(quality(established), quality(tiny))
        for history in ([], [entry(3, "Unknown genres", [12345])], [entry(4, "Only Drama", [18])]):
            seeds = history_seeds(history)
            self.assertEqual(source_seeds(seeds), [])
            ranked = rank([Candidate(tiny, "Trending"), Candidate(established, "Trending")], seeds, 6)
            self.assertEqual([pick["reason"] for pick in ranked], ["Trending", "Trending"])
            self.assertEqual(ranked[0]["title"], established)

    def test_stronger_signals_and_movie_tv_combined_genres(self):
        seeds = history_seeds([
            entry(1, "Watched", [878]), entry(2, "Watching", [878], status="watching"),
            entry(3, "Saved", [878], status="watchlist"),
            entry(4, "Tonight", [878], status="watchlist", tonight=True),
            entry(5, "Loved", [878], loved=True),
        ])
        self.assertEqual([seed.title.name for seed in seeds], ["Loved", "Tonight", "Saved", "Watching", "Watched"])
        show = Title(id=6, type="tv", name="Space TV", genres=[10765], language="en")
        result = rank([Candidate(show, "Trending")], seeds, 6)
        self.assertIn("Based on a title you loved", result[0]["reason"])

    def test_service_filter_targets_real_history_genres_and_caps_upstream_calls(self):
        calls = Counter()

        def upstream(endpoint, **params):
            calls[endpoint, params.get("page"), params.get("with_genres")] += 1
            self.assertEqual(params["watch_region"], "IN")
            self.assertEqual(params["with_watch_providers"], 8)
            self.assertEqual(params["with_watch_monetization_types"], "flatrate|free|ads")
            if params.get("with_genres") == 878:
                return envelope([row(20, "Filtered Sci-Fi", [878])], pages=500)
            if params.get("with_genres") == 35:
                raise HTTPException(503, "Optional provider feed failed")
            return envelope([], pages=3)

        history = [entry(1, "Science", [878]), entry(2, "Comedy show", [35], kind="tv")]
        with patch.object(recommendations, "tmdb_get", side_effect=upstream):
            first = recommendations.showing({"entries": history, "excluded": []}, "IN", 8, 1, "global")
            next_batch = recommendations.showing({"entries": history, "excluded": []}, "IN", 8, 2, "global")
        self.assertEqual(sum(calls.values()), 6)
        self.assertTrue(all(count == 1 for count in calls.values()))
        self.assertEqual(first["items"][0]["title"].name, "Filtered Sci-Fi")
        self.assertIn("watch history", first["items"][0]["reason"])
        self.assertEqual(first["next_page"], 2)
        self.assertEqual(next_batch["next_page"], 3)

    def test_optional_sources_fail_gracefully_without_hiding_a_total_outage(self):
        history = {"entries": [entry(1, "Science", [878])], "excluded": []}

        def only_base(endpoint, **_params):
            if endpoint == "trending/all/week":
                return envelope([row(3, "Base Title", [35])])
            raise HTTPException(503)

        with patch.object(recommendations, "tmdb_get", side_effect=only_base) as upstream:
            result = recommendations.showing(history, "US", None, 1)
            self.assertEqual(upstream.call_count, 3)
            self.assertEqual(result["items"][0]["reason"], "Trending this week")
        with patch.object(recommendations, "tmdb_get", side_effect=HTTPException(503)):
            with self.assertRaises(HTTPException):
                recommendations.showing(history, "US", None, 1)

    def test_high_confidence_aliases_are_excluded_without_hiding_remakes_or_unrelated_titles(self):
        saved = entry(4, "Léon: The Professional", [80], status="watching")
        saved["title"].update(year="1994", original="Léon", poster="/leon.jpg")
        saved_show = entry(5, "The Office", [35], status="watchlist", tonight=True, kind="tv")
        watched_show = entry(6, "Watched", [35], kind="tv")
        history = {"entries": [saved, saved_show, watched_show], "excluded": ["movie:7"]}
        same_year = row(42, "Léon", [80], year="1994")
        results = [
            {**same_year, "id": 41, "title": "Leon — The Professional", "poster_path": "/leon.jpg"},
            {**same_year, "poster_path": "/unrelated.jpg"},
            {**row(43, "Léon", [80], year="2020"), "poster_path": "/leon.jpg"},
            {**row(44, "Léon", [80], kind="tv", year="1994"), "poster_path": "/leon.jpg"},
            row(5, "The Office", [35], kind="tv"), row(6, "Watched", [35], kind="tv"),
            row(7, "Passed", [18]), row(5, "Different Movie", [18]),
        ]
        with patch.object(recommendations, "tmdb_get", return_value=envelope(results)):
            picks = recommendations.showing(history, "US", None, 1)["items"]
        self.assertEqual({pick["title"].key for pick in picks}, {"movie:42", "movie:43", "tv:44", "movie:5"})

    def test_india_auto_has_a_real_movie_and_tv_lane_even_without_a_service(self):
        calls = []

        def upstream(path, **params):
            calls.append((path, params))
            if path == "trending/all/week":
                return envelope([row(90, "World Series", [18], kind="tv"), row(91, "World Film", [28])], pages=3)
            self.assertEqual(params["with_origin_country"], "IN")
            self.assertNotIn("watch_region", params)
            kind = path.split("/")[-1]
            language = params.get("with_original_language")
            if language:
                num = ["te", "ta", "ml", "kn", "en", "hi"].index(language) + 10
                return envelope([row(num, "Title " + language, [9648], kind=kind, language=language)], pages=3)
            return envelope([
                row(1 if kind == "movie" else 2, "Hindi " + kind, [35], kind=kind, language="hi"),
                {**row(94, "Foreign", [35], kind=kind), "origin_country": ["GB"]},
                row(95, "Unreleased", [35], kind=kind, year="2099"),
            ], pages=3)

        empty = {"entries": [], "excluded": []}
        with patch.object(recommendations, "tmdb_get", side_effect=upstream):
            auto = recommendations.showing(empty, "IN", None, 1)["items"]
            indian = recommendations.showing(empty, "IN", None, 2, "indian")["items"]
            global_deck = recommendations.showing(empty, "IN", None, 1, "global")["items"]
        lane = [pick for pick in auto if pick["origin"] == "IN"]
        self.assertEqual(len(lane), 4)
        self.assertEqual({pick["title"].type for pick in lane}, {"movie", "tv"})
        self.assertTrue({"Telugu", "Tamil", "Malayalam"} <= {pick["original_language"] for pick in lane})
        self.assertTrue({"Kannada", "English", "Hindi"} <= {pick["original_language"] for pick in indian})
        self.assertTrue(all(pick["origin"] == "IN" for pick in indian))
        self.assertTrue(all(pick["origin"] is None for pick in global_deck))
        self.assertNotIn("Foreign", {pick["title"].name for pick in lane + indian})
        self.assertEqual(len(calls), 12)

    def test_india_service_personalizes_by_actual_history_and_keeps_eligibility(self):
        calls = []
        dramas = [row(31, "Global Drama", [18], kind="tv")]
        baseline = [row(29, "Hindi Drama", [18], language="hi"), row(30, "Tamil Drama", [18], kind="tv", language="ta")]

        def upstream(path, **params):
            calls.append(params)
            self.assertEqual((params["watch_region"], params["with_watch_providers"]), ("IN", 8))
            self.assertEqual(params["with_watch_monetization_types"], "flatrate|free|ads")
            kind = path.split("/")[-1]
            self.assertIn("primary_release_date.lte" if kind == "movie" else "first_air_date.lte", params)
            if params.get("with_origin_country") != "IN":
                return envelope([item for item in dramas if item["media_type"] == kind])
            if params.get("with_keywords") == 91:
                return envelope([row(22, "Telugu political history", [18], language="te")])
            if params.get("with_keywords") == 92:
                return envelope([row(23, "Malayalam sea story", [18], language="ml")])
            language = params.get("with_original_language")
            if language == "te":
                return envelope([row(24, "Telugu Related", [18], language="te")])
            if language == "ml":
                return envelope([row(25, "Malayalam Related", [18], language="ml")])
            if language:
                return envelope([])
            return envelope([item for item in baseline if item["media_type"] == kind])

        def history(language):
            seed = entry(12 if language == "te" else 13, "Seed title", [18])
            seed["title"]["language"] = language
            return {"entries": [seed], "excluded": []}

        def evidence(title):
            return ({91: "political history"}, {"movie:24"}) if title.language == "te" else (
                {92: "coastal village"}, {"movie:25"}
            )

        with patch.object(recommendations, "tmdb_get", side_effect=upstream), \
             patch.object(recommendations, "seed_evidence", side_effect=evidence) as lookup:
            te = recommendations.showing(history("te"), "IN", 8, 1)["items"]
            ml = recommendations.showing(history("ml"), "IN", 8, 1)["items"]
            self.assertEqual(lookup.call_count, 2)
        self.assertEqual(len(calls), 16)
        self.assertEqual(te[0]["title"].name, "Telugu political history")
        self.assertEqual(ml[0]["title"].name, "Malayalam sea story")
        self.assertIn("shares the TMDB topic “political history”", te[0]["reason"])
        self.assertTrue(any("related to Seed title on TMDB" in pick["reason"] for pick in te))

    def test_primary_feed_failure_does_not_advance_or_report_exhaustion(self):
        failed = HTTPException(503, "Temporarily unavailable", headers={"Retry-After": "45"})
        false_exhaustion = {"entries": [], "excluded": ["movie:8"]}
        calls = []

        def incomplete(endpoint, **params):
            calls.append(params)
            self.assertEqual((params["watch_region"], params["with_watch_providers"]), ("IN", 8))
            self.assertEqual(params["with_origin_country"], "IN")
            if endpoint == "discover/tv" and "with_original_language" not in params:
                raise failed
            return envelope([row(8, "A listed film", [35])] if endpoint == "discover/movie" else [])

        with patch.object(recommendations, "tmdb_get", side_effect=incomplete):
            with self.assertRaises(HTTPException) as error:
                recommendations.showing(false_exhaustion, "IN", 8, 3, "indian")
            self.assertEqual(error.exception.headers, {"Retry-After": "45"})
            partial = recommendations.showing({"entries": [], "excluded": []}, "IN", 8, 3, "indian")
        self.assertEqual([pick["title"].name for pick in partial["items"]], ["A listed film"])
        self.assertEqual(partial["next_page"], 3)
        self.assertEqual(len(calls), 10)
