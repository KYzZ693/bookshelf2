# Publisher expansion pipeline: find, import, enrich, then a speed prompt

Owner request (Thai, 7 Dec 2026), summarised: add 35 publishers (the owner wrote 34; the list has 35 names). Opus finds every book of every
publisher; Sonnet adds them to the database and the website; then Opus finds covers, synopses and tags
for every book still missing them, and Haiku tags from the synopsis when no tag exists (one series can
have several tags). Last, Opus writes a prompt that uses the skills to make the site feel instant. Every
step shows on the progress side pane: which stage, which publisher, which series. Questions go to Opus;
only what truly needs the owner is left as a question while work moves on to something else.

The coordinator is the main Opus session. It starts the agents, answers their questions, reviews every
hand-off and keeps `.pipeline/status.json` current. Agents read this file first.

---

## 0. Hard rules (no agent may break these)

**Websites**
- Read `robots.txt` before the first request to any host and obey it, including `Crawl-delay`.
- At most 1 request per 3–4 s per host. Use a polite user agent: `BookShelfImporter/1.0 (catalog sync)`.
- Cache every response on disk (`scripts/.cache/<key>/`), so a re-run needs no network (`--offline`).
- Never use login walls, captcha or Cloudflare bypass, private APIs that need keys, or paid data.
- Never fetch `mp-static.se-ed.com`. Never use Naiin's search (disallowed by its robots.txt).
- If a site blocks or forbids crawling, stop on that host and raise a question. Do not work around it.

**Secrets and database**
- The publishable key is the only key allowed in env or `VITE_` variables. Never print, read aloud or
  copy `SUPABASE_SECRET_KEY` or `.env.local`. Scripts may load it with `loadEnv()`.
- Never run `supabase db push`.
  - Schema changes: `npx supabase db query --remote --yes -f <file>`, then
    `npx supabase migration repair --remote --status applied <version> --yes`.
  - Data-change SQL gets no repair.
  - Read-only checks use `--read-only`.
- **Every write to prod (import, cover, synopsis or tag update) needs the owner's explicit yes on the
  exact batch, after an Opus review of that batch.** Agents never write to prod on their own: they
  prepare the batch, the coordinator reviews it and leaves an owner question (see §5).
- RLS stays on everywhere; admin checks use `is_admin()`.

**Repository**
- Never `git stash`, `checkout`, `reset` or `clean`. Never commit or push: the coordinator does that,
  only when the owner asks.
- New scrapers go in `scripts/scrapers/<key>.mjs`; their output in `scripts/data/<key>.json`.
  Do not change other scrapers, other data files, `scripts/import/**` or `scripts/import.mjs`, except
  the one-line `PUBLISHERS` entry in `scripts/import/files.mjs` (Sonnet, stage 2).
- Drive C is nearly full. Keep caches on D (`scripts/.cache`). Delete nothing you did not create.

**Covers**
- No watermark, ever. No mock-ups, 3D renders, box shots or photos of the book; a flat front cover only.
- At least 300 px wide. Rehost on our storage (`scripts/rehost-covers.mjs`); never hot-link.

---

## 1. Progress files (what the side pane shows)

All under `D:\bookshelf\.pipeline\` (git-ignored). **One writer per file**, so nobody overwrites anyone.
Write each file whole: write `<name>.tmp`, then rename it over `<name>.json`.

| File | Writer | Shape |
| --- | --- | --- |
| `status.json` | coordinator | `{ updated, stage, stages: [{ id, name, state, done, total, note }] }` |
| `agents/<agent>.json` | that agent | `{ agent, model, stage, doing, publisher, series, done, total, updated, state }` |
| `publishers/<label>.json` (the owner's name, slugged: `ned`, `se-ed`, `belovedplus`; already created) | the agent that owns the publisher | `{ label, order, key, name, step, state, series, books, note, updated }`: keep `label` and `order`, fill `key` and `name` once identified |
| `questions/<id>.json` | the asker (answer: coordinator) | `{ id, for: "opus" \| "owner", from, publisher, text, options, state: "open" \| "answered", answer, asked, answered_at }` |

- `state` is one of `pending`, `running`, `waiting`, `blocked`, `done`, `skipped`.
- `doing` is a short English phrase, e.g. `Reading product pages`, `Writing scraper`, `Tagging synopses`.
- `series` is the series being worked on right now (its title as the publisher writes it).
- Update `agents/<agent>.json` at least every 30 s while working, and at every change of publisher or
  series. Scrapers do this themselves: pass `--status <agent>` and they write the file.
- Publisher `step` is one of: `identify`, `recon`, `scraper`, `crawling`, `data ready`, `dry run`,
  `review`, `awaiting owner`, `importing`, `imported`, `refresh existing`.
- Stage ids:
  1. Find catalogs
  2. Import to the site
  3. Covers, synopses, tags
  4. Speed prompt

---

## 2. Stage 1: find every book (Opus)

The 35 names, as the owner wrote them:
`13357, A-Plus, Animate JMA, BeLOVED+, Beyond, BLY, Boomtown, Burapat, CX, Clover Book, Dango, ELN,
Enter, FP, FL, G-plus, Hachi, JBook, JLN, King, Levon, Lily House, MH, NED, Negibose, Nida, Palo, Pento,
Punica, SE-ED, Salmon Book, SIC, Talent1, TKO, TMCX`

### 2a. Identify (one pass over all 34, fast)

For each name, find which Thai publisher (or imprint) it is.
- Record: official name in English as the publisher writes it, Thai name, parent company, and the
  official website and shop.
- Many are abbreviations or imprints; some may be imprints of a publisher we already have.

Already in the catalog (refresh them, do not add a duplicate publisher):
- Amarin, Animag, BiTOMO Manga, Bongkoch, Burapat, DEX, First Page Pro, Gift Book, Hongsamut, Jamsai,
  Luckpim, Phoenix Next, Satapornbooks, Siam Inter Comics, TAMA STUDIO, Vibulkij, Zenshu.
- Likely matches, to verify:
  - `Burapat` → Burapat (`burapat`);
  - `SIC` → Siam Inter Comics (`siaminter`);
  - `FP` → First Page Pro (`firstpagepro`)?
  - `JLN` → a Jamsai imprint?
- If a name is an imprint of an existing publisher, record that. The coordinator decides whether it
  becomes its own publisher or stays under the parent (default: own publisher row if the books carry
  the imprint's own logo and the imprint has its own shop or page; otherwise the parent).

If a name stays ambiguous after a real search, raise a `for: "owner"` question with the candidates
(name, site, sample titles) and move on to the next name.

Write `.pipeline/recon/<key>.json`:
- `key` (lowercase a–z0–9) and `names` (owner's label, English, Thai);
- `parent` and `existing_key` (or null), plus `sites` and the `catalog_source` chosen;
- `robots` (rules quoted, crawl delay) and `platform` (Shopify, WooCommerce, custom, …);
- `estimated_series` and `estimated_books`;
- `item_types` (manga, light_novel, novel, artbook, merchandise);
- `risks`, plus `verdict`: `scrape`, `refresh existing`, `ask owner` or `skip (reason)`.

Prefer, in order:
1. the publisher's own site or shop;
2. its official Shopee/LINE/Facebook catalog pages only where robots allows and no login is needed;
3. a retailer page that is allowed by robots and is not on the banned list.

### 2b. Collect (per publisher)

Write `scripts/scrapers/<key>.mjs` in the style of `scripts/scrapers/burapat.mjs`:
- disk cache; throttle ≥ 3 s per host; `--offline`, `--max N` and `--status <agent>`;
- resumable after a crash;
- warnings for every guess.

Output `scripts/data/<key>.json` in exactly the file shape read by `scripts/import/files.mjs`:
`{ publisher, key, source, generated_at, summary, warnings, series: [{ ref, title, original_title,
series_type, genres, books: [...], merchandise: [...] }] }`.
- Book fields as in `scripts/data/burapat.json`.
- Refs are stable: `<key>:<product id>[:<volume>]`.
- Only the publisher's own titles: no other publishers' books that a shop also sells.
- Keep `synopsis`, `genres`, `cover_url`, ISBN, price and dates whenever the source has them; stage 3
  depends on it.
- Group volumes into series as the existing scrapers do (same title stem, volume number parsed; special
  and limited editions as `edition_type`).
- Run `--max 20` first; check the 20 by hand; then the full crawl in the background.
- For an existing publisher (`refresh existing`), re-run its scraper or the network importer
  (`--dry-run`) and report only what is new.

**Hand-off to stage 2:** the publisher file goes to `step: "data ready"` with a summary:
- series, books, with cover, with synopsis, with genres;
- warnings count, and 10 sample rows checked against the live site.

The coordinator spot-checks before Sonnet starts.

Parallelism: up to 4 publishers at once (different hosts). Start with the biggest catalogs so the long
crawls run while the small ones are being written.

---

## 3. Stage 2: import to the site (Sonnet)

Per publisher in `data ready`:
1. Add the entry to `PUBLISHERS` in `scripts/import/files.mjs` (the name the owner sees on the site).
2. `node scripts/import.mjs --publisher=<key> --dry-run`, then read `scripts/.cache/<key>-preview.json`.
   - Fix the scraper (not the importer) for anything wrong: titles, volumes, editions, types, dropped rows.
   - Re-run until clean.
3. Check for duplicates against the live catalog (read-only): same ISBN or the same title and volume
   under another publisher. List them; do not merge on your own.
4. Hand the dry-run summary to the coordinator (`step: "review"`).
5. The coordinator reviews it and batches it into one owner question per few publishers:
   - "Import X, Y, Z: N series, M books, K covers?" with the numbers and samples.
   - Then `step: "awaiting owner"`. Work continues on other publishers.
6. After the owner's yes on that batch: run the real import (`--publisher=<key>`), then
   `node scripts/link-series.mjs` if new series need linking. Record counts, then `step: "imported"`.
7. Website:
   - The publisher list on the home page and the publisher filters come from the database: confirm
     each new publisher shows, its page lists its series, and search finds its titles.
   - Check on the dev server (`bookshelf-dev`, http://localhost:5173/) with a screenshot per batch.
   - If a page hard-codes publishers, update it and run the gates:
     `npx tsc -b`, `npm run test:releases`, `npm run build`, `npm run check:bundle`.

---

## 4. Stage 3: covers, synopses, tags for every book still missing them (Opus + Haiku)

Scope: the whole catalog after stage 2, not only new books.
- Count with a read-only query:
  - series and books with no cover;
  - series with no synopsis (series synopsis, or first volume's);
  - series with no genre.
- Write the counts to `status.json` as the stage totals.
- Work publisher by publisher, so the pane shows which publisher and series is in progress.

**Covers (Opus):**
- Use the official page first, then other allowed sources (see the rules in §0).
- Flat front cover, ≥ 300 px, no watermark (check every one; reject anything with a shop logo, price
  sticker, "sample" text or a frame).
- Collect into `.pipeline/enrich/covers-<key>.json` (`ref → source url`).
- Rehost with `scripts/rehost-covers.mjs`, then add to `scripts/cover-overrides.json`.

**Synopses (Opus):**
- Official publisher text first, in Thai.
- Strip shop notices, prices, shipping text and HTML.
- Never invent or translate a synopsis; if none exists, leave it empty and count it.
- File: `.pipeline/enrich/synopsis-<key>.json`.

**Tags (genres):**
1. If the source has genres, map them to our genre list (`public.genres`; read it at the start, names
   are English, e.g. Romance, Drama, Fantasy, Comedy, Slice of Life, Isekai, School, BL…). Keep the
   source's own labels in the file for review.
2. If there is no genre but there is a synopsis, Opus sends batches of up to 40 series to a Haiku agent.
   - Haiku gets `[{ ref, title, synopsis }]` and the allowed genre list.
   - Haiku returns `[{ ref, tags: [..], confidence: 0–1, note }]`, with 1–4 tags per series, as many
     as truly fit (romance + drama + school is fine).
   - Only names from the list. A tag that is missing from the list goes in `proposed_new` with a
     reason; it is never used directly.
3. Opus reviews every Haiku batch.
   - Accept confidence ≥ 0.7.
   - Re-check anything below that, plus a random 10% of the rest.
   - Decide on `proposed_new` tags. A new genre needs the owner's yes, because it adds a site-wide
     shelf.
4. If there is no genre and no synopsis, leave it untagged and count it.

File: `.pipeline/enrich/tags-<key>.json`.

**Applying:**
- Each enrich file becomes one data-change SQL file (series/book updates only, no schema change, no
  repair).
- It is written with a matching rollback file, reviewed by Opus, and batched into an owner question
  with counts and samples.
- Applied with `npx supabase db query --remote --yes -f <file>` only after the yes.

---

## 5. Questions

- An agent that is unsure writes `questions/<id>.json` with `for: "opus"` and keeps working on
  something else if it can. The coordinator answers in the same file (`state: "answered"`).
- Opus decides what Opus can decide: naming, grouping, edge cases, which source.
- `for: "owner"` only for:
  1. prod writes (every import or update batch);
  2. a name that stays ambiguous after a real search;
  3. a site that forbids crawling, or wants a login or payment;
  4. a new site-wide genre;
  5. anything that would delete or merge existing data.
- Owner questions are batched: give one clear question with options, numbers and samples. Then move on;
  never sit idle waiting.

---

## 6. Stage 4: the speed prompt (Opus)

After stage 3 is running (it does not have to be finished), Opus writes
`prompts/perceived-speed.prompt.md` for Sonnet. Goal: moving around the site never shows that a page
is loading.

The prompt must:
- Load the skills `vercel-react-best-practices`, `web-performance-optimization` and `emil-design-eng`
  (and `ui-ux-pro-max` for any visible change), and cite which rule each change follows.
- Start from measurements on the built site:
  - route chunk sizes, time from click to the new page drawn, network waterfalls per route;
  - `npm run check:bundle` (JS 231 KB gzip budget, CSS 14 KB).
- Cover at least:
  - route chunk preloading on intent (hover, focus, touch start, links in view);
  - TanStack Query `prefetchQuery` for the target page's first query on the same intents;
  - showing the old page until the new one is ready (`startTransition` navigation, `placeholderData`);
  - persisted query cache warm-up (the app already has `bookshelf-cache:v1`);
  - preloading the first visible covers of the next page;
  - no layout shift; skeletons only as a last resort;
  - optionally View Transitions for the page swap.
- Respect the existing behaviour:
  - scroll restoration (`useScrollRestoration`);
  - the side New book (initial-bundle size limits);
  - `CoverImage` priority;
  - reduced motion.
- Define done:
  - before/after numbers per route;
  - all gates pass;
  - checked on the dev server and on a `/bookshelf2/` preview build;
  - nothing pushed without the owner.

The coordinator shows the prompt to the owner before Sonnet implements it.

---

## 7. Done

- Stage 1:
  - every one of the 35 names has a recon file with a verdict;
  - every `scrape` or `refresh` publisher has a checked data file.
- Stage 2: every approved publisher is imported and visible on the site.
- Stage 3:
  - every series has been tried for a cover, synopsis and tags;
  - the rest are counted, with reasons.
- Stage 4: the prompt is written and shown to the owner.
- The side pane shows all four stages done, or which owner questions are still open.
