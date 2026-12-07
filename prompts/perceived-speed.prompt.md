# Prompt: make Book Shelf feel instant

You are working on Book Shelf, the repository at `D:\bookshelf`. It is built with React 19, TypeScript, Vite 8, Tailwind v4, TanStack Query 5, Framer Motion, React Router 7 (`BrowserRouter`) and Supabase. The site is hosted on GitHub Pages under `/bookshelf2/`.

**Goal:** a visitor should never notice that a page is loading. Every click should show the next screen at once, with real content or a layout-exact placeholder that fills in without jumping. The measure is "feels instant", not a Lighthouse score. Numbers come in only to prove nothing got worse.

## Skills to load first

Load these skills and use them as checklists:

- `vercel-react-best-practices`: rerenders, waterfalls, Suspense, memo.
- `web-performance-optimization`: Core Web Vitals, caching, images.
- `emil-design-eng`: perceived speed, transition timing, no spinners, ease-out.
- `web-design-guidelines`: a final pass over every changed screen.

## What already exists (do not rebuild it, extend it)

| Piece | Location |
| --- | --- |
| Lazy pages, with `<RouteProgress/>` as the Suspense fallback | `src/App.tsx` |
| Chunk warming for the series, book and new pages | `src/lib/preload.ts` |
| Hover intent: a 100 ms dwell for a mouse, immediate on touch | `src/hooks/useHoverIntent.ts` |
| Hover intent in use (code only, not data) | `SeriesCard`, `BookCard`, `ReleaseCard`, `RecommendedCard`, `SeriesResultCard` |
| Stale-while-revalidate localStorage cache for the home shelves | `src/lib/persistedCache.ts` |
| Query defaults: staleTime 2 min, gcTime 30 min | `src/lib/queryClient.ts` |
| Top progress bar, appears after 90 ms, only for queries flagged `meta.progress` | `src/components/LoadingProgressBar.tsx` |
| Bundle budget (initial JS 231 KB gzip, lazy chunks 60 KB) | `scripts/check-bundle.mjs`, run with `npm run build`, then `npm run check:bundle` |
| Cover images: webp at 168, 320 and 568 px | `src/lib/image.ts`, `src/lib/images.ts`, `src/components/CoverImage.tsx` |

## Phase 0: measure (no code changes)

1. Build from **PowerShell**, not Git Bash, because Git Bash mangles the path:
   ```powershell
   $env:VITE_BASE_PATH='/bookshelf2/'; npm run build; npm run check:bundle
   ```
2. Run `vite preview` through the preview tools, never Bash.
3. Walk these paths with network throttling at "Fast 4G" and CPU 4×:
   - home → series → book → back
   - home → search (type a query) → series
   - home → New this week
   - collection, signed in
4. For each step, record three things:
   - Does the screen go blank, or show only the progress bar?
   - Is there a layout shift when data or covers arrive?
   - How long until the main content is visible?
5. Write the results to `prompts/perceived-speed.audit.md` as a table: route, what the user sees, delay, cause (chunk, data waterfall, image, render).
6. Rank the fixes by how often users hit that path. Fix the top ones first.

## Phase 1: the next screen is already there

Do these only where Phase 0 showed a problem.

**1. Warm data, not just code.**
- When hover intent fires on a card, also call `queryClient.prefetchQuery` for that page's main query.
- Use the same query key and function that the page uses. Export them from `src/api/*` and `src/api/keys.ts`; do not duplicate them.
- Prefetch only public catalog data.
- Skip the prefetch when any of these is true:
  - `navigator.connection?.saveData` is on.
  - `effectiveType` is `2g`.
  - The data is already cached and fresh.

**2. Paint from what we already know.**
- The detail page should render the title, cover and publisher straight away, using `placeholderData` or `initialData` taken from the card or list data already in the cache.
- Only the remaining fields (volumes, synopsis, tags) should show a placeholder.
- Never show stale data as if it were complete when it is not.

**3. Keep the old screen until the new one is ready.**
- A navigation should hold the current page, dimmed at most a little, while the next chunk loads. It should not swap in a blank fallback.
- Wrap navigations in `startTransition`, or check whether React Router 7 already does this here. If it does not, restructure the code so the `Suspense` boundary does not unmount the old page.
- The progress bar stays as the only signal, and only after its 90 ms delay.

**4. Preload the rest at idle.**
- After the first paint, use `requestIdleCallback` (with a timeout fallback) to import the remaining common route chunks: search, series, book, new, and collection when signed in.
- Never preload the 3D merch viewer or the admin page this way.

**5. Viewport warming on touch devices.**
- A finger has no hover. Warm the data of series cards that stay in view for more than about 300 ms.
- Use an `IntersectionObserver`, cap it at about 6 in flight, and add them to an idle queue.
- Cancel the warm-up when the card leaves view.

## Phase 2: no jumps, no blank boxes

1. **Fixed space for every cover.** Every cover reserves its aspect ratio before it loads.
2. **Cover placeholders.**
   - A cover shows a neutral placeholder that matches the theme, light and dark.
   - The real image fades in over 150–200 ms with ease-out once it has decoded (`img.decode()` or an `onLoad` handler). It does not pop in line by line.
3. **Image priorities.**
   - Above-the-fold covers on home and detail pages get `fetchpriority="high"` and are not lazy.
   - Every other cover gets `loading="lazy"` and `decoding="async"`.
   - `sizes` must match the real rendered width, so phones get the 168 or 320 file, not 568.
4. **Skeletons.**
   - Skeletons must match the final layout exactly: same grid, same heights.
   - No spinners anywhere in page content.
5. **Prove it.** Confirm CLS < 0.05 on home, series and search with the web-vitals or Performance panel.

## Phase 3: fewer round trips

1. **Network waterfalls.**
   - Look for waterfalls in the Network panel: query B waits for query A when it does not need to.
   - Run independent queries in parallel, or merge them into one select or one RPC.
2. **Column lists.**
   - Check that list queries select only the columns the cards use.
   - Detail pages may select more.
3. **Persisted cache.**
   - Extend `persistedCache.ts` to the search recommendations and the New this week list. Both are public and change slowly.
   - Keep the rule: never cache anything personal.
   - Bump the key version if a stored data shape changes.
4. **No database migrations in this task.** If an index or RPC would help, write the proposal into the audit file and stop there.

## Optional Phase 4 (only if Phases 1–3 leave a visible gap)

A small hand-written service worker, with no library:

- Cache-first for `/bookshelf2/assets/*` (hashed, immutable) and for cover images under `.../storage/v1/object/public/covers/`. Use an LRU with about 400 entries.
- Never intercept Supabase REST, auth or realtime requests, or anything with an `Authorization` header.
- Ship an unregister path and a version constant.
- Ask the owner before adding this phase.

## Rules

- **Do not change any visual design.**
  - The same screens, colours, type and motion as now, apart from the fade-ins and placeholders described above.
  - Respect `MotionConfig reducedMotion="user"`.
- **Text:** UI text stays in English.
- **Dependencies:** no new runtime dependencies unless the audit shows one is clearly needed. Say why in the audit file.
- **Bundle budget:** `npm run check:bundle` must pass. Raise a budget only with a written reason, never just to make the build pass.
- **Verification:** `npm run typecheck` and `npm run build` must pass. Check each changed flow in the preview, in light and dark, on desktop and on the mobile preset.
- **Security:** keep the security model as it is.
  - Only the publishable key may appear in `VITE_*` variables.
  - Never read `.env.local`.
  - Prefetch never bypasses RLS: it runs the same client queries as the page.
- **Deployment:**
  - Work on a branch. Do not push to `main`; `main` deploys to production.
  - Show the owner the before/after audit and a short screen recording or screenshots in the local preview before anything is merged.
- **Report** in Thai to the owner, with code and identifiers in English.

## Done when

- `prompts/perceived-speed.audit.md` has before and after columns for every path in Phase 0.
- No path shows a blank page or a content jump on Fast 4G.
- The typecheck, the build and the bundle check all pass.
- The owner has seen it in the local preview.
