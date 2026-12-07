# Perceived speed audit

Branch: `perf/perceived-speed`. Written by the agent that did the work; the owner has not seen it yet.

## How this was measured, and what could not be

- **No throttling.** The preview tools have no network or CPU throttle (no "Fast 4G", no 4x CPU). All times below are
  unthrottled, on a local machine, against a local fake backend (see next point). Treat the delays as relative, not as
  Fast 4G numbers. On a real slow link every chunk and query wait grows; the structure (what is on screen during the
  wait) is what the changes fix.
- **No real data.** The worktree could not get the project's `VITE_*` values (the agent was not allowed to copy `.env`;
  `.env.local` does not hold them). Instead both builds (main, and this branch) were built with fake env values and served
  next to a small fake PostgREST server (350 ms per answer, synthetic series, volumes, shelves, search hits,
  recommendations, no cover images). Both builds ran against the same server, one after the other, in the same browser.
  A first look at main's own build against the real site gave the same shape (series CLS 0.197).
- **Not measured:** collection (signed in; there is no way to sign in here), real cover decoding and fade timing on real
  images, `New this week` with data (the fake server returns none), the 4x CPU case, Lighthouse/web-vitals on real data.
- The preview pane could not serve the worktree (it reads the main checkout's `.claude/launch.json`), so the two builds
  were served with `vite preview` from PowerShell on ports 4175 (branch) and 4177 (main). Nothing else was started.
- Phases below are what `main` showed: BLANK = nothing visible, FALLBACK = the empty Suspense box with only the progress
  bar, SKEL = skeleton or partial page, CONTENT = real content. Times are ms after the click.

## Phase 0: before and after

| Path (step) | Before: what the user sees | Before: CLS | After: what the user sees | After: CLS | Cause of the old problem |
| --- | --- | --- | --- | --- | --- |
| home -> series (cold chunk, click) | home 0-86, **blank 86-405**, full-page skeleton 405-855 with no title, content ~926 | 0.197 | home stays 0-130, then the series page with its **title, cover, type, publisher, volume count** and placeholders for the rest 130, real content ~630 | 0.04 | chunk: blank Suspense fallback replaced the page. data: nothing known until the query answered. render: footer and content moved when data arrived |
| series -> book (click) | series, skeleton 25, content 454 | 0.135 | series, book title and cover from the volume card at ~100, content ~540 | 0.019 | data waterfall (book -> volume list) and a short skeleton that let the footer jump |
| book -> back | content at once | 0 | content at once | 0 | none |
| home -> search (cold chunk, nav click) | home, **blank 117-447**, skeleton 447, content 880 | 0.243 (0.673 on an earlier run with empty recommendations) | home stays, search page with skeleton at ~100, content ~560 | 0.008 | chunk (blank fallback), short skeleton / footer jump |
| search -> series (click on a recommendation card) | skeleton with no title 94-493 | 0 | title, cover and type from the card at ~130, content ~600 | 0.09 on the fake data, caused by the fake server answering a different `original_title` for the card and the series; with consistent data the seeded header does not move | seeding adds nodes that must not move; see "Known gaps" |
| home -> New this week | home, **blank 72-396**, content 396 | 0.113 | home stays until the chunk is ready (idle-preloaded after 4 s, so usually instant) | not measured with data | chunk (blank fallback) |
| collection, signed in | not measured | - | not measured | - | same fallback and chunk change applies; chunk is now idle-preloaded when signed in |
| home (direct load, CLS) | - | 0.024 - 0.064 | 0.025 | | unchanged |

Idle preloading was checked in the browser: 4 s after load the search, series, book and new chunks were in the network
list, and `MerchViewer` and the admin chunk were not.

Touch viewport warming was checked on the 375 px mobile preset (`hover: none`): after 7 s on the home page three series
queries and three book-list queries had been sent for the three cards in view, and none for cards below.

## Ranked by how often users hit the path

1. Home -> series, and home/search -> series (every visit): blank fallback, no title, 0.197 CLS. Fixed by phases 1.2, 1.3, 2.4.
2. Series -> book (the next most common): data waterfall and footer jump. Fixed by 1.2 (seed gives `series_id`, so the volume list is asked at once), 2.4.
3. Home -> search: blank fallback, footer jump. Fixed by 1.3, 1.4, 2.4.
4. New this week and collection: blank fallback only. Fixed by 1.3, 1.4.

## What changed, per phase

### Phase 1
- **1.1 Warm data.** The cards already called `prefetchSeries` / `prefetchBook` on hover intent, with the same query options
  the pages use. Added: nothing runs on Save-Data or 2G (`canWarm()`); the series prefetch no longer carries the
  progress-bar meta (a hover flashed the bar); a fresh cache entry is not fetched again (React Query's `staleTime`).
  `ReleaseCard`'s series path now seeds too. Public catalog data only, same client and RLS.
- **1.2 Paint from what is known.** New `src/lib/seeds.ts`: a bounded in-memory map filled by the cards (series: title,
  cover, type, original title, counts, publisher, author; book: title, cover, volume, `series_id`). It is not written to the
  query cache, so partial data is never taken for a full row. The series page shows the header from a seed and
  placeholders for status, genres, description and the other facts; the book page uses `ItemDetailLayout loading` with the
  seed's title, cover and badges and placeholder rows. The series page also seeds its volumes for the book page.
  `useSeriesVolumeNav` now starts from the seed's `series_id`, removing the book -> volume list wait when the visitor
  comes from a card.
- **1.3 Keep the old screen.** React Router 7 already wraps navigations in `startTransition`. The `Suspense` boundary was
  inside every route, so each navigation mounted a new boundary and showed the blank fallback. It is now one boundary in
  `AppLayout` above `<Outlet/>`; the per-route `<Lazy>` wrappers are gone. Chunk loads are tracked with `trackChunk` so
  the progress bar (90 ms delay) is the only signal. **Gotcha found:** changing the external progress store
  synchronously while rendering turns the transition into a blocking update and the fallback comes back; `trackChunk`
  therefore starts the bar from a timer. The page is not dimmed (allowed: "at most a little").
- **1.4 Idle preload.** `preloadCommonRoutes` imports search, series, book, new (and collection when signed in), one per
  idle slot, starting after the first paint. Skipped on Save-Data / 2G. Never the 3D viewer or admin. The route chunks,
  the hover preload and the idle preload share one memoized import each (`src/lib/preload.ts`).
- **1.5 Touch viewport warming.** `src/lib/viewportWarm.ts` and `useViewportWarm`: a shared `IntersectionObserver`, 300 ms
  dwell, at most 6 in flight, run in idle time, cancelled when the card leaves the screen, touch (`hover: none`) only.
  Used by `SeriesCard`, `SeriesResultCard` and `RecommendedCard`.

### Phase 2
- **Cover boxes** already reserved their aspect ratio; unchanged.
- **Fade and placeholder.** `CoverImage` waits for `img.decode()`, then fades in over 180 ms ease-out (was 500 ms). The
  neutral `skeleton` placeholder is now under the picture and is removed after the fade (its shimmer no longer runs
  forever on every cover). Reduced motion is handled by the existing global rule.
- **Priorities and sizes.** The first 4 eager covers per page get `fetchpriority=high` (existing); the first 6 search
  results are now eager. `sizes` now match the real widths: series header, book cover (`OpenableBook` and the loading
  state), and the search grid (`calc()` per breakpoint) instead of a 560 px-ish guess, so phones get the 168/320 files.
- **Skeletons.** `SkeletonGrid` now uses the same grid and gaps as the search and series lists; the card skeleton is the
  height of a loaded card's text; the series and book loading states use the loaded layout; loading pages are at least a
  screen tall so the footer stays below the fold (it was the main source of CLS: the footer jumped when content arrived).
- **Spinners.** None added. Existing `Loader2` spinners remain only in buttons, inline checks, the infinite-scroll
  sentinel on the merchandise page, the auth callback pages and the 3D viewer; none in the pages that were changed.
  The merchandise infinite-scroll one and the auth pages were left alone (not in the audited paths).

### Phase 3
- **Waterfalls.** Series page: series and volumes already ran in parallel. Book page: volume nav waited for the book;
  now it starts from the seed when the visitor came from a card. A direct load of a book URL still has the book -> nav and
  book -> regular volume waterfall (needs `series_id` / `regular_book_id` from the book). See proposal 1.
- **Column lists.** The series page's volume list no longer selects `synopsis`, `isbn`, `page_count`, `bonus_items`,
  `edition_notes`, `publisher_product_url`, `publisher_id`, `created_at`, `updated_at` (`SERIES_BOOK_COLUMNS`, type
  `SeriesBookRow`). Other list queries (recent series, search RPCs, new books) already select card columns; the shelves
  RPC returns whole `series_overview` rows including `description` (see proposal 2).
- **Persisted cache.** `New this week` was already persisted (`new-books:v1`, current week only). Added the search page's
  recommendations: only the generic "New releases" answer for a signed-out visitor with nothing viewed on this device is
  stored (`recommendations:v1`); a personal answer is never written. Read only after auth has resolved, so a signed-in
  visitor never sees the generic copy. No stored shape changed, so no version bump.

## Known gaps and things not verified
- Real-network numbers (Fast 4G, 4x CPU), real covers, collection, signed-in paths, New this week with data.
- The seeded series header cannot match the loaded one when the card did not know a field (cards from `New this week` do
  not know the series' volume count or original title); a small shift is possible there. The description block is
  a three-line placeholder; a long real description (max-h-36 plus "Read more") is taller, which is most of the remaining
  0.04 on home -> series.
- `Loader2` spinners listed above still exist outside the audited paths.
- The book loading state shows the plain cover, not the 3D-openable one; the swap remounts the cover image (decoded from
  memory cache, no visible fade expected, not verified on real images).

## Proposals (not done; need a migration or a decision)
1. **One RPC for the book page** (`get_book_page(p_id)`): the book with its credits, the volume nav list, the special
   editions and the regular volume in one round trip. Removes the remaining waterfall on direct loads and cuts four
   requests to one. Needs a migration; not written here.
2. **Slim shelves RPC.** `get_genre_shelves` returns `series_overview` rows including `description` and genre arrays
   for ~30 series x ~20 shelves. A `description`-free variant would shrink the home payload and the persisted copy. Needs a
   migration.
3. **Index** to check with `EXPLAIN` before deciding: `books (series_id, edition_type, volume_number, publication_date)`
   for the series list and the volume nav.

## Phase 4 (service worker), not built
Would it help? Yes, mostly for repeat visits: hashed `assets/*` are already immutable-cached by GitHub Pages' headers
only for 10 minutes, so a cache-first worker would remove revalidation for the JS and CSS; cover images
(`.../covers/...`) would be served from disk on the second view. It would not change first visits or data queries.
It needs an owner decision (scope, unregister path, version constant) and was skipped as asked.

## Dependencies and budget
No new dependencies. Initial JS went from 226.6 KB to 227.7 KB gzip (budget 231 KB, not raised). Largest lazy chunk
unchanged (MerchViewer, which is excluded from preloading).
