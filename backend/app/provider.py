"""Server-side provider access. No feature calls upstream outside this module."""

import re
import unicodedata
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
from threading import Lock
from time import monotonic, sleep

import requests
from fastapi import HTTPException

from .catalog_cache import CachePolicy, CatalogCache, Payload, UpstreamError
from .config import CATALOG_CACHE, TMDB_API_KEY, TMDB_BASE_URL, TMDB_READ_TOKEN

cache = CatalogCache(CATALOG_CACHE)
MINUTE = 60
HOUR = 60 * MINUTE
DAY = 24 * HOUR
_open_library_slot = Lock()
_open_library_next_request = 0.0


def tmdb_policy(endpoint: str) -> CachePolicy:
    if endpoint.startswith("search/"):
        return CachePolicy(30 * MINUTE, 6 * HOUR)
    if endpoint.startswith("trending/"):
        return CachePolicy(20 * MINUTE, 3 * HOUR)
    if endpoint.startswith("watch/providers/") or endpoint.startswith("genre/"):
        return CachePolicy(DAY, 7 * DAY)
    if endpoint.endswith("/watch/providers"):
        return CachePolicy(HOUR, 6 * HOUR)
    if endpoint.startswith("discover/"):
        return CachePolicy(30 * MINUTE, 6 * HOUR)
    if endpoint.endswith("/recommendations"):
        return CachePolicy(6 * HOUR, 2 * DAY)
    return CachePolicy(7 * DAY, 7 * DAY)


def _params(params):
    return {
        key: unicodedata.normalize("NFC", str(value).strip())
        for key, value in params.items() if value is not None
        and key.lower() not in {"api_key", "access_token", "authorization"}
    }


def _retry_after(value):
    try:
        return min(3600, max(5, int(value)))
    except (TypeError, ValueError):
        try:
            return min(3600, max(5, int((parsedate_to_datetime(value) - datetime.now(timezone.utc)).total_seconds())))
        except (TypeError, ValueError, OverflowError):
            return 60


def _get(url, params, headers):
    try:
        response = requests.get(url, params=params, headers=headers, timeout=(3, 6))
        if response.status_code == 429:
            raise UpstreamError("The catalog is rate limited. Try again shortly.", temporary=True,
                                retry_after=_retry_after(response.headers.get("Retry-After")))
        response.raise_for_status()
        body = response.json()
    except requests.HTTPError as error:
        status = error.response.status_code if error.response is not None else 0
        raise UpstreamError("The catalog could not complete the request.", temporary=status >= 500) from None
    except (requests.RequestException, ValueError):
        raise UpstreamError("The catalog is temporarily unavailable. Try again.", temporary=True) from None
    if not isinstance(body, dict) or "error" in body or body.get("success") is False:
        raise UpstreamError("The catalog returned an invalid response.", temporary=True)
    return body


def tmdb_get(endpoint: str, **params) -> Payload:
    endpoint = endpoint.strip("/")
    outbound = _params(params)
    if "query" in outbound:
        outbound["query"] = re.sub(r"\s+", " ", outbound["query"])
    key_params = {**outbound, **({"query": outbound["query"].casefold()} if "query" in outbound else {})}

    def fetch():
        if not (TMDB_READ_TOKEN or TMDB_API_KEY):
            raise UpstreamError("The TMDB credential is missing on this Mac.")
        credentials = {} if TMDB_READ_TOKEN else {"api_key": TMDB_API_KEY}
        headers = {"Authorization": f"Bearer {TMDB_READ_TOKEN}"} if TMDB_READ_TOKEN else {}
        body = _get(f"{TMDB_BASE_URL}/{endpoint}", {**outbound, **credentials}, headers)
        if endpoint.endswith("/watch/providers"):
            valid = isinstance(body.get("results"), dict)
        elif endpoint.startswith("genre/"):
            valid = isinstance(body.get("genres"), list)
        elif re.fullmatch(r"(movie|tv)/\d+", endpoint):
            valid = str(body.get("id")) == endpoint.rsplit("/", 1)[1]
        else:
            valid = isinstance(body.get("results"), list)
        if not valid:
            raise UpstreamError("The catalog returned an invalid response.", temporary=True)
        return body

    try:
        return cache.get("tmdb", endpoint, key_params, tmdb_policy(endpoint), fetch)
    except UpstreamError as error:
        headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
        raise HTTPException(503, str(error), headers=headers) from None


def telugu_wiki(query: str) -> Payload:
    params = _params({"action": "query", "titles": " ".join(query.replace("_", " ").split()),
                      "redirects": 1, "prop": "langlinks", "lllang": "en", "format": "json", "formatversion": 2})
    return cache.get("te.wikipedia", "w/api.php", params, CachePolicy(3 * DAY, 7 * DAY), lambda: _get(
        "https://te.wikipedia.org/w/api.php", params,
        {"User-Agent": "WhatchNext/0.1 (github.com/suhaasbadada/whatchnext)"},
    ))


def open_library_search(**terms) -> Payload:
    params = _params({**terms, "limit": 12, "fields": "key,title,author_name,first_publish_year,cover_i"})

    def fetch():
        global _open_library_next_request
        if not _open_library_slot.acquire(timeout=2):
            raise UpstreamError("The book catalog is busy. Try again shortly.")
        try:
            sleep(max(0, _open_library_next_request - monotonic()))
            _open_library_next_request = monotonic() + 1
            body = _get("https://openlibrary.org/search.json", params, {
                "User-Agent": "WhatchNext/1.0 (https://github.com/suhaasbadada/whatchnext)",
            })
            if not isinstance(body.get("docs"), list):
                raise UpstreamError("The book catalog returned an invalid response.", temporary=True)
            return body
        finally:
            _open_library_slot.release()

    try:
        return cache.get("openlibrary", "search.json", {k: v.casefold() for k, v in params.items()},
                         CachePolicy(6 * HOUR, 3 * DAY), fetch)
    except UpstreamError as error:
        headers = {"Retry-After": str(error.retry_after)} if error.retry_after else None
        raise HTTPException(503, "Open Library is temporarily unavailable. Try again shortly.", headers=headers) from None
