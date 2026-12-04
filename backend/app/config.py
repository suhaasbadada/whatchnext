import os
from pathlib import Path

from dotenv import load_dotenv

BACKEND = Path(__file__).resolve().parents[1]
load_dotenv(os.environ.get("WHATCHNEXT_ENV_FILE", BACKEND / ".env"))

TMDB_API_KEY = os.getenv("TMDB_API_KEY")
TMDB_READ_TOKEN = os.getenv("TMDB_READ_TOKEN")
TMDB_BASE_URL = "https://api.themoviedb.org/3"
DATABASE = Path(os.environ.get(
    "WHATCHNEXT_DB", Path.home() / "Library/Application Support/WhatchNext/library.sqlite3",
)).expanduser()
CATALOG_CACHE = Path(os.environ.get(
    "WHATCHNEXT_CACHE", DATABASE.with_name(f"{DATABASE.stem}.catalog.sqlite3"),
)).expanduser()
WEB_ROOT = BACKEND.parent / "frontend/dist/frontend/browser"
