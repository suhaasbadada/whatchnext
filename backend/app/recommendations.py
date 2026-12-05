"""Assemble provider-backed candidates, then rank and diversify the deck locally."""

from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass, field
from datetime import date

from fastapi import HTTPException

from .catalog import convert
from .provider import tmdb_get
from .regional_discovery import language_lanes, local_seeds, seed_evidence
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
    indian: bool = False
    keyword: tuple[str, str] | None = None


def watch_filters(region, provider):
    return {
        "watch_region": region,
        "with_watch_providers": provider,
        "with_watch_monetization_types": "flatrate|free|ads",
    } if provider else {}


def sources(seeds, region, provider, page, today):
    filters = watch_filters(region, provider)
    discover = {**filters, "include_adult": "false", "sort_by": "popularity.desc"}
    listing = "Listed for this service" if provider else "Catalog discovery"
    def eligibility(kind):
        if not provider:
            return {}
        return {"primary_release_date.lte" if kind == "movie" else "first_air_date.lte": today}

    feeds = [
        Source(f"discover/{kind}", kind, {**discover, **eligibility(kind), "page": page}, label=listing)
        for kind in ("movie", "tv")
    ] if provider else [Source("trending/all/week", params={"page": page})]
    # Targeted sources only expand the first page; generic sources drive pagination.
    if page != 1:
        return feeds
    for seed, genre in source_seeds(seeds):
        kind = seed.title.type
        feeds.append(Source(
            f"discover/{kind}", kind, {**discover, **eligibility(kind), "page": 1, "with_genres": genre},
            optional=True, label=listing,
        ))
        if not provider:
            feeds.append(Source(
                f"{kind}/{seed.title.id}/recommendations", kind, optional=True,
                related=seed.title, label="Catalog discovery",
            ))
    return feeds


def indian_source(kind, region, provider, page, today, *, optional=False, keyword=None, **target):
    date_option = "primary_release_date.lte" if kind == "movie" else "first_air_date.lte"
    return Source(
        f"discover/{kind}", kind, {
            **watch_filters(region, provider), "with_origin_country": "IN", "page": page,
            "include_adult": "false", "sort_by": "popularity.desc", date_option: today, **target,
        }, optional=optional, label="Indian catalog · Listed for this service" if provider else "Indian catalog",
        indian=True, keyword=keyword,
    )


def showing(library, region, provider, page, mix="auto"):
    seeds = history_seeds(library["entries"])
    excluded = deck_exclusion(library)
    candidates: dict[str, Candidate] = {}
    last_page = page
    today = date.today().isoformat()
    failure = None
    indian = mix == "indian" or (mix == "auto" and region == "IN")
    feeds = sources([] if indian else seeds, region, provider, page, today) if mix != "indian" else []
    if indian:
        feeds.extend(indian_source(kind, region, provider, page, today) for kind in ("movie", "tv"))
        # Later pages still have a rotating language lane; only primary feeds advance pagination.
        feeds.extend(
            indian_source(kind, region, provider, (page + 3) // 4, today, optional=True, with_original_language=language)
            for kind, language in language_lanes(page)
        )
    related_by_seed = {}

    with ThreadPoolExecutor(max_workers=6) as pool:
        requests = [(feed, pool.submit(tmdb_get, feed.endpoint, **feed.params)) for feed in feeds]
        if indian and page == 1:
            lookups = [(seed, genre, pool.submit(seed_evidence, seed.title)) for seed, genre in local_seeds(seeds)]
            for seed, genre, lookup in lookups:
                keywords, related = lookup.result()
                related_by_seed[seed.title.key] = related
                terms = {"with_original_language": seed.title.language}
                keyword = None
                if keywords:
                    keyword_id, topic = next(iter(keywords.items()))
                    terms["with_keywords"] = keyword_id
                    keyword = (seed.title.key, topic)
                elif genre is not None:
                    terms["with_genres"] = genre
                feed = indian_source(seed.title.type, region, provider, 1, today,
                                     optional=True, keyword=keyword, **terms)
                if not any(existing.endpoint == feed.endpoint and existing.params == feed.params
                           for existing, _ in requests):
                    requests.append((feed, pool.submit(tmdb_get, feed.endpoint, **feed.params)))
        for feed, response in requests:
            try:
                result = response.result()
            except HTTPException as error:
                if not feed.optional:
                    failure = error
                continue
            if not feed.optional:
                last_page = max(last_page, min(result.get("total_pages", page), 500))
            for index, raw in enumerate(result.get("results", [])):
                release = raw.get("release_date") or raw.get("first_air_date")
                if release and release > today:
                    continue
                title = convert(raw, feed.kind)
                if not title or excluded(title) or (feed.indian and raw.get("origin_country")
                                                      and "IN" not in raw["origin_country"]):
                    continue
                if (language := feed.params.get("with_original_language")) and title.language != language:
                    continue
                candidate = candidates.setdefault(title.key, Candidate(title, feed.label))
                candidate.prominence = max(candidate.prominence, 1 / (1 + index / 8))
                candidate.baseline |= not feed.optional
                if feed.indian:
                    candidate.indian = True
                    candidate.label = feed.label
                if feed.keyword:
                    key, topic = feed.keyword
                    candidate.topics[key] = topic
                if feed.related:
                    candidate.related.add(feed.related.key)
    # An incomplete primary page cannot establish exhaustion. Use any sound picks,
    # but keep the page so failed lanes can be retried before advancing.
    if not candidates and failure:
        raise failure

    distinct = []
    identities = set()
    for candidate in candidates.values():
        keys = candidate.title.equivalence_keys
        if identities.isdisjoint(keys):
            candidate.related.update(seed for seed, related in related_by_seed.items() if candidate.title.key in related)
            distinct.append(candidate)
            identities.update(keys)
    picks = rank(distinct, seeds, DECK_SIZE, indian=indian, mixed=indian and mix == "auto")
    return {
        "items": picks,
        "next_page": page if failure or len(distinct) > DECK_SIZE else page + 1 if page < last_page else None,
    }
