from functools import cached_property
from typing import Literal

from pydantic import BaseModel, Field, computed_field

from .title_identity import equivalence_keys

MediaType = Literal["movie", "tv"]
Status = Literal["watched", "watching", "watchlist"]
Choice = Literal["watched", "watching", "watchlist", "love", "remove", "skip", "save", "tonight", "unshortlist"]

# TMDB shares genre IDs across its movie and TV catalogs.
GENRES = {
    28: "Action", 12: "Adventure", 16: "Animation", 35: "Comedy", 80: "Crime",
    99: "Documentary", 18: "Drama", 10751: "Family", 14: "Fantasy", 36: "History",
    27: "Horror", 10402: "Music", 9648: "Mystery", 10749: "Romance",
    878: "Science fiction", 53: "Thriller", 10770: "TV movie", 10752: "War", 37: "Western",
    10759: "Action & adventure", 10762: "Kids", 10763: "News", 10764: "Reality",
    10765: "Sci-fi & fantasy", 10766: "Soap", 10767: "Talk", 10768: "War & politics",
}


class Title(BaseModel):
    id: int = Field(gt=0)
    type: MediaType
    name: str = Field(min_length=1, max_length=500)
    original: str = ""
    year: str = ""
    release_date: str = ""
    poster: str | None = None
    backdrop: str | None = None
    overview: str = ""
    genres: list[int] = Field(default_factory=list, max_length=30)
    language: str = ""
    vote_average: float | None = Field(default=None, ge=0, le=10)
    vote_count: int | None = Field(default=None, ge=0)

    @computed_field
    @property
    def genre_names(self) -> list[str]:
        return [GENRES[genre] for genre in dict.fromkeys(self.genres) if genre in GENRES]

    @computed_field
    @cached_property
    def equivalence_keys(self) -> list[str]:
        return equivalence_keys(
            self.type, self.year, self.name, self.original, self.poster, self.overview, self.release_date, self.language,
        )

    @property
    def key(self):
        return f"{self.type}:{self.id}"


class Action(BaseModel):
    title: Title
    choice: Choice


class Undo(BaseModel):
    token: str
