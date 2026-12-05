"""Explainable taste estimates and deterministic slate ranking."""

import re
from collections import Counter
from dataclasses import dataclass, field

from .schemas import GENRES, Title
from .title_identity import normalize

# Broad genres provide context but do not drive sourcing or explanations by themselves.
BROAD_GENRES = {18, 10751}
RELATED_GENRES = {
    28: 10759, 12: 10759, 878: 10765, 14: 10765,
    36: 10768, 10752: 10768,
}
SIGNALS = {"watched": 1.0, "watching": 1.8, "watchlist": 2.2}
LANGUAGE_NAMES = {
    "hi": "Hindi", "te": "Telugu", "ta": "Tamil", "ml": "Malayalam", "kn": "Kannada",
    "en": "English", "bn": "Bengali", "mr": "Marathi", "gu": "Gujarati", "pa": "Punjabi",
    "as": "Assamese", "or": "Odia", "ur": "Urdu",
}


def specific_genres(title):
    return {genre for genre in title.genres if genre in GENRES and genre not in BROAD_GENRES}


def taste_genres(title):
    # TV's combined labels overlap a few movie categories; only use real IDs for provider queries.
    genres = specific_genres(title)
    return genres | {RELATED_GENRES[genre] for genre in genres if genre in RELATED_GENRES}


@dataclass(frozen=True)
class Seed:
    title: Title
    weight: float
    context: str


def history_seeds(entries):
    seeds = []
    for entry in entries:
        status = entry["status"]
        weight = SIGNALS.get(status, 0)
        context = {"watchlist": "your watchlist", "watching": "what you're watching"}.get(status, "your watch history")
        if entry["loved"]:
            weight, context = 3.5, "a title you loved"
        elif entry["tonight"]:
            weight, context = 2.5, "your Tonight picks"
        if weight:
            seeds.append(Seed(Title.model_validate(entry["title"]), weight, context))
    # Stable sort preserves the library's latest-first order for equally strong signals.
    return sorted(seeds, key=lambda seed: -seed.weight)[:120]


def source_seeds(seeds):
    """Pick up to two different genre clusters, using support from the entire history window."""
    support = Counter()
    for seed in seeds:
        for genre in specific_genres(seed.title):
            support[genre] += seed.weight

    chosen = []
    covered = set()
    for seed in seeds:
        for genre in sorted(specific_genres(seed.title)):
            chosen.append((seed.weight + min(2.4, .35 * support[genre]), genre, seed))
    result = []
    while chosen and len(result) < 2:
        _, genre, seed = max(chosen, key=lambda item: item[0] - (
            1.4 * len(taste_genres(item[2].title) & taste_genres(result[0][0].title)) if result else 0
        ))
        result.append((seed, genre))
        # A combined TV genre should not use both sourcing slots for essentially the same cluster.
        family = RELATED_GENRES.get(genre, genre)
        covered.update({family, *(member for member, parent in RELATED_GENRES.items() if parent == family)})
        chosen = [item for item in chosen if item[1] not in covered and item[2].title.key != seed.title.key]
    return result


@dataclass
class Candidate:
    title: Title
    label: str
    prominence: float = 0
    baseline: bool = False
    related: set[str] = field(default_factory=set)
    indian: bool = False
    topics: dict[str, str] = field(default_factory=dict)


def quality(title):
    votes = title.vote_count or 0
    if not votes or title.vote_average is None:
        return 6.2
    # Shrink sparse ratings toward a neutral prior instead of favoring a handful of perfect votes.
    return (title.vote_average * votes + 6.2 * 120) / (votes + 120)


def affinity(candidate, seeds, frequencies):
    title = candidate.title
    genres = taste_genres(title)
    matches = []
    for seed in seeds:
        exact = specific_genres(seed.title) & specific_genres(title)
        shared = taste_genres(seed.title) & genres
        related = seed.title.key in candidate.related
        same_language = bool(title.language and title.language == seed.title.language)
        topic = candidate.topics.get(seed.title.key)
        language_match = candidate.indian and same_language and title.language != "en"
        if not shared and not related and not topic and not language_match:
            continue
        strength = sum(1 / (1 + .12 * frequencies[genre]) for genre in exact)
        if not exact:
            strength = .58 if shared else 0
        strength = min(1.6, strength) + (.68 if language_match else .25 if same_language else 0)
        strength += (.15 if title.type == seed.title.type else 0) + (1.45 if related else 0) + (1.65 if topic else 0)
        if seed.weight == 1 and not related and not topic and not same_language and len(exact) < 2:
            strength *= .65
        matches.append((strength * seed.weight ** .75, seed, exact, related, topic, language_match))
    if not matches:
        return 0, candidate.label
    matches.sort(key=lambda match: -match[0])
    score, seed, exact, related, topic, language_match = matches[0]
    score += .26 * sum(match[0] for match in matches[1:4])
    if score < .38:
        return score, candidate.label
    genre = min(exact, key=lambda genre: (frequencies[genre], genre)) if exact else None
    context = f"Based on {seed.context}: "
    if related:
        return score, f"{context}related to {seed.title.name} on TMDB"
    if topic:
        return score, f"{context}shares the TMDB topic “{topic}” with {seed.title.name}"
    language = LANGUAGE_NAMES.get(title.language) if language_match else None
    if language and genre:
        return score, f"{context}{language} · {GENRES[genre]} in common with {seed.title.name}"
    if language:
        return score, f"{context}originally in {language}, like {seed.title.name}"
    if genre:
        return score, f"{context}{GENRES[genre]} in common with {seed.title.name}"
    return score, f"{context}similar genre to {seed.title.name}"


def franchise_key(title):
    original = title.name
    lead = normalize(re.split(r"[:–—]", original, maxsplit=1)[0])
    lead = re.sub(r"\s+(?:part |chapter )?(?:\d{1,2}|i{1,3}|iv|v|vi{1,3}|ix|x)$", "", lead)
    return lead if len(lead) >= 4 else normalize(original)


def rank(candidates, seeds, limit, *, indian=False, mixed=False):
    frequencies = Counter(genre for seed in seeds for genre in specific_genres(seed.title))
    scored = []
    for candidate in candidates:
        taste, reason = affinity(candidate, seeds, frequencies)
        title = candidate.title
        score = (quality(title) - 6.2) * 1.35 + min(taste, 4.5) * .95 + .32 * candidate.prominence
        scored.append((score + (.16 if title.poster else 0), taste, reason, candidate))

    genres = Counter()
    media = Counter()
    india_media = Counter()
    languages = Counter()
    watched_languages = Counter()
    for seed in seeds:
        if seed.title.language in LANGUAGE_NAMES and seed.title.language != "en":
            watched_languages[seed.title.language] += seed.weight
    franchises = Counter()
    picks = []

    def utility(item):
        score, _, _, candidate = item
        title = candidate.title
        repeated = sum(min(genres[genre], 3) for genre in specific_genres(title))
        penalty = .38 * repeated + .7 * max(0, media[title.type] - 1) + 3.2 * franchises[franchise_key(title)]
        if indian and candidate.indian and title.language:
            penalty += .5 * languages[title.language]
        return score - penalty, title.vote_count or 0, -title.id, title.type

    wildcard_pool = [item for item in scored if item[1] < .38 and item[3].baseline]
    reserved = max(wildcard_pool, key=utility) if seeds and not mixed and len(scored) >= limit and wildcard_pool else None
    while scored and len(picks) < limit:
        options = [item for item in scored if not franchises[franchise_key(item[3].title)]] or scored
        if mixed:
            local_slot = len(picks) % 3 != 2
            lane = [item for item in options if item[3].indian == local_slot]
            options = lane or options
        if indian and not picks:
            language_matches = [item for item in options
                                if item[3].indian and watched_languages[item[3].title.language] >= 1.8
                                and quality(item[3].title) >= 6.35]
            options = language_matches or options
        if indian and len(india_media) == 1 and all(item[3].indian for item in options):
            other_format = [item for item in options if item[3].title.type not in india_media]
            options = other_format or options
        if len(picks) < limit - 1:
            options = [item for item in options if item is not reserved] or options
        # Give both formats a seat when available, without forcing an even split.
        if len(picks) >= 3 and len(media) == 1:
            other_format = [item for item in options if item[3].title.type not in media]
            options = other_format or options
        wildcard = False
        if seeds and len(picks) == limit - 1:
            wildcards = [item for item in (options if mixed else scored) if item[1] < .38 and item[3].baseline
                         and not franchises[franchise_key(item[3].title)]]
            if wildcards:
                options, wildcard = wildcards, True
        selected = max(options, key=utility)
        scored.remove(selected)
        _, _, reason, candidate = selected
        title = candidate.title
        picks.append({
            "title": title, "reason": f"Wildcard · {candidate.label}" if wildcard else reason,
            "origin": "IN" if candidate.indian else None,
            "original_language": LANGUAGE_NAMES.get(title.language) if candidate.indian else None,
        })
        genres.update(specific_genres(title))
        media[title.type] += 1
        if candidate.indian:
            india_media[title.type] += 1
            if title.language:
                languages[title.language] += 1
        franchises[franchise_key(title)] += 1
    return picks
