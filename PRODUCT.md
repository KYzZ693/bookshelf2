# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Thai readers and collectors of manga and light novels. Most visit on a phone, and many browse in dark mode at night. They read titles in Thai, sometimes in Japanese romaji or English, often mixed in one title ("WITCH AND CAT แม่มดกับแมว"). Collectors care about volume numbers, special and limited editions, and which publisher released what.

Signed-in visitors also keep a personal shelf: what they own and what they want.

## Product Purpose

Book Shelf is a catalog of Thai-published manga, light novels, novels, art books and collectibles. A visitor looks up a series or a volume, sees every edition of it, and (signed in) marks what they own and what they want.

The two jobs, in order:

1. Find a specific series or volume fast: "witch watch 3", a Thai title, an author, a publisher. Or browse what is new, or what one publisher has.
2. Signed in: see your own shelf at a glance (owned and wishlist counts, then the shelf itself).

Success is a visitor who reaches the volume they meant in one search, and a collector who trusts the catalog enough to keep their shelf in it.

## Positioning

One catalog across about 40 Thai publishers, at volume and edition level, with search that understands mixed Thai and Latin titles, volume numbers and typos. Publisher sites each show only their own books; Book Shelf shows the whole Thai market side by side and tracks the reader's own copies against it.

## Operating Context

- Visitors come from a publisher announcement, a social post or memory of a title, and type it the way they remember it: partial, misspelled, Thai or romaji, often with a volume number.
- Browsing happens through genre shelves on the home page, "New this week", publisher pages and search filters.
- Collectors check the catalog against their physical shelves at home, often on a phone in one hand.
- Publishers release on a weekly rhythm; "what came out this week" is a recurring visit.

## Capabilities and Constraints

- Search by title, volume, creator (author, illustrator, translator) and publisher. Typo tolerant; shows "closest matches" when nothing matches exactly. Nothing is requested under two characters.
- Search results are grouped: authors and creators, publishers, series, merchandise. Filters: publisher, item type, genre, completion status, my collection (signed in), author, illustrator, translator. Values within a group are OR-ed, groups are AND-ed. Active filters show as removable chips.
- Recommendations while browsing search with no query: personal ("Recommended for you") when there is any signal, otherwise new releases grouped by publisher.
- Home page: greeting and owned/wishlist counts for signed-in visitors, genre shelves groupable by author, translator, publisher or illustrator, a "New this week" book at the screen edge.
- About 40 publishers today (Phoenix Next, Luckpim, Zenshu, Siam Inter Comics, Animag, DEX, First Page Pro, Bongkoch, Burapat, Vibulkij, SE-ED, Amarin, Jamsai and more), thousands of series. The list grows; any publisher surface must hold 60+ without becoming a wall.
- Stack: React 19, TypeScript, Vite, Tailwind v4, TanStack Query, Framer Motion, Supabase. Static SPA. Covers are served from Supabase Storage in fixed sizes.

## Brand Commitments

- Name: Book Shelf, with a DM Serif Display wordmark.
- Tone: a well-kept bookshop and a collector's catalog. Not a SaaS landing page, not a streaming app.
- The existing identity is kept in at least two of any set of redesign directions: warm paper ground, forest-green accent, ink text, serif display for titles and a sans for text. Tokens live in `src/index.css`.
- The app already speaks a physical-book language in places (a cloth-bound "New this week" book at the screen edge, books that open on the login screen).
- Copy is plain, sentence case, no hype. The owner reads Thai and English.

## Evidence on Hand

- Real cover images in Supabase Storage (`covers/flat/<id>-v1-320.webp`).
- Real publisher catalogs as JSON under `scripts/data/` (titles, volumes, editions, prices).
- Existing prototypes: `prototypes/new-week-book.html`, `prototypes/login-books.html`.
- No testimonials, user counts, press or ratings exist. Do not invent them.

## Product Principles

1. The search box is the front door. Every surface that has one makes it the first thing a hand or eye reaches.
2. Volume and edition are first-class facts, never fine print.
3. Every publisher is reachable, none is shouted. The publisher list grows, so its form must scale.
4. A collector's own shelf outranks the catalog's promotion once they are signed in.
5. Thai and Latin text are equals: both are set well, in the display face and in body text.

## Accessibility & Inclusion

- WCAG AA contrast in light and dark themes.
- Touch targets at least 44 px on phones; visible focus everywhere.
- `prefers-reduced-motion` respected.
- Thai script needs generous line height (it carries marks above and below the line).

## Assumed

Init ran with a simulated user (the brief in `prompts/hero-search-redesign.prompt.md`); nobody was available to answer. These points were not stated and were chosen as the sensible default:

- Platform is `web` (a responsive SPA; mobile web, not native).
- "Success" wording above (one search to the intended volume; trust to keep a shelf) is inferred from the stated jobs.
- The positioning line (whole Thai market side by side, at edition level) is inferred from the catalog's scope, not confirmed by the owner.
- Thai line-height needs are recorded as an accessibility requirement from the script itself, not from a user report.
- Build path for showcase surfaces is not recorded: there is no image generation in this session, so new work is code-first.
