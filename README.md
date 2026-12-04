# WhatchNext

A local movie and TV library with quick logging and a discovery deck. The Angular app and FastAPI API run on one loopback port; there is no account setup.

## Run locally

Use Node 20.19+, 22.12+, or 24 and Python 3.11+. Put a TMDB credential in an untracked `backend/.env` (`TMDB_API_KEY` or `TMDB_READ_TOKEN`), or set `WHATCHNEXT_ENV_FILE` to an existing private dotenv file.

```sh
(cd frontend && npm ci && npm run build)
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 4173 --no-access-log
```

Open [WhatchNext](http://127.0.0.1:4173/). The library lives in `~/Library/Application Support/WhatchNext/library.sqlite3` by default. Set `WHATCHNEXT_DB` to override the file location. Each browser profile has its own library; use the same browser profile and hostname on subsequent visits. Clearing site cookies or using a private tab opens a new profile.

Press `/` to search. Use `↑` and `↓` to select a result, `Enter` to log Watched, or `Shift+Enter` to add it to the Watchlist. On the discovery deck, `←` skips, `→` saves, `↑` saves and pins a title to Tonight, and `↓` logs it as Watched. All four actions have buttons; you can also swipe the poster to skip, save, or pin. Undo restores the last change.

Discovery uses TMDB trending and similarity to saved or loved titles. Availability is country-specific and supplied by JustWatch via TMDB. A service filter searches listed subscription, free and ad-supported offers; **Where to watch** also lists rentals and purchases when available. Links lead to TMDB's viewing options. Search uses TMDB's alternate titles and, when TMDB finds no match for a Telugu query, can resolve an exact Telugu Wikipedia title to a verified TMDB match. Other local-script names may need a transliterated title.

## Develop and test

Run the API on loopback port `8000` with the same Uvicorn command and `npm start` in `frontend` for the Angular development server. Use `npm test -- --watch=false --browsers=ChromeHeadless` for the frontend. For backend regression tests, install `httpx` into the virtual environment, then run `.venv/bin/python -m unittest discover -s tests -v` from `backend`; the suite uses temporary SQLite files and mocks TMDB where needed.
