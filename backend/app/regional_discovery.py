"""India catalog lanes and bounded, evidence-backed history lookups."""

from collections import Counter

from fastapi import HTTPException

from .provider import tmdb_get
from .taste import LANGUAGE_NAMES, source_seeds

INDIAN_LANGUAGES = (
    ("movie", "te"), ("tv", "ta"), ("movie", "ml"),
    ("movie", "kn"), ("tv", "en"), ("tv", "hi"),
)
# Exclude broad geography/marketing and anything that is not a usable topic label.
GENERIC_KEYWORDS = {"india", "indian", "bollywood", "based on true story", "based on novel or book",
                    "friendship", "family", "love", "hero", "revenge", "village", "relationship",
                    "murder", "police", "death", "rescue", "twist", "dance"}


def language_lanes(page):
    """Alternate languages and media types across two pages, alongside unfiltered India lanes."""
    start = 3 * ((page - 1) % 2)
    flip = (page - 1) // 2 % 2
    return [
        (("tv" if kind == "movie" else "movie") if flip else kind, language)
        for kind, language in INDIAN_LANGUAGES[start:start + 3]
    ]


def local_seeds(seeds):
    """Prefer languages actually represented in history, not a default Hindi preference."""
    eligible = [seed for seed in seeds if seed.title.language in LANGUAGE_NAMES]
    languages = Counter()
    for seed in eligible:
        languages[seed.title.language] += seed.weight
    ordered = sorted(eligible, key=lambda seed: -(seed.weight + min(2, .25 * languages[seed.title.language])))
    if not ordered:
        return []
    picks = []
    keys = set()
    # Start with the strongest language/genre pairing, then seek a distinct language or genre.
    genres = {seed.title.key: genre for seed, genre in source_seeds(ordered)}
    for seed in [*ordered[:1], *(seed for seed in ordered if seed.title.language != ordered[0].title.language), *ordered]:
        if seed.title.key in keys:
            continue
        picks.append((seed, genres.get(seed.title.key)))
        keys.add(seed.title.key)
        if len(picks) == 2:
            break
    return picks


def seed_evidence(title):
    try:
        detail = tmdb_get(f"{title.type}/{title.id}", append_to_response="keywords,recommendations")
    except HTTPException:
        return {}, set()
    keyword_data = detail.get("keywords") or {}
    words = keyword_data.get("keywords" if title.type == "movie" else "results", [])
    keywords = {
        word["id"]: word["name"] for word in words
        if isinstance(word.get("id"), int) and isinstance(word.get("name"), str)
        and 4 <= len(word["name"]) <= 60 and word["name"].casefold() not in GENERIC_KEYWORDS
    }
    related = {
        f"{title.type}:{item['id']}" for item in (detail.get("recommendations") or {}).get("results", [])
        if isinstance(item.get("id"), int)
    }
    # Prefer a precise phrase over a lone genre-like tag. Keep provider order on ties.
    return dict(sorted(keywords.items(), key=lambda item: -min(3, len(item[1].split())))), related
