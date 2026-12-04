from concurrent.futures import ThreadPoolExecutor
from datetime import date

from fastapi import HTTPException

from .catalog import convert
from .schemas import GENRES, Title
from .provider import tmdb_get


def showing(library, region, provider, page):
    seeds = [
        (Title.model_validate(entry["title"]), 3 if entry["loved"] else 1)
        for entry in library["entries"] if entry["loved"] or entry["status"] == "watchlist" or entry["tonight"]
    ]
    seeds.sort(key=lambda seed: seed[1], reverse=True)
    excluded = set(library["excluded"])
    candidates = {}
    last_page = page
    today = date.today().isoformat()

    def add(result, kind=None, seed=None):
        nonlocal last_page
        if not seed:
            last_page = max(last_page, min(result.get("total_pages", page), 500))
        for index, raw in enumerate(result.get("results", [])):
            release = raw.get("release_date") or raw.get("first_air_date")
            if release and release > today:
                continue
            title = convert(raw, kind)
            if not title or title.key in excluded:
                continue
            baseline = 2 - index / 20 + (0.5 if title.poster else 0)
            score, reason = affinity(title, seeds, baseline)
            if seed and score < baseline + 2.7:
                score, reason = baseline + 2.7, f"Related to {seed.name} on TMDB"
            if title.key not in candidates or score > candidates[title.key][0]:
                candidates[title.key] = score, title, reason

    with ThreadPoolExecutor(max_workers=4) as pool:
        if provider:
            filtered = [
                (kind, pool.submit(
                    tmdb_get, f"discover/{kind}", page=page, watch_region=region,
                    with_watch_providers=provider, with_watch_monetization_types="flatrate|free|ads",
                    include_adult="false", sort_by="popularity.desc",
                ))
                for kind in ("movie", "tv")
            ]
            for kind, future in filtered:
                add(future.result(), kind)
        else:
            trending = pool.submit(tmdb_get, "trending/all/week", page=page)
            related = [
                (seed, pool.submit(tmdb_get, f"{seed.type}/{seed.id}/recommendations"))
                for seed, _ in seeds[:2] if page == 1
            ]
            add(trending.result())
            for seed, future in related:
                try:
                    add(future.result(), seed.type, seed)
                except HTTPException:
                    # Trending can still load if just the optional related endpoint failed.
                    continue

    ranked = sorted(candidates.values(), key=lambda candidate: candidate[0], reverse=True)
    # After a batch, revisit this page: some eligible titles may remain outside the first six.
    return {
        "items": [
            {"title": title, "reason": reason or ("Popular on this service" if provider else "Trending this week")}
            for _, title, reason in ranked[:6]
        ],
        "next_page": page if len(ranked) > 6 else page + 1 if page < last_page else None,
    }


def affinity(title, seeds, baseline):
    best, reason = baseline, None
    for seed, weight in seeds:
        shared = [GENRES[genre] for genre in title.genres if genre in seed.genres and genre in GENRES]
        same_language = bool(title.language and title.language == seed.language)
        if shared:
            score = baseline + weight * (1 + min(len(shared), 3) * 0.3 + 0.15 * same_language)
            if score > best:
                best, reason = score, f"{shared[0]} in common with {seed.name}"
    return best, reason
