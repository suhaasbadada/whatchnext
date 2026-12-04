# WhatchNext agent guide

WhatchNext is a private, loopback-only movie and TV app. Keep changes focused and preserve the existing browser profile cookie, watch history, ratings, and one-step Undo. Use the assigned T3 worktree; do not edit the canonical checkout, switch its branch, or discard unrelated changes.

## Architecture

- `backend/app/main.py`: FastAPI routes, profile cookie, startup, and static UI hosting.
- `backend/app/catalog.py`: search, title ranking and normalization, the scoped Telugu alias fallback, regional provider menus, and availability projections.
- `backend/app/provider.py`: the only outbound TMDB and Telugu Wikipedia request boundary. `catalog_cache.py` handles persistent caching and concurrent request coalescing.
- `backend/app/library.py`: per-profile SQLite edits, Undo, and background-friendly legacy rating batches. Its `title_metadata` table is a local projection for the library, independent of provider response caching. Do not rewrite saved titles or Undo snapshots to fill ratings.
- `backend/app/recommendations.py`: bounded discovery from trending and taste-targeted sources; `taste.py` models library signals, ranks for quality and affinity, and diversifies the slate. Keep provider filters on all filtered sources; only base feeds drive pagination.
- `backend/app/title_identity.py`: conservative deck-only duplicate matching. Exact media kind and TMDB ID always win; aliases need a matching name, year, and independent release, poster, or synopsis evidence. Library rows and Undo are never merged. Profile-specific state and deck responses are private and non-cacheable, and open tabs invalidate their local library state after edits.
- `frontend/src/app/features/`: Quick Log, Now Showing, and My Library/Tonight each own their own view and interactions. `cinema-state.ts` owns cross-feature state and mutations, `cinema-api.ts` is the typed HTTP client, and `title-metadata.ts` renders shared rating and genre labels. `frontend/src/styles.css` holds the shared visual design and responsive rules.

## Run and verify

Use Python 3.11+ and Node 20.19+, 22.12+, or 24. For full setup see [README.md](README.md).

```sh
(cd frontend && npm ci && npm run build)
cd backend
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt httpx
.venv/bin/python -m unittest discover -s tests -v
.venv/bin/python -m uvicorn app.main:app --host 127.0.0.1 --port 4173 --no-access-log
```

Run `npm test -- --watch=false --browsers=ChromeHeadless` in `frontend`. For cache changes, use the counting fake upstream tests in `backend/tests/test_catalog_cache.py` to verify cold and warm calls, normalized/key-separated requests, TTL and failures, SQLite restart, and duplicate concurrency. For UI or API changes, exercise the built app with live catalog data at desktop and phone width; use a separate `WHATCHNEXT_DB` and a separate loopback port for tests that mutate the library. Leave `WHATCHNEXT_CACHE` unset for tests to derive a separate cache from the test DB, or set it to another test-only path.

## Cache and secrets

All catalog traffic goes through `provider.py`; use that boundary rather than direct `requests` calls or feature-specific HTTP caches. Cache keys are hashes of normalized provider, endpoint, and request parameters. Credentials are excluded. A raw availability response contains all countries, so cache it once per title and project the requested country afterward; country-specific discovery and menus keep the region in their keys.

| Provider response | Fresh | Additional stale grace on transient failures |
| --- | ---: | ---: |
| TMDB search and filtered discovery | 30 min | 6 hr |
| TMDB trending | 20 min | 3 hr |
| TMDB title availability | 1 hr | 6 hr |
| TMDB recommendations | 6 hr | 2 days |
| TMDB provider menus and genre lists | 1 day | 7 days |
| TMDB title details | 7 days | 7 days |
| Telugu Wikipedia alias query | 3 days | 7 days |

The cache uses a separate SQLite file (`library.catalog.sqlite3` alongside the default library; override with `WHATCHNEXT_CACHE`). It retains at most 1,024 rows and 32 MiB of payloads, excluding SQLite overhead, and skips storing individual responses above 512 KiB. It prunes expired/excess rows and coalesces identical concurrent requests in the supported single Uvicorn process. Temporary failures never become empty success results: short per-key cooldowns prevent retry bursts, and provider rate limits honor bounded `Retry-After`. Fresh responses bypass the upstream entirely. Do not prefetch the catalog.

Keep `.env`, `WHATCHNEXT_ENV_FILE`, credentials, both databases, and logs out of git and out of chat. Supply TMDB credentials server-side only. Run Uvicorn with `--no-access-log` so title queries and profile activity are not logged. Do not introduce paid services or deploy this app publicly.

## Maintain the preview

Use the existing preview at `http://127.0.0.1:4173/`; changing hostname changes the browser's cookie scope. Preserve the original DB and cache paths and launch agent environment and arguments. Do not test against or delete the live library. For an authorized update, verify the exact PR head and gates before merging. Confirm the merged tree matches the tested source, then export it to `~/Library/Application Support/WhatchNext/releases/<full-merge-sha>` and build and smoke-test that release with isolated SQLite files. Change only the existing launch agent's `WorkingDirectory` to the new release's `backend` and reload the agent. Verify `/api/health`, the served bundle, read-only catalog behavior, and the existing database path. The live agent must never depend on a T3 worktree.
