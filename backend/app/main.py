from contextlib import asynccontextmanager
from typing import Annotated
from typing import Literal
from uuid import UUID, uuid4

from fastapi import Depends, FastAPI, HTTPException, Query, Request, Response
from fastapi.staticfiles import StaticFiles
from starlette.middleware.trustedhost import TrustedHostMiddleware

from . import books, catalog, library, provider, recommendations
from .config import CATALOG_CACHE, DATABASE, WEB_ROOT
from .schemas import Action, MediaType, Undo


@asynccontextmanager
async def lifespan(_app):
    if CATALOG_CACHE.resolve() == DATABASE.resolve():
        raise RuntimeError("WHATCHNEXT_CACHE must be separate from the library database.")
    library.initialize()
    books.initialize()
    provider.cache.initialize()
    yield


app = FastAPI(title="WhatchNext", lifespan=lifespan)
app.add_middleware(TrustedHostMiddleware, allowed_hosts=["localhost", "127.0.0.1"])


def profile(request: Request, response: Response):
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["Vary"] = "Cookie"
    token = request.cookies.get("whatchnext_profile", "")
    try:
        return UUID(token).hex
    except ValueError:
        if request.method != "GET":
            raise HTTPException(409, "Open the library before making changes.")
        token = uuid4().hex
        response.set_cookie("whatchnext_profile", token, httponly=True, samesite="strict", max_age=10 * 365 * 86400)
        return token


Profile = Annotated[str, Depends(profile)]


def region_code(region: str):
    if region not in catalog.REGIONS:
        raise HTTPException(422, "Choose a supported country.")
    return region


Region = Annotated[str, Depends(region_code)]


@app.get("/api/health")
def health():
    return {"status": "ok"}


@app.get("/api/state")
def state(user: Profile):
    return library.state(user)


@app.post("/api/actions")
def action(action: Action, user: Profile):
    return library.apply(user, action)


@app.post("/api/library/metadata")
def library_metadata(user: Profile):
    return library.enrich_metadata(user)


@app.post("/api/undo")
def undo(body: Undo, user: Profile):
    return library.undo(user, body.token)


@app.get("/api/search")
def search(q: Annotated[str, Query(min_length=1, max_length=160)], kind: MediaType | None = None,
           year: Annotated[int | None, Query(ge=1800, le=2099)] = None):
    return catalog.search(q, kind, year)


@app.get("/api/showing")
def showing(user: Profile, region: Region, provider: Annotated[int | None, Query(gt=0)] = None,
            page: Annotated[int, Query(ge=1, le=500)] = 1, mix: Literal["auto", "indian", "global"] = "auto"):
    initial = library.state(user)
    deck = recommendations.showing(initial, region, provider, page, mix)
    # A library edit may commit while the provider request is in flight.
    latest = library.state(user)
    if initial["excluded"] != latest["excluded"] or initial["excluded_equivalents"] != latest["excluded_equivalents"]:
        blocked = recommendations.deck_exclusion(latest)
        eligible = [item for item in deck["items"] if not blocked(item["title"])]
        if deck["items"] and not eligible:
            # The final check can consume the whole slate. Re-read this page with
            # the current library rather than giving the client a false endpoint.
            deck["next_page"] = page
        deck["items"] = eligible
    return deck


@app.get("/api/providers")
def providers(region: Region):
    return catalog.providers(region)


@app.get("/api/books/search")
def search_books(q: Annotated[str, Query(min_length=1, max_length=160)]):
    return books.search(q)


@app.get("/api/books/shelf")
def reading_shelf(user: Profile):
    return books.shelf(user)


@app.post("/api/books/shelf")
def edit_shelf(change: books.BookEdit, user: Profile):
    return books.edit(user, change)


@app.get("/api/books/next")
def next_read(user: Profile, page: Annotated[int, Query(ge=1, le=24)] = 1):
    return books.next_read(user, page)


@app.post("/api/books/deck/action")
def book_deck_action(change: books.ReadingChoice, user: Profile):
    return books.decide(user, change)


@app.get("/api/books/deck/state")
def book_deck_state(user: Profile):
    return books.deck_state(user)


@app.post("/api/books/deck/undo")
def book_deck_undo(change: Undo, user: Profile):
    return books.undo(user, change.token)


@app.get("/api/availability/{kind}/{title_id}")
def availability(kind: MediaType, title_id: int, region: Region):
    return catalog.availability(kind, title_id, region)


if WEB_ROOT.is_dir():
    app.mount("/", StaticFiles(directory=WEB_ROOT, html=True), name="web")
