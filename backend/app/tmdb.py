"""TMDB transport; catalog and availability use the same bounded cache."""

from functools import lru_cache
from time import monotonic

import requests
from fastapi import HTTPException

from .config import TMDB_API_KEY, TMDB_BASE_URL, TMDB_READ_TOKEN


def tmdb_get(endpoint, **params):
    return _cached_get(endpoint, tuple(sorted(params.items())), int(monotonic() / 900))


@lru_cache(maxsize=512)
def _cached_get(endpoint, params, _time_bucket):
    if not (TMDB_READ_TOKEN or TMDB_API_KEY):
        raise HTTPException(503, "The TMDB credential is missing on this Mac.")
    params = dict(params)
    headers = {}
    if TMDB_READ_TOKEN:
        headers["Authorization"] = f"Bearer {TMDB_READ_TOKEN}"
    else:
        params["api_key"] = TMDB_API_KEY
    try:
        response = requests.get(
            f"{TMDB_BASE_URL}/{endpoint}", params=params, headers=headers, timeout=(4, 7),
        )
        response.raise_for_status()
        return response.json()
    except (requests.RequestException, ValueError):
        raise HTTPException(503, "The movie catalog is temporarily unavailable. Try again.") from None
