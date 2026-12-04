from typing import Literal

from pydantic import BaseModel, Field

MediaType = Literal["movie", "tv"]
Status = Literal["watched", "watching", "watchlist"]
Choice = Literal["watched", "watching", "watchlist", "love", "remove", "skip", "save", "tonight", "unshortlist"]


class Title(BaseModel):
    id: int = Field(gt=0)
    type: MediaType
    name: str = Field(min_length=1, max_length=500)
    original: str = ""
    year: str = ""
    poster: str | None = None
    backdrop: str | None = None
    overview: str = ""
    genres: list[int] = Field(default_factory=list, max_length=30)
    language: str = ""

    @property
    def key(self):
        return f"{self.type}:{self.id}"


class Action(BaseModel):
    title: Title
    choice: Choice


class Undo(BaseModel):
    token: str
