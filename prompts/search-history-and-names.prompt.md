# Prompt: recent searches, and search in Thai, English and Japanese

You are working on Book Shelf, the repository at `D:\bookshelf`. It is a catalog of Thai-published manga, light novels, novels and art books, built with React 19, TypeScript, Vite 8, Tailwind v4, TanStack Query 5, Framer Motion, React Router 7 and Supabase. The production project is `bookshelf2` (ref `uoulaphnxoxppxeydzrd`). The site is at https://kyzz693.github.io/bookshelf2/ and is deployed from `main` by GitHub Actions.

The owner's request, in Thai (10 Dec 2026):

> ทำให้ทุกครั้งที่มีการ search ให้ขึ้นประวัติการ search 5 ครั้งล่าสุดหน่อย
> ทำให้หนังสือทุกเล่มสามารถ search ในชื่อ ไทย อังกฤษ ญี่ปุ่นได้ แต่ไม่ต้องเปลี่ยนหรือเพิ่มชื่อ series หรือ หนังสือ

In English:
1. Every time someone searches, show their last 5 searches.
2. Every book should be findable by its Thai, English and Japanese name. The series and book names shown on the site must not change, and no names may be added to them.

The second point means the extra names are **hidden search keys**. They live in their own table, they are matched by search, and they are never shown as a title.

The work has two tracks that run in parallel. Each track is done by its own agent:

| Track | Who | Where | Writes |
| --- | --- | --- | --- |
| **A. Code**: recent searches; the search-names table, search functions and loader | Fable, in its own git worktree, on branch `feature/search-history-names` | `src/`, `supabase/migrations/`, `scripts/` | code and SQL files only; no database writes |
| **B. Data**: find the Thai, English and Japanese names of every series | Fable, in `D:\bookshelf` itself | `.pipeline/` and `scripts/.cache/` only | the names file; no `src/`, no git, no database |

Both tracks read the whole brief. The file format in section 4 is the contract between them.

---

## 0. Hard rules (no agent may break these)

**Approvals**
- The coordinator (the main Opus session) answers your questions. Ask it with SendMessage; do not wait for the owner.
- Only the owner can approve a change to the live site. That means applying the migration, uploading the names, and merging or pushing to `main`. When you reach one of these, stop and hand back. Never do it yourself.
- Never run `supabase db push`. Read-only checks use `npx supabase db query --remote --read-only "<sql>"` (or `-f <file>`).

**Secrets**
- Never read, print or copy `.env.local` or `.env`. Never print `SUPABASE_SECRET_KEY`.
- Only the publishable key may appear in `VITE_*` variables.

**Git**
- Track A: commit on `feature/search-history-names` in your worktree. You may push that branch after typecheck, build and tests pass. Never push to `main`.
- Track B: no git commands at all.
- Neither track may stash, checkout, reset or clean in `D:\bookshelf`. The working tree there has uncommitted work that belongs to the owner.

**Websites (track B)**
- Read `robots.txt` before the first request to any host, and obey it, including `Crawl-delay`.
- Send at most 1 request every 4 s per host. Use the shared gate: `import { gate } from 'file:///D:/bookshelf/.pipeline/tmp/shared/host-gate.mjs'`, then `await gate('<host>', 4000)` before every request.
- Use the user agent `BookShelfImporter/1.0 (catalog sync)`.
- Stop using a host on the first 403 or 429, and report it.
- Never bypass a login, captcha or Cloudflare. Never use an API that needs a key or an account.
- Forbidden hosts: naiin.com (search), se-ed.com, mp-static.se-ed.com, phanpha.com. web.archive.org is not needed for this task.
- Cache every response under `scripts/.cache/names/<host>/`, so a re-run needs no network.

**Language**
- UI text stays in English. Reports to the coordinator are in English. The coordinator reports to the owner in Thai.

---

## 1. What exists today (read it before changing it)

**Search code**
- `src/api/search.ts`: `searchCatalog` and `useCatalogSearch` for the search page; `useQuickSearch` for the navbar dropdown, which calls `searchGrouped`. Behind them are the RPCs `search_series` (latest in `supabase/migrations/20261205000100_search_series_browse_fast_path.sql`) and `search_books` and `text_match_score2` (latest in `20261206000100_fast_shelves_and_search_scoring.sql`). `search_catalog` is the old fallback. Trace every call path before you change one; the search page and the dropdown must give the same answers.
- `src/components/layout/QuickSearch.tsx`: the navbar search, with keyboard navigation (`active` index, arrows, Enter) and "/" or Ctrl+K to focus.
- `src/pages/SearchPage.tsx` and `src/components/search/SearchBar.tsx`: the search page. Typed text is debounced (300 ms) into the URL `?q=`.
- `src/pages/HomePage.tsx` around line 167: the home page also sends a query to `/search?q=`.
- `MIN_QUERY_LENGTH` is 2.

**Data**
- `public.series` has `title` (shown) and `original_title`. Its `search_tsv` and the trigram indexes cover both.
- 9,349 series: manga 7,104, novel 1,320, light novel 679, artbook 172, other 74.
- 8,358 titles contain Thai and 965 are Latin-only.
- Only 976 series have an `original_title`. Only 16 of those are Japanese script and 925 are Latin. Many of the Latin ones are not real names: they are Thai titles typed in Latin letters with no spaces, such as `mondaytofridaychakchanthrluemsukr`. Do not edit or delete them (the owner said names stay as they are), and do not count them as an English name.
- Every series has a unique `source_ref`. Use it as the stable key, because the weekly importer may re-create series ids.
- Extensions: `pg_trgm` is installed and `unaccent` is not. Do not add an extension without asking the coordinator.
- Policies follow the pattern in `supabase/migrations/20261117000300_rls_policies.sql`: public read, and admin-only writes through `public.is_admin()`.

---

## 2. Track A, part 1: recent searches

**Behaviour**
- Keep the last **5** searches on this device in `localStorage`, under the key `bookshelf:recent-searches:v1`, as `[{ q, at }]`, newest first.
- Before comparing two queries, normalise them: NFKC, trim, collapse whitespace, compare case-insensitively. Store the text as the user typed it.
- A search that is already in the list moves to the top; it is not added twice.
- Ignore queries shorter than `MIN_QUERY_LENGTH`.
- Keep the list on the device only. Never send it to Supabase, analytics or any other server.
- Wrap every read and write in try/catch. Private mode or a full quota must never break search.

**When a search is recorded.** Record a query when the person has clearly finished typing it. Do not record each keystroke ("wi", "wit", "witc").
- Enter or submit, in the navbar, on the search page and on the home page.
- Opening a result from a list that came from a query.
- On the search page, when `?q=` has stayed the same for 2 s and results have arrived.
- If a new query extends the newest entry (it starts with it) and the newest entry was saved less than 60 s ago, replace that entry instead of adding a new one.

**Where the list shows**
- **Navbar dropdown** (`QuickSearch`): when the input is focused and empty, the panel shows "Recent searches", up to 5 rows. Each row has a clock icon, the query, and a remove button labelled `Remove "<q>" from recent searches`. A "Clear" button removes them all.
  - Arrow keys and Enter move through and open these rows like the existing results. Clicking a row opens `/search?q=<q>`.
  - With no history, the panel does not open.
- **Search page**: when the input is empty and focused, the same list shows under the search bar, above the recommendations. Choosing a row fills the input and runs the search.
- **Home page**: if its search input exists and has a focus state, show the same list there too. Use one shared hook (`useRecentSearches`) and one shared list component. Do not write three copies.

**Design**
- Use the existing tokens and components: `text-muted`, `bg-surface-2`, `lucide-react` icons and the dropdown's existing row styles. No new colours. Check light and dark.
- Touch targets must be at least 44 px tall on mobile. The remove button must be reachable by keyboard.
- Respect `MotionConfig reducedMotion="user"`. Do not animate rows on every keystroke.
- Load the `emil-design-eng` and `web-design-guidelines` skills and use them as checklists for this UI.

**Tests**: add unit tests for the storage logic: normalising, de-duplicating, the 5-entry cap, the prefix replacement, ignoring short queries, and surviving a `localStorage` that throws.

---

## 3. Track A, part 2: search by Thai, English and Japanese names

**3.1 Migration** (a new file in `supabase/migrations/`, written but **not applied**)
- Create the table `public.series_search_names`:
  - `id uuid primary key default gen_random_uuid()`
  - `series_id uuid not null references public.series(id) on delete cascade`
  - `name text not null`, 1 to 300 characters
  - `lang text not null`, one of `th`, `en`, `ja`, `ja-Latn` (romaji)
  - `source text not null`, a short label such as `anilist`, `wikidata`, `mangaupdates`, `publisher-page`, `original_title`
  - `source_url text`
  - `created_at timestamptz not null default now()`
  - unique on `(series_id, lower(name))`
- Add a trigram GIN index on the normalised name, and an index on `series_id`.
- Enable RLS: anyone may select; only `public.is_admin()` may insert, update or delete.
- Add one immutable function `public.search_norm(text)`, used both for the index and for matching queries. It must:
  - apply `normalize(..., NFKC)` and `lower`;
  - fold romaji macrons and circumflexes (ā â → a, ī î → i, ū û → u, ē ê → e, ō ô → o), so "Yūsha", "Yûsha" and "Yusha" match;
  - fold full-width Latin into ASCII (NFKC does this);
  - leave Thai and Japanese characters as they are.

  Also check that "yuusha" finds "Yūsha". If it does not, store the long-vowel variant as a second row in the loader; do not make the SQL more complex.
- Update `search_series`, `search_books` and every function the quick search reaches, so that a query also matches `series_search_names`:
  - Score a name match like `original_title` (×0.85 of a title match), and take the best of title, original title and names.
  - A book matches through its series' names, including the volume-number logic: "kusuriya 3" must rank volume 3 first, just as "witch watch 3" does today.
  - Japanese has no spaces. Check that substring and trigram matching both work for kana and kanji queries of 2 or more characters.
- Keep every function signature and return shape the same, so the frontend works before and after the migration.
- Write a rollback file next to the migration that restores the previous function bodies and drops the table.

**3.2 Speed**: search must stay fast. Before and after, run `explain analyze` read-only on prod for 10 queries (Thai, English, romaji, kana, kanji, a typo, a title with a volume number). The p95 may grow by at most 20 %. Put the numbers in the hand-back.

**3.3 What the visitor sees**
- Titles, series pages and book pages do not change.
- On result cards only (search page and dropdown), when a series matched **only** through a hidden name, show one small muted line: `Matches “<name>”`. This explains why a Thai-titled series showed up for an English query. It is the only place a hidden name is shown, and it is not a title. If the coordinator decides against it, it must be removable by deleting one component.

**3.4 Loader**: `scripts/load-search-names.mjs`
- It reads `scripts/search-names.json` (format in section 4), or a path given with `--file=`.
- Dry run by default. It resolves `series_ref` to ids read-only and reports:
  - how many names per language;
  - names whose series_ref is not in the database;
  - duplicates;
  - names that only repeat what `title` or `original_title` already contains (drop these).
- It writes `.pipeline/enrich/search-names.sql`: insert … on conflict do nothing, joined on `series.source_ref`, so it works even if ids changed. It also writes a matching `search-names.rollback.sql`.
- It never contacts Supabase with a secret key. The SQL is applied later by the coordinator with `npx supabase db query --remote --yes -f`, after the owner says yes.
- The weekly importer must not touch `series_search_names`. Confirm this by reading `scripts/import.mjs` and `scripts/import/*.mjs`.

**3.5 Checks before hand-back**
- `npm run typecheck`, `npm run build` (from **PowerShell**: `$env:VITE_BASE_PATH='/bookshelf2/'; npm run build`), `npm run check:bundle`, and the tests all pass.
- Check the recent-searches UI in the local preview, using the preview tools, never Bash: desktop and the mobile preset, light and dark. Take screenshots.
- The migration has not been applied, so prove the name matching without writing to prod. Test on a local Postgres if one is available. If not, test `search_norm` and the matching expressions as plain read-only `select` statements on prod, using `values (...)` rows as stand-in names. Never run DDL on prod, not even inside a transaction that is rolled back.
- Commit on `feature/search-history-names`, push the branch, and hand back with the branch name, the commit list, the screenshots and the speed numbers. Do not open a PR into `main` unless the coordinator asks.

---

## 4. The names file (the contract between A and B)

```json
{
  "_about": "Hidden search names per series (owner request 2026-12-10). Never shown as a title. Key = series source_ref.",
  "series": {
    "phoenixnext:series:...": [
      { "name": "薬屋のひとりごと", "lang": "ja", "source": "anilist", "source_url": "https://anilist.co/manga/..." },
      { "name": "Kusuriya no Hitorigoto", "lang": "ja-Latn", "source": "anilist", "source_url": "..." },
      { "name": "The Apothecary Diaries", "lang": "en", "source": "anilist", "source_url": "..." }
    ]
  }
}
```

Track B writes `.pipeline/enrich/search-names.json` in this format. Write a `.tmp` file and rename it. Track A's loader reads it. The coordinator copies it to `scripts/search-names.json` on the branch.

---

## 5. Track B: find the names

**Goal**: for each of the 9,349 series, the names a Thai reader might type that are **not already in** `title` or `original_title`:
- **Japanese** (`ja`): the original kanji or kana title, for Japanese works.
- **Romaji** (`ja-Latn`): the official romanised title.
- **English** (`en`): the official English title, or the established English name.
- **Thai** (`th`): another Thai name in real use, such as an older Thai edition's title or the anime's Thai title, for any series whose shown title is Latin-only or a different Thai name.

Korean and Chinese works get their English name only.

**Order of work**
1. **Free, no network.** Mine what is already on disk: `scripts/data/*.json` and the cached publisher pages under `scripts/.cache/`. Many Thai publisher pages print the Japanese or English title. Also use the good `original_title` values: real romaji or English names. These are already searchable, so do not add them again, but use them as matching keys for step 2.
2. **Public sources, without keys.** Probe each on 30 series spread across publishers and types, and record the hit rate and the precision you checked by hand. Run the full pass only on sources with at least 15 % hits and no wrong match in the probe. Candidates:
   - **AniList GraphQL** (`graphql.anilist.co`): `Media(type: MANGA, search: …)` returns `title { romaji english native }`, `synonyms`, `format` and `staff`. Read its terms and robots first. Respect its rate limit headers as well as the 4 s rule.
   - **Wikidata** (`www.wikidata.org/w/api.php` and `query.wikidata.org`): CC0, with Japanese, English and Thai labels and aliases.
   - **MangaUpdates** (`api.mangaupdates.com/v1/series/search`): public search with associated names.
   - **Thai Wikipedia** (`th.wikipedia.org` API): Thai names of anime and manga.
3. Western, Chinese and Korean novels: English titles from Wikidata or the publisher page only.

**Matching (precision matters more than coverage)**

A wrong name sends people to the wrong book. Accept a match only with **two independent agreements**:
- the format matches (manga, light novel or novel), and
- one of these:
  - the author or artist matches (our `book_authors` names, which are often Thai transliterations or English; compare after transliterating and normalising);
  - the ISBN matches;
  - the publisher page names the original title;
  - the volume count or years are consistent and the romaji or English title matches `original_title` exactly.

A title that only looks similar is never enough. Skip any series where two candidates fit. Record the evidence for every accepted series.

**No invented names.** Every name must come from a source, with its URL. The only exception: you may derive romaji mechanically from a kana title that came from a source. Mark it `"source": "derived-romaji"`. Do not write Thai spellings of English titles yourself: list them separately in `.pipeline/enrich/search-names-thai-proposals.json` with the reasoning, so the owner can decide later. They do not go into the upload.

**Output**
- `.pipeline/enrich/search-names.json` (section 4 format). Rewrite it every 200 accepted series.
- `.pipeline/enrich/search-names-evidence.json`: per series, the candidates considered, the evidence and the reason for any skip.
- Cache under `scripts/.cache/names/<host>/`. Put your scripts in `.pipeline/tmp/names/`.
- Status for the progress pane: `.pipeline/agents/fable-search-names.json` with `{agent, model:"fable", state, doing, publisher, series, done, total, found, updated}`. Update it at least every 2 minutes while working.
- Before hand-back, make a review sample: 60 random accepted series, stratified by source and language, in `.pipeline/enrich/search-names-review.md`. Each row has the series title, the names, the source URLs and the evidence. The coordinator checks it before anything reaches the owner.

**Stop rule**: a source is dropped for a publisher when 40 series have been tried with under 10 % found.

---

## 6. Done when

- **Track A**: branch `feature/search-history-names` is pushed, with recent searches working in the preview (desktop and mobile, light and dark), the migration and rollback written but not applied, the loader working in dry-run mode on track B's file, all checks green, and the speed numbers recorded.
- **Track B**: the names file, the evidence file and the review sample are written; every name has a source; the status file says `done`.
- **The coordinator** then reviews both tracks and asks the owner for three yes/no decisions, in this order:
  1. apply the migration;
  2. upload the names;
  3. merge the branch into `main`.
