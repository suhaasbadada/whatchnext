# WhatchNext agent guide

WhatchNext is a private, loopback-only movie, TV, and reading journal. Keep changes focused and preserve the existing browser profile cookie, watch history, reading shelf, ratings, and cinema's one-step Undo. Use the assigned T3 worktree; do not edit the canonical checkout, switch its branch, or discard unrelated changes.

## Architecture

- `backend/app/main.py`: FastAPI routes, profile cookie, startup, and static UI hosting.
- `backend/app/catalog.py`: search, title ranking and normalization, the scoped Telugu alias fallback, regional provider menus, and availability projections.
- `backend/app/provider.py`: the only outbound TMDB, Telugu Wikipedia, and Open Library request boundary. `catalog_cache.py` handles persistent caching and concurrent request coalescing.
- `backend/app/books.py`: Open Library work search, an independent `reading_shelf` table keyed by profile and work ID, and Next Read candidate sourcing from a recent author or rotating subjects. Next Read passes and its one-step Undo are persisted in separate reading tables. Book edits never modify cinema tables or cinema Undo.
- `backend/app/library.py`: per-profile SQLite edits, Undo, and background-friendly legacy rating batches. Its `title_metadata` table is a local projection for the library, independent of provider response caching. Do not rewrite saved titles or Undo snapshots to fill ratings.
- `backend/app/recommendations.py`: bounded discovery from trending and taste-targeted sources; `taste.py` models library signals and ranks the slate. `regional_discovery.py` adds India-origin movie/TV streams, rotating original-language lanes, and at most two cached seed-detail expansions for topics and TMDB relationships. Availability country/provider and content mix are independent. Every provider-filtered candidate source must retain the availability and release constraints; only base feeds drive pagination. A failed base lane must not look like a fully exhausted page. Now Showing advances automatically through up to 16 paced empty pages per refill, cancels when leaving the view, and can resume at the same page after a pause or retry.
- `backend/app/title_identity.py`: conservative deck-only duplicate matching. Exact media kind and TMDB ID always win; aliases need a matching name, year, and independent release, poster, or synopsis evidence. Library rows and Undo are never merged. Profile-specific state and deck responses are private and non-cacheable, and open tabs invalidate their local library state after edits.
- `frontend/src/app/features/`: Quick Log, Now Showing, My Library/Tonight, and Books own their views and interactions. `cinema-state.ts` owns navigation and shared cinema mutations, `cinema-api.ts` and `book-api.ts` keep the HTTP models separate, and `title-metadata.ts` renders shared cinema ratings (concise `★ x/10 TMDB`, never a zero score) and genre labels. `status-control.ts` is the shared segmented status picker for library and shelf cards: its pressed segment always mirrors the persisted status, a requested change shows as pending until the save resolves, and a failed save simply clears it. `icon.ts` holds the inline icon set and the Movie/TV `TypeMark`. `frontend/src/styles.css` holds the design tokens, type scale, components, and responsive rules.
- `frontend/src/app/features/deck-gesture.ts`: pointer capture, directional drag, tilt, spring-back, and motion preference shared by Now Showing and Next Read. Reserve stage, controls and feedback dimensions during loads and edits; keep full cinema details and availability in native dialogs.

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
| Open Library work and author searches | 6 hr | 3 days |

The cache uses a separate SQLite file (`library.catalog.sqlite3` alongside the default library; override with `WHATCHNEXT_CACHE`). It retains at most 1,024 rows and 32 MiB of payloads, excluding SQLite overhead, and skips storing individual responses above 512 KiB. It prunes expired/excess rows and coalesces identical concurrent requests in the supported single Uvicorn process. Temporary failures never become empty success results: short per-key cooldowns prevent retry bursts, and provider rate limits honor bounded `Retry-After`. Fresh responses bypass the upstream entirely. Do not prefetch the catalog.

Open Library requests use an identified client, one uncached search start per second, and the shared retry rules. Preserve ISBN searches at the work level to avoid duplicate editions. Test book results via the staged API and use isolated SQLite for status/persistence checks.

Keep `.env`, `WHATCHNEXT_ENV_FILE`, credentials, both databases, and logs out of git and out of chat. Supply TMDB credentials server-side only. Run Uvicorn with `--no-access-log` so title queries and profile activity are not logged. Do not introduce paid services or deploy this app publicly.

## Maintain the preview

Use the existing preview at `http://127.0.0.1:4173/`; changing hostname changes the browser's cookie scope. Preserve the original DB and cache paths and launch agent environment and arguments. Do not test against or delete the live library. For an authorized update, verify the exact PR head and gates before merging. Confirm the merged tree matches the tested source, then export it to `~/Library/Application Support/WhatchNext/releases/<full-merge-sha>` and build and smoke-test that release with isolated SQLite files. Change only the existing launch agent's `WorkingDirectory` to the new release's `backend` and reload the agent. Verify `/api/health`, the served bundle, read-only catalog behavior, and the existing database path. The live agent must never depend on a T3 worktree.
