"""Assemble provider-backed candidates, then rank and diversify the deck locally."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date

from fastapi import HTTPException

from .catalog import convert
from .provider import tmdb_get
from .schemas import MediaType, Title
from .taste import Candidate, history_seeds, rank, source_seeds

DECK_SIZE = 6


def deck_exclusion(library):
    ids = set(library["excluded"])
    equivalents = set(library.get("excluded_equivalents", ()))
    # Each visible library status, including Tonight, is ineligible regardless of taste weight.
    for entry in library["entries"]:
        title = entry["title"]
        ids.add(f"{title['type']}:{title['id']}")
        if "excluded_equivalents" not in library:
            equivalents.update(Title.model_validate(title).equivalence_keys)
    return lambda title: title.key in ids or not equivalents.isdisjoint(title.equivalence_keys)


@dataclass(frozen=True)
class Source:
    endpoint: str
    kind: MediaType | None = None
    params: dict = field(default_factory=dict)
    optional: bool = False
    related: Title | None = None
    label: str = "Trending this week"


def sources(seeds, region, provider, page):
    filters = {
        "watch_region": region,
        "with_watch_providers": provider,
        "with_watch_monetization_types": "flatrate|free|ads",
    } if provider else {}
    discover = {**filters, "include_adult": "false", "sort_by": "popularity.desc"}
    listing = "Listed for this service" if provider else "Catalog discovery"
    feeds = [
        Source(f"discover/{kind}", kind, {**discover, "page": page}, label=listing)
        for kind in ("movie", "tv")
    ] if provider else [Source("trending/all/week", params={"page": page})]
    # Targeted sources only expand the first page; generic sources drive pagination.
    if page != 1:
        return feeds
    for seed, genre in source_seeds(seeds):
        kind = seed.title.type
        feeds.append(Source(
            f"discover/{kind}", kind, {**discover, "page": 1, "with_genres": genre},
            optional=True, label=listing,
        ))
        if not provider:
            feeds.append(Source(
                f"{kind}/{seed.title.id}/recommendations", kind, optional=True,
                related=seed.title, label="Catalog discovery",
            ))
    return feeds


def showing(library, region, provider, page):
    seeds = history_seeds(library["entries"])
    excluded = deck_exclusion(library)
    feeds = sources(seeds, region, provider, page)
    candidates: dict[str, Candidate] = {}
    last_page = page
    today = date.today().isoformat()
    failure = None
    baseline_available = False

    with ThreadPoolExecutor(max_workers=5) as pool:
        requests = [(feed, pool.submit(tmdb_get, feed.endpoint, **feed.params)) for feed in feeds]
        for feed, response in requests:
            try:
                result = response.result()
            except HTTPException as error:
                if not feed.optional:
                    failure = error
                continue
            if not feed.optional:
                baseline_available = True
                last_page = max(last_page, min(result.get("total_pages", page), 500))
            for index, raw in enumerate(result.get("results", [])):
                release = raw.get("release_date") or raw.get("first_air_date")
                if release and release > today:
                    continue
                title = convert(raw, feed.kind)
                if not title or excluded(title):
                    continue
                candidate = candidates.setdefault(title.key, Candidate(title, feed.label))
                candidate.prominence = max(candidate.prominence, 1 / (1 + index / 8))
                candidate.baseline |= not feed.optional
                if feed.related:
                    candidate.related.add(feed.related.key)
    if not baseline_available and not candidates and failure:
        raise failure

    distinct = []
    identities = set()
    for candidate in candidates.values():
        keys = candidate.title.equivalence_keys
        if identities.isdisjoint(keys):
            distinct.append(candidate)
            identities.update(keys)
    picks = rank(distinct, seeds, DECK_SIZE)
    return {
        "items": picks,
        "next_page": page if len(distinct) > DECK_SIZE else page + 1 if page < last_page else None,
    }
