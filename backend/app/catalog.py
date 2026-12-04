import re
import unicodedata
from concurrent.futures import ThreadPoolExecutor
from difflib import SequenceMatcher

import requests

from .schemas import Title
from .tmdb import tmdb_get

REGIONS = {"US": "United States", "IN": "India", "GB": "United Kingdom", "CA": "Canada", "AU": "Australia"}
GENRES = {
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
    99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
    27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance",
    878: "Science fiction", 53: "Thriller", 10752: "War", 37: "Western",
    10759: "Action & adventure", 10762: "Kids", 10763: "News", 10764: "Reality",
    10765: "Sci-fi & fantasy", 10766: "Soap", 10767: "Talk", 10768: "War & politics",
}


def normalize(text):
    # Strip Latin accent marks while retaining vowel marks in non-Latin scripts.
    output = []
    latin = False
    for char in unicodedata.normalize("NFD", text.casefold()):
        category = unicodedata.category(char)[0]
        if category != "M":
            latin = unicodedata.name(char, "").startswith("LATIN ")
        if category in "LN":
            output.append(char)
        elif category == "M":
            if not latin:
                output.append(char)
        elif char not in "'’":
            output.append(" ")
    return " ".join("".join(output).split())


def convert(raw, kind=None):
    kind = raw.get("media_type", kind)
    name = raw.get("title") or raw.get("name")
    if kind not in ("movie", "tv") or not name or raw.get("adult"):
        return None
    return Title(
        id=raw["id"], type=kind, name=name,
        original=raw.get("original_title") or raw.get("original_name") or "",
        year=(raw.get("release_date") or raw.get("first_air_date") or "")[:4],
        poster=raw.get("poster_path"), backdrop=raw.get("backdrop_path"),
        overview=raw.get("overview") or "", genres=raw.get("genre_ids") or [],
        language=raw.get("original_language") or "",
    )


def telugu_alias(query):
    """Resolve an exact Telugu article or redirect to an English film/series title."""
    if not re.search(r"[\u0c05-\u0c39]", query):
        return None
    try:
        response = requests.get(
            "https://te.wikipedia.org/w/api.php",
            params={"action": "query", "titles": query, "redirects": 1, "prop": "langlinks",
                    "lllang": "en", "format": "json", "formatversion": 2},
            headers={"User-Agent": "WhatchNext/0.1 (github.com/suhaasbadada/whatchnext)"},
            timeout=(2, 3),
        )
        response.raise_for_status()
        for page in response.json().get("query", {}).get("pages", []):
            for link in page.get("langlinks", []):
                match = re.fullmatch(r"(.+) \((?:(\d{4}) )?(film|TV series)\)", link["title"])
                if match:
                    return match[1], int(match[2]) if match[2] else None, "movie" if match[3] == "film" else "tv"
    except (requests.RequestException, ValueError):
        pass  # Allow ordinary TMDB partial and typo fallback when the alias source is offline.
    return None


def search(query, kind, year):
    query = query.strip()
    match = re.fullmatch(r"(.+?)\s+\(?((?:18|19|20)\d{2})\)?", query)
    endpoint = f"search/{kind or 'multi'}"
    params = {"include_adult": "false"}

    if match:
        # A year-looking suffix can be part of the actual title (e.g. Blade Runner 2049).
        raw = tmdb_get(endpoint, query=query, page=1, **params).get("results", [])
        full = normalize(query)
        exact_title = any(
            full in (normalize(title.name), normalize(title.original))
            and (not year or str(year) == title.year)
            for result in raw if (title := convert(result, kind))
        )
        if not exact_title:
            query, year = match[1], year or int(match[2])
    needle = normalize(query)
    if not needle:
        return []
    if year and kind:
        params["primary_release_year" if kind == "movie" else "first_air_date_year"] = year

    def lookup(term, page=1, endpoint=endpoint, params=params):
        return tmdb_get(endpoint, query=term, page=page, **params).get("results", [])

    candidates = {}

    def collect(rows, source, media_type=kind):
        for index, raw in enumerate(rows):
            title = convert(raw, media_type)
            if not title or (year and title.year != str(year)):
                continue
            names = [normalize(title.name), normalize(title.original)]
            exact = needle in names
            starts = any(name.startswith(needle) for name in names)
            similar = max(SequenceMatcher(None, needle, name).ratio() for name in names)
            if source == "fuzzy" and (similar < 0.76 or not title.poster):
                continue
            # TMDB also matches aliases and translations absent from the response.
            tier = 4 if exact else 3 if source == "direct" else 2 if starts else 1
            rank = (tier, starts if tier != 3 else False, similar if tier == 1 else 0,
                    -index if tier == 3 else raw.get("popularity", 0))
            if title.key not in candidates or rank > candidates[title.key][0]:
                candidates[title.key] = (rank, title)

    collect(lookup(query), "direct")
    if needle != query.casefold():
        collect(lookup(needle), "direct")
    if year and not kind:
        with ThreadPoolExecutor(max_workers=2) as pool:
            searches = [
                (media, pool.submit(lookup, query, endpoint=f"search/{media}", params={
                    **params, year_param: year,
                }))
                for media, year_param in (("movie", "primary_release_year"), ("tv", "first_air_date_year"))
            ]
            for media, result in searches:
                collect(result.result(), "direct", media)
    if not candidates and (alias := telugu_alias(query)):
        name, alias_year, media = alias
        if (not kind or kind == media) and (not year or not alias_year or year == alias_year):
            release_year = year or alias_year
            alias_params = {"include_adult": "false"}
            if release_year:
                alias_params["primary_release_year" if media == "movie" else "first_air_date_year"] = release_year
            rows = lookup(name, endpoint=f"search/{media}", params=alias_params)
            matches = [
                title for raw in rows if (title := convert(raw, media))
                and normalize(name) in (normalize(title.name), normalize(title.original))
                and (not release_year or title.year == str(release_year))
            ]
            if matches:
                return matches[:12]
    if not candidates and len(needle) >= 5:
        words = needle.split()
        terms = (needle[:-1], needle[:max(3, len(needle) // 2)], " ".join(words[:-1]), words[-1])
        terms = list(dict.fromkeys(term for term in terms if len(term) >= 3 and term != needle))
        with ThreadPoolExecutor(max_workers=4) as pool:
            for rows in pool.map(lookup, terms):
                collect(rows, "fuzzy")
    return [title for _, title in sorted(candidates.values(), key=lambda item: item[0], reverse=True)[:12]]


def providers(region):
    options = {}
    for kind in ("movie", "tv"):
        for provider in tmdb_get(f"watch/providers/{kind}", watch_region=region)["results"]:
            options.setdefault(provider["provider_id"], {
                "id": provider["provider_id"], "name": provider["provider_name"],
                "priority": provider["display_priority"],
            })
    return sorted(options.values(), key=lambda provider: (provider["priority"], provider["name"]))


def availability(kind, title_id, region):
    country = tmdb_get(f"{kind}/{title_id}/watch/providers")["results"].get(region, {})
    return {
        "link": country.get("link"),
        "groups": [
            {"label": label, "names": [entry["provider_name"] for entry in country.get(key, [])]}
            for key, label in (("flatrate", "Subscription"), ("free", "Free"), ("ads", "With ads"),
                               ("rent", "Rent"), ("buy", "Buy"))
            if country.get(key)
        ],
    }
