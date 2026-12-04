"""Conservative equivalence across TMDB IDs. Exact kind/ID remains primary."""

import hashlib
import json
import re
import unicodedata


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


def equivalence_keys(kind, year, name, original, poster, overview, release_date, language):
    if not re.fullmatch(r"\d{4}", year):
        return []
    names = {normalize(value) for value in (name, original)} - {""}
    evidence = []
    if poster:
        evidence.append(("poster", poster))
    synopsis = normalize(overview)
    if len(synopsis) >= 60:
        evidence.append(("overview", synopsis))
    if language and re.fullmatch(rf"{year}-\d{{2}}-\d{{2}}", release_date):
        evidence.append(("release", release_date, language))
    # Include the kind/year/name for every cue: shared artwork by itself proves nothing.
    return sorted(
        hashlib.sha256(json.dumps((kind, year, alias, cue), ensure_ascii=False).encode()).hexdigest()
        for alias in names for cue in evidence
    )
