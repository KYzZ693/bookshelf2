# Brief: "New this week" as a book at the edge of the screen

Implement this once the owner has approved the prototype. The design is `prototypes/new-week-book.html`. Open it in a browser, use the dev bar at the bottom to switch between states, and copy measurements, timings, copy and colours from it. Where this brief and the prototype disagree, this brief wins.

The owner's request, in Thai: ปรับในส่วนของ new ให้อยู่ด้านข้างของหน้าจอ เป็นเล่มหนังสือ เฉียงแล้วมีปลายเล่มอยู่ด้านขวาของจอ เมื่อกดแล้ว ให้เปิดมาเป็นหนังสือที่รวมหนังสือใหม่ในรายสัปดาห์นั้นๆเอาไว้ และจะเปลี่ยนทุกสัปดาห์ ถ้าไม่มีก็ให้แสดงเลยว่าไม่มี

In English: move "New" to the side of the screen as a tilted book whose end pokes in from the right edge. Clicking it opens a book holding that week's new books. It changes every week. If there are none, it says so plainly.

---

## 0. Decisions already made (do not reopen them)

1. **The book replaces three things:** the "New this week" nav item (desktop bar and phone bottom bar), the home page's first row (`HomeNewRow`), and the old weekly pop-up (`WeeklyAdditionsGate` / `WeeklyAdditionsDialog`). Keeping them would show the same content in up to four places, and the owner asked to *move* New. The old pop-up's job is taken over by the book itself, which opens on its own on the first visit of the week (§0.16, owner's request).
2. **The `/new` page stays**, at the same URL with the same features (past weeks, filters, deep links). The book links to it: "Open the full list" and "Earlier weeks" on the contents page and on the last page, plus "See last week" in the empty state.
3. **Where the book appears:** on every page inside `AppLayout` except `/new` (the page already shows everything), `/admin/*`, `/__admin-preview/*`, `/auth/callback` and `/reset-password`. It is also hidden in print.
4. **Everyone sees it**, signed in or not (`get_new_books` can be read by anonymous users). Only signed-in users get the "unseen" ribbon.
5. **The unseen indicator** is a small crimson ribbon bookmark hanging from the bottom of the book. It replaces the green dot on the old nav item and uses the same logic (`useUnseenNewBooks`). Opening the book on a week that has books marks them as seen (`markWeekSeen`), the same as opening `/new`.
6. **Which week:** always the current Bangkok calendar week (Monday to Sunday, `src/lib/week.ts`). An empty week shows the empty state. It never quietly swaps in last week, because the owner asked for an explicit "none".
7. **Desktop placement:** fixed to the right edge at `top: calc(54% - H/2)`, with about 24 px of the layout box in view. Because of the tilt and perspective, roughly 50 px is visible in practice. A `position: fixed; right: 0` element already sits left of a classic Windows scrollbar, so nothing extra is needed for the scrollbar.
8. **Phone placement (< 768 px):** a smaller book (92 × 136) at `top: calc(58% - H/2)`, about 27 px visible, which clears the bottom nav and the toasts (`bottom-20`). While the page scrolls, it tucks in to about 12 px and comes back 450 ms after scrolling stops. With reduced motion it does not tuck. There is no hover state on phones: a tap opens it.
9. **Paging:** 6 books a page (3 × 2) on every width. On desktop the book opens to a two-page spread and the pages turn like leaves. On phones it shows one page at a time and the content slides. You can turn pages with Previous/Next buttons under the book, ← → / PageUp / PageDown / Home / End, the page corners (desktop, mouse only), swiping (phones), or the contents list on the inside cover, which jumps to a publisher's page.
10. **Order and running heads:** books keep the database order, grouped by publisher (`toPublisherGroups`). Pages are packed continuously; a publisher does not start on a new page. Each page's running head names its publishers ("Luckpim", "Luckpim & Zenshu", "Luckpim, Zenshu and more").
11. **Cap:** at most 60 series (10 pages). When there are more, the last page says "and N more series in the full list" and links to `/new`.
12. **Contents page:** the inside of the front cover (endpaper plus a printed plate) shows the title, the week range, the number of books and publishers, and a table of contents (publisher, book count, dotted leader, page number). On phones it is the first page.
13. **The weekly change:** at Monday 00:00 Bangkok, and when the tab becomes visible again after a week boundary, last week's book slides out and this week's slides in. A book that is open at that moment keeps the week it was opened with until it is closed.
14. **Before `get_new_books` is on production** (migration `20261208000100` is not applied), `useNewBooksWeek` returns `null`. The book then becomes "Recently added": cover title "Recently added", band "16 series / newest first", pages filled from `useRecentSeries(16)`. No week is claimed. This is the same fallback `HomeNewRow` used.
15. **Clicking a book inside** closes the overlay at once (120 ms fade, no reverse animation) and navigates. Esc, ✕, clicking the backdrop and the system Back button close it with the full reverse animation.
16. **Owner's addition: the book opens on its own once a week, on the first visit of the week. Every other time it only sits at the side as designed.**
    - "First visit of the week" is per browser: the first page load in the current Bangkok week (Monday 00:00 to Sunday 23:59, `currentWeekStart()`) whose week has not been auto-opened yet. It is stored in `localStorage['bookshelf:newbook:auto']` as that week's Monday (`YYYY-MM-DD`). It applies to everyone, signed in or not.
    - **It opens only when the week has at least one book.** On an empty week (for example early Monday before the import), in the "Recently added" fallback (`null`), while loading or on an error, it does not open **and does not record the week**. The first visit after that week gets books opens it.
    - **Mark before showing.** Write the key the moment the auto-open starts, not on close, so a reload or a quick close never shows it twice. There is also a module flag, so at most one auto-open per page load.
    - **Timing.** Wait until the week's query has data, then 1200 ms after it is ready. Check again every 2 s for up to 60 s while the app is "busy", then give up for this load without recording, so it tries again next load. Busy means:
      - a hidden route (§0.3);
      - `document.hidden`;
      - `authModalStore.get().open`;
      - another `[aria-modal="true"]` is open.
      These are the same checks as the old `WeeklyAdditionsGate`; copy them.
    - **Never during an interaction.** If the user is typing in a field (`document.activeElement` is an input, textarea, select or contentEditable), wait for the next check.
    - **Opening.** It is the same flight as a click: from the side book, on its current pose, with the same animation and focus move (§3, §6). That way the user sees where the book lives. With reduced motion it fades. Closing returns it to the side, as usual.
    - **Seen state.** An auto-open counts as opening the book: `markWeekSeen` runs for signed-in users, so the ribbon clears.
    - **No motion at rest.** Apart from this once-a-week open, the book never opens on its own and has no idle motion (no wiggle or pulse). The count on the band and the ribbon are the only signals.
17. **Look:** a cloth-bound hardcover in the app's forest green (`#2f6e52 → #173d2c`) with gold-foil "New / this week", and a cream *obi* band (the paper band Thai and Japanese light novels and manga are sold in) showing the count. The spine and the page block are visible because the book is turned slightly. These colours are physical and stay the same in both themes. Only the paper, plate and endpaper follow the theme.

### Design rules that shaped this (from the skills)
- **emil-design-eng:** custom curves, `ease-out` (0.23, 1, 0.32, 1) for entering and hover, and OpenableBook's in-out curve for travel. Exits are faster than entries. Press feedback is `scale(0.97)`. Hover is gated behind `(hover: hover) and (pointer: fine)`. Interruptible CSS transitions are used, not keyframes. Only `transform` and `opacity` animate. The stagger is short and uneven. Keyboard page turns are shorter (420 ms) than pointer ones (700 ms). Reduced motion means opacity only.
- **ui-ux-pro-max:** modal dialog focus (focus moves in, Tab is trapped, Esc closes, focus returns to the opener), a visible focus ring on the trigger, WCAG 2.5.8 target size (the visible part is at least 24 px wide and 136 px tall; the page controls are 44 px), and focus that is never hidden behind sticky UI.
- **frontend-design:** spend boldness in one place (the book itself) and keep everything else quiet. Use real book typography (contents with dotted leaders, running heads, italic folios) instead of a generic card grid. Copy is plain and sentence case. The empty state gives a direction, not a mood.

---

## 1. Files

### Create
| File | What it is | In which bundle |
|---|---|---|
| `src/components/newbook/SideNewBook.tsx` | The trigger: the 3D book at the edge, its data, the ribbon, the scroll tuck, the weekly swap, opening and closing, and mounting the overlay. | initial (keep it at 3 KB gzip or less) |
| `src/components/newbook/BookCoverArt.tsx` | The cloth cover, foil title and obi band. Used by the trigger and by the overlay's front cover. Pure markup, no hooks. | initial (tiny) |
| `src/components/newbook/newBookChunk.ts` | Chunk loader, a copy of the `src/components/auth/loginChunk.ts` pattern: `loadNewWeekBook()` and `loadedNewWeekBook()`. | initial (tiny) |
| `src/components/newbook/NewWeekBook.tsx` | The open book: the flight, the cover swing, leaves and pages, the contents plate, the empty, loading, error and recent states, focus, keys and swipe. | **lazy** |
| `src/components/newbook/newWeekBook.css` | 3D and leaf CSS for the open book, imported only by `NewWeekBook.tsx`, so Vite emits it as lazy CSS. | **lazy** |
| `src/components/newbook/useWeeklyAutoOpen.ts` | The once-a-week auto-open on the first visit (§0.16): busy checks, timing, localStorage key. Calls the trigger's open path. | initial (tiny) |
| `src/hooks/useCurrentWeek.ts` | Returns `currentWeekStart()` and updates it at the Bangkok week boundary and on `visibilitychange`. | initial |
| `src/lib/newBook.ts` | Pure helpers with no React and no `@/` value imports (the tests run it in plain Node): `paginate`, `spreadCount`, `spreadOfPage`, `pageStatus`, `runningHead`, `tocFor`, `sideBookLabel`, `shouldAutoOpen`. | shared |

### Change
| File | Change |
|---|---|
| `src/components/layout/AppLayout.tsx` | Render `<SideNewBook />` right after `<Navbar />`, so it is the next Tab stop after the header. Remove the `WeeklyAdditionsGate` lazy import and its `<Suspense>` mount. |
| `src/components/layout/nav.ts` | Remove the `/new` entry. Keep `preloadNewPage` in `preload.ts` (the book's "Open the full list" link warms it on hover or focus). |
| `src/components/layout/Navbar.tsx`, `MobileNav.tsx` | Remove `useUnseenNewBooks` and the `item.to === '/new'` dot and sr-only text. The phone bar now has 4 items. |
| `src/pages/HomePage.tsx` | Remove `<HomeNewRow />` and its import. "Browse by genre" becomes the first section. Check that the spacing above it still matches the other sections. |
| `src/lib/week.ts` | Add `msUntilNextWeek(now?: Date): number` (ms until the next Monday 00:00 Bangkok, between 1 and 7 × 86 400 000). |
| `src/index.css` | Add about 40 lines of `.side-book*` rules for the trigger (3D faces, peek, tuck, swap, ribbon) inside `@layer components`, using the existing tokens. No new tokens. |
| `scripts/test-releases.mjs` | Tests for the new pure helpers (§8). |

### Delete
Before deleting, `grep` to prove each file has no other importers:
- `src/components/releases/HomeNewRow.tsx`
- `src/components/updates/WeeklyAdditionsGate.tsx`
- `src/components/updates/WeeklyAdditionsDialog.tsx`

Keep `PublisherRow`, `PublisherChips`, `ReleaseCard`, `ReleaseGrid` and `ReleaseSkeleton`: `/new` and search use them. Keep everything in `src/api/updates.ts`.

---

## 2. Data (reuse only, no new queries or RPCs)

- `const week = useCurrentWeek()`, then `const q = useNewBooksWeek(week)`. This is the same query key the `/new` page uses, so there is one request, and the persisted copy paints immediately.
- `const unseen = useUnseenNewBooks()` reuses the same cached query.
- `q.data === null` means the RPC is not deployed. Then use `useRecentSeries(16, true)` (enabled only in this case) and kind `'recent'`.
- Empty current week: `useNewBooksWeek(addWeeks(week, -1), { enabled: open && empty })` only for the "See last week · N books" link. Only show the count once it is known; until then the link reads "See last week".
- Groups: `toPublisherGroups(rows, { withDate: true })`. Books = `groups.reduce((n, g) => n + g.bookCount, 0)`. Publishers = `groups.length`.
- Items for the pages: flatten `groups` into `{ ...ReleaseItem, publisher: g.name }`, then `.slice(0, 60)`.
- Recent fallback items: map `RecentSeries` to `ReleaseItem` (`href: /series/${id}`, `bookId: null`, `volumeText` from `regular_volume_count`, e.g. "12 volumes", `dateText: null`, `newSeries: false`). Group by `publisher_name` for the running head.
- Marking seen: when the open book shows the current week with at least one row, and a user is signed in, call `markWeekSeen(queryClient, uid, rows)` once per open (use a ref to guard it).

### Model passed to the overlay (`src/lib/newBook.ts`)
```ts
export type BookItem = ReleaseItem & { publisher: string }
export interface BookPage { items: BookItem[]; runningHead: string }
export interface TocEntry { publisher: string; books: number; page: number } // page is 1-based
export type WeekBookModel =
  | { kind: 'loading'; weekStart: string }
  | { kind: 'error'; weekStart: string; message: string }
  | { kind: 'empty'; weekStart: string; lastWeekBooks: number | null }
  | { kind: 'week'; weekStart: string; books: number; publishers: number; pages: BookPage[]; toc: TocEntry[]; overflow: number }
  | { kind: 'recent'; pages: BookPage[]; toc: TocEntry[] }
```
**Snapshot rule:** while the overlay is open, the model is frozen at the first non-`loading` value it sees. After that point, neither a refetch nor the weekly change reshuffles an open book. While it is still `loading`, it follows the live query.

---

## 3. Components and props

### `SideNewBook` (no props)
- Returns `null` on the hidden routes (§0.3) and in print (`print:hidden`).
- Renders one `<button>`. The structure matches the prototype: `.side-book` (fixed, slides) > `.side-book-tilt` (lean, perspective 640px) > `.side-book-press` (press scale) > `.side-book-3d` (turn), with three faces: the front (`<BookCoverArt>`), the spine and the top (page block). The ribbon and the focus ring sit in the tilt layer.
- Sizes as CSS variables: desktop `--W: 132px; --H: 194px; --D: 18px`, layout box shifted by `translateX(calc(var(--W) - 24px))`. Phone `--W: 92px; --H: 136px; --D: 13px`, shift `calc(var(--W) - 10px)`. Right edge: `right: env(safe-area-inset-right, 0px)`.
- Transforms at rest: tilt `rotate(-7deg)` with origin `0 100%`, turn `rotateY(30deg) rotateX(-9deg)` with origin `0 50%`.
- Peek (hover on fine pointers, or `:focus-visible`): shift `calc(var(--W) - 88px)`, tilt `rotate(-3deg)`, turn `rotateY(16deg) rotateX(-5deg)`. Tailwind v4's `hover:` already applies only on hover-capable devices. For hand-written CSS, wrap it in `@media (hover: hover) and (pointer: fine)`.
- The scroll tuck on phones: a passive `scroll` listener on `window` toggles `data-tuck` on the button through a ref. Do not use React state for this (no re-render per scroll event).
- The weekly swap: keep `shownWeek` in state. When `useCurrentWeek()` changes while the book is closed, set `data-swap="out"` (slide to `translateX(calc(var(--W) + 24px))` in 220 ms), then after `transitionend` (or a 260 ms timeout fallback) set `shownWeek` and clear the attribute (slides back in 380 ms). If the book is open, defer this until it has closed. With reduced motion, swap with no animation.
- Open flow:
  1. On `pointerenter`, `focus` or `pointerdown`, call `loadNewWeekBook()` to warm the chunk.
  2. On click: if another `[aria-modal="true"]` is already open, do nothing. Otherwise measure the button (`getBoundingClientRect`, plus whether it is in the peek pose) and set `open`. If the chunk is not loaded yet, `await loadNewWeekBook()` first. The button gets `aria-busy="true"` while it waits, with no spinner (usually under 100 ms).
  3. Mount `<NewWeekBook>` in a portal to `document.body`. Hide the trigger (`visibility: hidden`) from the first frame of the flight until the overlay calls `onClosed`.
- **Weekly auto-open (§0.16):** `useWeeklyAutoOpen({ weekStart, rows, open })` lives in `src/components/newbook/useWeeklyAutoOpen.ts`. It is small and stays in the initial chunk: no framer-motion, and it does not import `NewWeekBook`. When it decides to open, it calls the same `openBook({ auto: true })` path as a click, which loads the chunk first (`loadNewWeekBook()`) and then measures the trigger. Keep the pure decision in `src/lib/newBook.ts`:

  ```ts
  shouldAutoOpen({ weekStart, stored, rowsCount, state, alreadyThisLoad }): boolean
  ```

  - `state` is one of `'ready' | 'loading' | 'error' | 'fallback'`.
  - It returns true only for `state === 'ready'`, `rowsCount > 0`, `stored !== weekStart` and `!alreadyThisLoad`.
  - Read and write `localStorage` inside try/catch. If storage is blocked, the module flag still limits it to once per load.
- `useOverlayHistory(open, finishClose, 'newBook')`: the Back button closes the book. UI close actions call the returned `closeViaHistory()`, as in `LoginBookAnimation`.
- Close the book without animation (call `onNavigate`) when `pathname` changes while it is open.

### `NewWeekBook` (lazy)
```ts
interface NewWeekBookProps {
  from: { left: number; top: number; width: number; height: number; peek: boolean } // trigger, measured at open
  model: WeekBookModel           // already snapshotted by the caller
  reduce: boolean                // useReducedMotion()
  onRequestClose: () => void     // ✕, Esc, backdrop: closeViaHistory
  onNavigate: () => void         // a link inside was followed: instant close
  onRetry: () => void            // error state: query.refetch()
  onClosed: () => void           // leave animation finished: show the trigger, focus it
}
```
- Geometry, the same as OpenableBook but leaving 56 px for the page controls:
  - Desktop: `pageH = min(h - 150, 660, ((w - 96) / 2) * 1.5)` and `pageW = pageH / 1.5`.
  - Phone: `pageW = min(w - 24, 440)`, `pageH = min(h - 140, pageW * 1.55)`, `top = max(64, …)`.
  - Use the `useViewport` approach from OpenableBook.
- The flight is a FLIP from the trigger. Start transform: `translate(cx-dx, cy-dy) scale(from.width/pageW) perspective(640/scale px) rotate(-7|-3deg) rotateY(30|16deg) rotateX(-9|-5deg)`. End transform: `translate(opened && !mobile ? pageW/2 : 0, 0) scale(1) perspective(2400px) rotate(0) rotateY(0) rotateX(0)`. Keep the function list identical at both ends so it interpolates numerically.
- Desktop leaves:
  - Content pages `C = [...bookPages, endPage]`. `L = ceil(C.length / 2)` leaves; leaf `i` has front `C[2i]` and back `C[2i+1]` (or blank endpaper). The base right page is endpaper. The cover's back is the contents plate. Spreads `= floor(C.length / 2) + 1`.
  - Z order: an unturned leaf is `rotateY(0) translateZ((L-i)*0.6px)`; a turned leaf is `rotateY(-180deg) translateZ(-(i+1)*0.6px)`. The closed cover is `translateZ(D/2 + (L+1)*0.6px)` and the open cover is `rotateY(-180deg) translateZ(-0.3px)`. Both ends must keep the same function list.
- Phones: one `.pg` element. Pages are `[contents, ...C]`. The cover swings to `-112deg` and fades (delay 450 ms). Once it settles, take the cover out of the 3D context (OpenableBook's `flat` trick, which fixes WebKit touch scrolling and hit-testing).
- Render images only for the visible spread and the next one. Other leaves render the page shell (paper, running head, folio) and are filled in when they come within one spread. Visible-spread covers are `eager`. Cards are `ReleaseCard` with `size="md"`, `sizes="(min-width: 768px) 120px, 104px"` and `onNavigate={onNavigate}`.
- Body scroll lock with scrollbar compensation: copy it from `WeeklyAdditionsDialog` (pad `body` by `innerWidth - clientWidth`).

---

## 4. Stacking (z-index)

| Layer | z | Notes |
|---|---|---|
| Page content, `/new` sticky chips | auto / 30 | The book is hidden on `/new` anyway. |
| **Side book (trigger)** | **35** | `fixed`. Above content, below the header and bottom nav (they never overlap it in position). QuickSearch and UserMenu dropdowns live inside the navbar's z-40 context, so they draw over it. |
| Navbar, MobileNav | 40 | unchanged |
| Skip link | 60 | unchanged |
| `Modal`, ConfirmationDialog | 70 | Cover the side book. |
| **Open new-week book** | **80** | The same layer as OpenableBook's reader and the login scene. They are never open together: the trigger refuses to open while any `[aria-modal="true"]` exists, and Esc handling defers to a modal on top (the check from `WeeklyAdditionsDialog`). |
| Toaster | 90 | Stays visible above the open book. |
| LoadingProgressBar | 100 | unchanged |

---

## 5. Accessibility

- **Trigger:** `<button type="button" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? dialogId : undefined}>`. Its accessible name comes from `sideBookLabel()`:
  - week: `New this week: 17 new books, 30 Nov – 6 Dec` (add `, including books you have not seen` when unseen)
  - empty: `New this week: no new books yet, 30 Nov – 6 Dec`
  - loading: `New this week, loading`. error: `New this week`. recent: `Recently added: 16 series`.
  - The cover art inside is `aria-hidden`.
- **Focus ring:** when `:focus-visible`, a 2 px `--accent` rounded ring around the visible part (drawn in the tilt layer), and the book takes the peek pose. The trigger is in the DOM right after `<Navbar />`.
- **Dialog:** `role="dialog" aria-modal="true" aria-labelledby={titleId} aria-describedby={descId}`. The title is the plate's `<h2 tabIndex={-1}>New this week</h2>` ("Recently added" in fallback). The description is the week range plus counts.
- **Focus in:** focus the title immediately on open (`preventScroll`), not after the animation, so screen readers start reading while the book flies. The title has no outline (it is not a control).
- **Focus trap:** a Tab / Shift+Tab loop over the focusable elements that are *not inside an `inert` subtree*. Every page face that is not visible gets `inert` (React 19 supports the boolean `inert` prop), so Tab only reaches what is on screen. Copy `trapTab` from `WeeklyAdditionsDialog` and add the inert filter.
- **Focus return:** after the leave animation, `onClosed` focuses the trigger (`preventScroll`). After `onNavigate`, do not refocus; the new page takes focus normally.
- **Keys:**
  - Esc closes (unless another modal is on top).
  - ← → / PageUp / PageDown turn pages; Home goes to the contents, End to the last page. Ignore these keys when the focus is in a text input.
  - Turns started from the keyboard use the 420 ms duration.
- **Page status:** `<span aria-live="polite">` under the book: `Page 1 of 4`, `Pages 2–3 of 4`; on phones `Contents` / `Page 2 of 4`.
- **Controls:**
  - The buttons have visible text "Previous" / "Next" on desktop and are icon-only with `aria-label` on phones. They are 44 px tall and `disabled` at the ends.
  - The page-corner hot zones are `aria-hidden` with `tabIndex={-1}` (the buttons already cover them).
  - Contents entries are buttons: `Luckpim, 8 books, page 1`.
  - Close: a 44 px button labelled `Close the book`.
- **Cards:** `ReleaseCard` already provides the accessible name (`releaseLabel`). Visible text inside is fine.
- **Ribbon:** decorative (`aria-hidden`). The meaning is carried in the trigger's label.
- **Colour and contrast:**
  - Obi text `#173d2c` on `#f4ecda` is about 11:1. The foil title is decorative; the name is in the label.
  - Page text uses `--ink` / `--muted` on the page colours, the same as OpenableBook (already checked to AA).

---

## 6. Motion

All values come from the prototype. The curves:
- `OUT = cubic-bezier(0.23, 1, 0.32, 1)`
- `INOUT = [0.645, 0.045, 0.355, 1]` (OpenableBook's `OPEN_EASE`)

Animate only transform and opacity, everywhere. No `transition: all`.

| Moment | What moves | Duration | Curve |
|---|---|---|---|
| Rest → peek (hover/focus) | translateX, rotate, rotateY/X | 260 ms | OUT |
| Peek → rest | same | 200 ms | OUT |
| Press | scale 0.97 | 140 ms | OUT |
| Phone scroll tuck / return | translateX | 180 ms / 200 ms | OUT |
| Weekly swap | out: translateX past the edge / in: back | 220 ms / 380 ms | OUT |
| Backdrop in | opacity 0 → 1 (solid `--bg`) | 180 ms | OUT |
| Flight to centre | the FLIP transform; spine and top faces fade (300 ms) | 560 ms | INOUT |
| Cover swing (starts at +520 ms) | rotateY 0 → −180° (phone −112° and fade, 300 ms, delay 450 ms) and the spread slides by pageW/2 | 950 ms (phone 800 ms) | INOUT |
| Cards appear (from +450 ms into the swing) | opacity 0 → 1, translateY 6 → 0, stagger 0 / 40 / 70 / 110 / 140 / 180 ms | 300 ms | OUT |
| Controls and ✕ in | opacity | 240 ms / 200 ms | OUT |
| Page turn (pointer) | leaf rotateY 0 ↔ −180° | 700 ms | INOUT |
| Page turn (keyboard) | same | 420 ms | INOUT |
| Phone page change | old: opacity 0 + translateX ∓24 px (120 ms), new: from ±24 px (220 ms) | — | OUT |
| Close | all turned leaves and the cover close (520 ms + 40 ms × leaf, cover 600 ms), spread recentres, then fly back to the trigger (450 ms) while the backdrop fades (350 ms) | ≈ 1 s total | INOUT |
| Following a link | whole overlay opacity → 0 | 120 ms | linear |

- **Reduced motion** (`useReducedMotion()`; `MotionConfig reducedMotion="user"` is already in `App.tsx`; mirror it in CSS with `motion-reduce:`):
  - no flight, swing, leaf turn, tuck or swap animation;
  - the overlay fades in already open (200 ms) and fades out (150 ms);
  - page turns are a 150 ms crossfade of the spread;
  - peek still changes the pose, but instantly;
  - shimmer skeletons are static (index.css already does this for `.skeleton`).
- `will-change: transform` only on the flying element, and only during the flight. Remove it afterwards.
- Interruptions: a close during the opening reverses from wherever it is (keep a generation counter like the prototype's `gen`). A second click while closing is ignored.

---

## 7. States and copy

| State | Closed book | Open book |
|---|---|---|
| Week with books | Band: big count + "new books / 30 Nov – 6 Dec". Ribbon if unseen. | Contents plate on the inside cover. Pages of 6. The last page: **"That's everything for this week"**, "17 books from 4 publishers. On Monday 7 Dec this book starts again with the new week.", button **Open the full list** (`/new`), link **Earlier weeks** (`/new?week=<prev>`), plus "and N more series in the full list" when capped. |
| Empty week | Band: **0** "new books / this week". No ribbon. | Plate: title, range, "No new books yet." Right page (phone: page 1): **"No new books this week"**, "Nothing has been added for 30 Nov – 6 Dec yet. Phoenix Next and Luckpim are checked every Monday morning, and other publishers appear when their release dates fall in the week.", button **See last week · 18 books** (`/new?week=<prev>`). No page controls. |
| Loading | Band: shimmer block instead of the number. | Plate and page skeletons (`.skeleton`), `aria-busy`. Usually never seen: the saved copy paints at once. |
| Error | Band without a number. | Plate: **"Couldn't load this week's books"**, `errorMessage(error)`, button **Try again** (`onRetry`). |
| Not deployed (`null`) | Cover "Recently added", band "16 series / newest first". | Recently added series, the same paging. End page: "That's the newest in the catalog." No week links. |

### First visit of the week (auto-open, §0.16)
| Situation | What happens |
|---|---|
| First load this week, the week has books | About 1.2 s after the data is ready, the book flies out of the side and opens on the contents. The week is recorded at once. |
| Any later load or navigation in the same week | Nothing opens. The book stays at the side. |
| First load this week, the week is still empty / fallback / error | Nothing opens and nothing is recorded. The book shows its "0" band at the side. |
| The tab stays open across Monday 00:00 | The side book swaps weeks (rollover below). It does not auto-open in that tab. The next page load in the new week opens it. |
| The user is on `/new`, an admin or auth page, has the login open, or is typing | Wait (re-check every 2 s, up to 60 s). It does not record while waiting. |

### Weekly rollover
- `msUntilNextWeek(now)` in `week.ts`: next Monday 00:00 Bangkok as UTC ms, minus `now`.
- `useCurrentWeek()`: one `setTimeout(msUntilNextWeek() + 1000)` that re-arms itself, plus a `visibilitychange` listener that re-reads `currentWeekStart()` (timers sleep in background tabs). No polling.
- The query key changes with the week, so the new week is fetched automatically. The old week's cache stays for `/new`.

---

## 8. Performance and budgets

- **Initial JS budget: 231 KB gzip** (`scripts/check-bundle.mjs`, measured 219.6 KB). The trigger, `BookCoverArt`, `newBookChunk` and `useCurrentWeek` together should add at most about 3 KB gzip. Removing `HomeNewRow` and `WeeklyAdditionsGate` from the initial path should more than pay for that. The trigger uses CSS transitions, not framer-motion.
- **Initial CSS budget: 14 KB gzip**, measured 13.1, so there is little headroom. Keep the `.side-book*` rules short. All open-book CSS goes in `newWeekBook.css` (lazy).
- **The open book is a lazy chunk** (`import('./NewWeekBook')` through `newBookChunk.ts`), warmed on intent. The lazy chunk limit is 60 KB gzip; expect about 10 KB. Never import it statically from `SideNewBook`.
- No new network requests: the same query as `/new`, and the last-week count only while the empty state is open.
- Only the visible spread and the next one render `<img>` elements.
- Scroll tuck: one passive listener and a ref attribute toggle. No React state, no layout reads.
- Exactly one layout read at open (trigger rect) and one at close. Nothing is measured during animations.

---

## 9. Tests and verification

### Unit tests (add to `scripts/test-releases.mjs`, run with `npm run test:releases`)
- `msUntilNextWeek`:
  - Sunday 6 Dec 23:59:00 Bangkok (`2026-12-06T16:59:00Z`) → 60 000.
  - Monday 7 Dec 00:00:00 Bangkok (`2026-12-06T17:00:00Z`) → 7 days.
  - Friday 4 Dec 12:00 Bangkok → 2.5 days.
- `paginate(items, 6)`: 0 → 0 pages, 6 → 1, 7 → 2, 60 cap.
- `spreadCount` / `spreadOfPage`: C.length 1 → 1 spread. 4 → 3 spreads. Page 1 → spread 0, pages 2 and 3 → 1, page 4 → 2.
- `pageStatus`: "Page 1 of 4", "Pages 2–3 of 4", "Page 4 of 4"; phone "Contents", "Page 2 of 4".
- `runningHead`: one publisher, two (`&`), three or more (`, … and more`).
- `tocFor`: first page of each publisher, with book counts.
- `sideBookLabel`: all five states, plus the unseen suffix.
- `shouldAutoOpen`:
  - true: ready, 5 rows, stored = last week.
  - false: stored = this week.
  - false: 0 rows (empty week).
  - false: fallback.
  - false: loading.
  - false: error.
  - false: `alreadyThisLoad`.
  - true: stored = null (first ever visit).

### Build gates (all must pass)
`npm run typecheck`, `npm run test:releases`, `npm run build`, `npm run check:bundle`.

### Manual checks (`npm run dev`)
1. Desktop, light and dark: the book leans in at the right edge, about 50 px visible, the count readable, left of the Windows scrollbar. Hover and Tab both peek, and Tab reaches it right after the header.
2. Open with the mouse, Enter and Space. The flight starts exactly at the book. The cover swings. Cards fade in. Focus is on the title. Tab stays inside and only reaches visible pages.
3. Turn pages with the buttons, ← →, Home/End, the corners and the contents entries. A screen reader (NVDA) announces the page status.
4. Close with Esc, ✕, the backdrop and Back. Focus returns to the book. There is no page jump when the scroll lock is released.
5. Click a book inside: the overlay fades quickly, the book or series page opens, and Back goes to the previous page (not to the overlay).
6. Phone width (DevTools 390 × 844): the book sits above the bottom nav, tucks in while scrolling, one tap opens it, one page at a time, swiping turns pages, and the controls clear the home indicator (`safe-bottom`).
7. Reduced motion (DevTools → Rendering → prefers-reduced-motion): only fades, nothing travels or rotates.
8. Empty week: with React Query DevTools or a temporary `queryClient.setQueryData(qk.newBooks(week), [])`, the band shows 0 and the book says "No new books this week". Remove any temporary code.
9. Not deployed: `setQueryData(qk.newBooks(week), null)` shows the "Recently added" book.
10. Rollover: in the console, override `Date` (or temporarily pass `now` to `useCurrentWeek`) to Sunday 23:59:50 Bangkok. Within about 11 s the book swaps and the band shows the new week. An open book keeps its week until closed.
11. Not shown on `/new`, `/admin`, `/auth/callback` or `/reset-password`. Shown on home, search, series, book, merch, collection and profile.
12. On a book page, open OpenableBook's reader: the side book is under it and cannot be focused. Close it, and the side book still works. The login scene behaves the same way.
13. A toast (for example, add to collection) appears above the open book.
14. The old weekly pop-up dialog never appears any more. The phone bar has 4 items, and the desktop nav has no "New this week".
15. Auto-open:
    1. Clear `localStorage['bookshelf:newbook:auto']` and reload. About 1.2 s after the covers are ready, the book flies out of the side and opens. Its focus is on the title.
    2. Close it and reload: it does not open again.
    3. Navigate between pages: it does not open again.
    4. Set the key to last week's Monday and reload: it opens once.
    5. Empty week (setQueryData to `[]`) with the key cleared: it does not open, and the key stays unset.
    6. With the key cleared, load `/new` directly: it does not open there, then opens after you go to Home.
    7. With the key cleared, focus the search box quickly while loading: it waits until you leave the field.
    8. Reduced motion: it opens with a fade.

---

## 10. Do not

- Do not apply migrations, touch `supabase/` or production data, or change `get_new_books` / `user_digest_state`.
- Do not remove the `/new` route or page, `useNewBooksWeek`, `markWeekSeen` or `useUnseenNewBooks`.
- Do not add a new query, RPC, polling interval or `refetchInterval`.
- Do not animate `width`, `height`, `top`, `left`, `margin`, `box-shadow` or `filter`. Do not use framer-motion `layout` / `layoutId` for the flight. Do not use `transition: all`.
- Do not import `NewWeekBook` (or its CSS) statically, and do not raise any number in `scripts/check-bundle.mjs`.
- Do not auto-open the book except the once-a-week first visit (§0.16). Do not add idle or attention animations, and do not bring back the old pop-up dialog.
- Do not make the trigger's hit area larger than its visible part. On phones it must not catch taps meant for the content next to it.
- Do not show last week's books in place of an empty week. The empty state must say there are none.
- Do not refactor `OpenableBook.tsx` or `LoginBookAnimation.tsx` in this change. Copy their patterns instead (a shared hook can come later).
- Do not use emoji, ALL-CAPS labels or new colour tokens. Use the tokens in `src/index.css` and the fixed book colours above.
- Do not commit, push or deploy unless the owner asks.
