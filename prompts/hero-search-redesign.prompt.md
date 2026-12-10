# Prompt: redesign the home hero and the search page (with Impeccable)

You are working on Book Shelf, the repository at `D:\bookshelf`: a catalog of Thai-published manga, light novels, novels, art books and collectibles. Visitors look up a series or volume, see every edition, and (signed in) mark what they own and what they want. It is built with React 19, TypeScript, Vite, Tailwind v4, TanStack Query, Framer Motion and Supabase.

The owner's request, in Thai: สร้าง prompt ให้ opus ใช้ impeccable ในการ design ui ของหน้า search และส่วน Hero section ส่วนนี้ใหม่ เมื่อสร้างเสร็จ ให้ opus ออกแบบมาให้ผมแล้วผมจะตัดสินใจ

In English: redesign the UI of the search page and of the home page's hero section, using Impeccable. Show the owner designs; the owner decides which one is built.

**This task produces designs to choose from, not production code.** Do not edit anything under `src/`, do not commit, do not push, do not touch the database. The owner picks a direction; implementing it is a later task.

---

## 1. Load Impeccable first

1. Invoke the `impeccable` skill and follow its Setup exactly. Run `C:\Users\Ohm\.claude\skills\impeccable\scripts\impeccable.cmd context --target src/pages/HomePage.tsx` once, from `D:\bookshelf`.
2. It will report that there is no `PRODUCT.md` and that a redesign needs `init` first. Run `init` with a **simulated user**: answer its questions from section 2 of this brief, not by asking anyone. Nobody is available to answer questions during this task. Write `PRODUCT.md` at the repository root. Where this brief has no answer, pick the sensible one and list it under "Assumed" in `PRODUCT.md`.
3. Then follow `reference/new-work.md` (and `new-work-world.md` only for the direction that changes the visual world, see section 4). Read `reference/craft-floor.md` right before you write any markup.
4. Do **not** write or replace `DESIGN.md` yet. That happens after the owner chooses.

Also use `emil-design-eng` for motion and interaction details, and finish with a `web-design-guidelines` pass over the prototype.

## 2. Product truth (the answers for `init`)

- **Who:** Thai readers and collectors of manga and light novels, mostly on phones, many browsing in dark mode at night. Titles are often Thai, sometimes Japanese romaji or English. Collectors care about volume numbers, special editions, and which publisher released what.
- **The job:** find a specific series or volume fast ("witch watch 3", a Thai title, an author, a publisher), or browse what is new or what a publisher has. Second job, signed in: see your own shelf at a glance.
- **Scale:** about 40 Thai publishers (Phoenix Next, Luckpim, Zenshu, Siam Inter Comics, Animag, DEX, First Page Pro, Bongkoch, Burapat, Vibulkij, SE-ED, Amarin, Jamsai and more), thousands of series. The publisher list grows; any design must hold 60+ publishers without becoming a wall of links.
- **Tone:** a well-kept bookshop and a collector's catalog. Warm paper, real book typography, forest green. Not a SaaS landing page, not a streaming app.
- **Existing identity (keep it in at least two directions):** warm paper `#f7f5f0` / dark `#141311`, forest-green accent `#2d6a4f` / dark `#5fb38a`, ink `#1a1814` / `#ede9e1`. DM Serif Display + Noto Serif Thai for display, Noto Sans + Noto Sans Thai for text. All tokens are in `src/index.css`; read them there. Other recent features already use a physical-book language (a cloth-bound "New this week" book at the screen edge, books that open on the login screen): see `prototypes/new-week-book.html` and `prototypes/login-books.html`.
- **Mode:** the search page is **Operate**. The home hero is Operate with a little Persuade for signed-out visitors (it is the front door). Spend boldness in the hero, precision on the search page.

## 3. What exists now (read these, treat them as evidence)

| Piece | File |
| --- | --- |
| Home hero: `Intro` (title or greeting, one line of stats, search form with a Search button) and `Publishers` (every publisher as an inline link) | `src/pages/HomePage.tsx` |
| Search page: title + subtitle, sticky `SearchBar` with a filter toggle, removable filter chips, filter panel (inline on desktop, bottom sheet on phones), recommendations while browsing, results grouped as Authors & creators / Publishers / Series / Merchandise, empty and error states | `src/pages/SearchPage.tsx`, `src/components/search/*` |
| Navbar search (shown on large screens on every page except `/search`, so the home page currently has **two** search boxes) | `src/components/layout/Navbar.tsx`, `QuickSearch.tsx` |
| Cards used in results | `src/components/search/SeriesResultCard.tsx`, `src/components/cards/BookCard.tsx` |

Problems the owner's screenshot shows (dark mode, signed out, desktop):
- The hero is a generic heading + paragraph + input + button. Nothing says "books" except the words.
- The 40 publishers are three lines of equal-weight links: a wall nobody scans. It pushes the shelves down.
- A separate Search button next to an input that already submits on Enter.
- The search page repeats the same heading-subtitle-input pattern, so home and search feel like the same screen twice.

Everything the current UI *does* must survive in every direction: search by title/volume/creator/publisher, typo tolerance message, the greeting and owned/wishlist counts for signed-in users, a path into every publisher, the filter toggle with its active count, removable chips, recommendations while browsing, the result count line, "showing closest matches", the "keep typing" state under 2 characters, empty and error states.

## 4. The deliverable: three directions in one prototype

Build **`prototypes/hero-search.html`**: one self-contained HTML file (inline CSS and JS, Google Fonts allowed, no build step), in the same spirit as the two existing prototypes.

**Three directions, clearly different, each a full answer for both surfaces (hero + search page):**

- **A. Refine.** Keep the current identity and structure; fix hierarchy, density, the publisher wall and the duplicate search. The safe choice, done excellently.
- **B. Bookshop.** Same tokens, but the physical-book language the app already uses elsewhere (spines, shelves, obi bands, catalogue cards, running heads) becomes the hero's main idea. The search page borrows only quiet details from it.
- **C. Your own.** The direction you believe is best after going through `new-work`. It may change the visual world (then follow `new-work-world.md`). Say in one line why it beats A and B.

**Dev bar (fixed at the bottom, hidden in print)** with toggles for:
- Direction: A / B / C
- Surface: Home hero / Search page
- Theme: light / dark (default dark, matching the owner's screenshot)
- Width: desktop / phone (render the phone view in a 390 px frame)
- State:
  - Home: signed out, signed in with a shelf, signed in with an empty shelf
  - Search: browsing (no query), typing (1 character), results, results with filters active, no results, error

**Content:** realistic. Use the real publisher names from section 2 (at least 40, including the long ones like "Siam Inter Comics" and "SALMON BOOKS"). Real covers load from `https://uoulaphnxoxppxeydzrd.supabase.co/storage/v1/object/public/covers/flat/<id>-v1-320.webp`; working ids are in `prototypes/new-week-book.html` (the `REAL` list and `ZENSHU`). Include at least two Thai titles so Thai type is tested in the display face. Interactions that matter must work in the prototype: typing in the search box switches states, the filter toggle opens the panel or sheet, chips remove, the publisher control (whatever form it takes) opens and is keyboard-usable.

**At the top of each direction**, a small dismissible note (part of the prototype chrome, not the design): its name, its idea in one sentence, and what it costs to build (which files change, anything new such as a new component or data call). The owner reads Thai and English; write these notes in plain English, short sentences.

## 5. Rules

- Follow `craft-floor.md`. No gradient-text headings, no glassmorphism cards, no decorative blobs, no icon-in-a-circle feature rows, no centred SaaS hero.
- Touch targets at least 44 px on phones; visible focus everywhere; WCAG AA contrast in both themes (check, don't guess); `prefers-reduced-motion` respected.
- Motion: custom ease-out `cubic-bezier(0.23, 1, 0.32, 1)` for entering and hover, only `transform` and `opacity`, exits faster than entries, hover gated behind `(hover: hover) and (pointer: fine)`.
- The first shelf of covers on the home page must still start within the first screen on a 1440 × 900 desktop and be close on a phone. Show the start of the "Browse by genre" area under the hero so this is visible.
- Copy is plain, sentence case, no hype.

## 6. Check before you finish

1. Look at every direction × surface × theme × width at the size it ships, and fix what you see before you look again (batch the fixes). Use the browser pane or `impeccable shot`.
2. Run `C:\Users\Ohm\.claude\skills\impeccable\scripts\impeccable.cmd detect --json prototypes/hero-search.html` once and fix real findings.
3. No console errors.

## 7. Report

End with a short report: the path of the prototype, one paragraph per direction (idea, strongest point, main risk), your recommendation and why, and anything you assumed. Do not start implementing.
