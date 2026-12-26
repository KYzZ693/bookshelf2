# Prompt: let the Librarian find books from a description of the cover or story, and keep chat history

Follow-up to `prompts/chatbot.prompt.md` and `prompts/chatbot-local.prompt.md`; read both and `prompts/chatbot.progress.md` first. The Librarian runs locally: `npm run chat:local` (Node, `scripts/chat-local/`) on `qwen3:8b` in Ollama, started by `scripts/chat-local/start-ollama.ps1`, with the dev site pointed at it through `.env.development.local`. The Claude / Edge Function path must keep working and keep its tests green.

The owner's request, in Thai:

> บางที user มีคำถามเกี่ยวกับเนื้อเรื่อง หรือ ปก เช่น "ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ" อันนี้ผมหมายถึง LN คุณนางฟ้าข้างห้อง เล่ม 4 — ลอง prompt แล้วแก้ไขเพิ่มเติม แล้วก็เพิ่มประวัติแชทด้วย

So, two pieces of work:

- **Part D, describe-to-find (backend): Claude Fable.** A visitor who does not know the title describes the story, a character or the cover. The Librarian finds candidates and shows them as cards, so the visitor can recognise the cover.
- **Part H, chat history (frontend): Claude Sonnet.** Past conversations are kept and can be reopened.

The two parts touch separate files and run at the same time.

**Baseline (Opus, 2026-12-22).** The exact question above, sent to the local Librarian, took 40.5 s and called no tool. It told the visitor to search for "นิยายโรแมนติก ผู้หญิงบนโซฟา สีเหลือง" themselves. The book it should find is in the hosted catalog: the series `ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว` has COMIC and NOVEL volumes, and the target is the NOVEL (light novel) volume 4. Some books have a Thai synopsis, but no book has any description of its cover. The catalog holds 41,222 books: 4,032 light novel, 2,584 novel and 34,394 manga.

**Ground rules (unchanged).**
- No commits, no push, no deploy.
- Nothing is written to the hosted Supabase project: no migration applied, no rows written.
- No `ollama pull` or other downloads of software or models. The owner pulls models.
- Fetching the catalog's own cover images, to describe them, is allowed.
- Do not revert or rewrite the owner's uncommitted changes.
- Disk C: is nearly full: put every index, cache and image under `D:\bookshelf` (in a git-ignored folder).
- `npm run typecheck`, `npm run build`, `npm run check:bundle` and `npm run test:chat` must pass at the end.
- Keep your own section of `prompts/chatbot.progress.md` current: `## Describe-to-find (Claude Fable)` or `## Chat history (Claude Sonnet)`, placed before `## Review (Opus)`. Re-read the file before each edit and change only your section.

---

## Part D: describe-to-find (Claude Fable)

**Files you own:**
- `scripts/describe/**`: the new indexing scripts.
- `supabase/functions/chat/core/**`: the new tool, the prompt changes and the provider tweaks.
- `scripts/chat-local/**`
- `supabase/tests/chat*.mjs`
- `package.json` scripts
- `.gitignore`: only to ignore the new data folder.
- Your section of the progress file.

Nothing under `src/`.

### D1. A local description index

Build an index, kept on disk under `D:\bookshelf\.describe\` (git-ignored). The local server loads it at start.

- **What it holds:** one row per book, for light novels and novels first (about 6,600 books). Each row: book id, series id, title, volume, item type, edition, publisher, genres, the cleaned synopsis, the cover URL and a **cover description**.
- **Catalog data:** read from the hosted catalog through the publishable key (reads only, paged, gentle on the 3 s statement timeout).
- **Cover descriptions:** written by a local vision model through Ollama, from each book's cover image at its smallest stored size. The owner will pull `qwen2.5vl:3b` (about 3.2 GB). If it is not in `ollama list` when you get there, build and test everything with a stub, and say what is waiting.
- **Description format:** short, factual English, in a fixed shape, so text search works on it:
  - the people: count, apparent gender, hair colour and length, eye colour, clothing, pose and expression
  - objects and setting (sofa, classroom, sea, sword…)
  - the dominant colours
  - the style: illustration or photo
  - any large readable text

  Never guess the title or name a character.
- **Running it:** the pipeline is resumable (skip rows already done, append-only JSONL), shows progress and a time estimate, and can be stopped and restarted.
- **GPU sharing:** it runs one image at a time with a short context. It must not run while the chat server is answering: refuse to start if `/health` shows the chat server busy, or document how to stop the chat server first.
- **Manga:** do not run the full manga set (34k). Make it possible with a flag and estimate the time.
- **Sample first:** run the pipeline on a sample before anything else. The sample is every volume of the target series plus about 200 random light novels and novels. Report the seconds per cover and the estimated time for the full light-novel and novel set. Leave the full run to the owner as one command, to run overnight.
- **Embeddings:** for matching by meaning, the owner will pull `bge-m3` (multilingual, Thai included, about 1.2 GB). Embed the synopsis and the cover description per book.
  - Run the visitor's query embedding on the CPU (`num_gpu: 0`), so it never evicts `qwen3:8b` from the 6 GB card. Measure how long one query takes.
  - If `bge-m3` is not pulled, fall back to lexical search: BM25 over the English cover descriptions, and character n-grams over the Thai synopsis and titles. Keep that fallback either way.

### D2. The tool

- **`find_by_description`:** add it to the shared tool list.
  - Input: the visitor's description in their words, plus English keywords the model extracts for the cover (hair colour, objects, setting) and for the story, plus optional item type and genre.
  - It searches the index (embeddings and lexical, combined) and returns at most 6 candidates, at volume level, as cards. Each card's `subtitle` carries the short reason it matched, in the visitor's language: "ปก: ผู้หญิงผมบลอนด์นั่งบนโซฟา" or "เรื่องย่อ: …".
  - It says plainly when the index is not built, or covers only some types.
- **Where it is offered:** only when an index is loaded. The Edge Function has no index, so it does not offer the tool. Note as a follow-up that moving the index into the database (a migration, the owner's call) would give the hosted path the same ability.

### D3. Prompt changes (full and condensed prompts)

Teach the Librarian:

- **When to use it:** when the visitor describes a book instead of naming it (the story, a character, the art, the cover, "เล่มที่ปกเป็น…"), call `find_by_description`.
- **Using what it knows:** it may also use its own knowledge to think of likely titles, but only to search for them. Every candidate it names must come from a tool result.
- **Showing candidates:** show the candidates and ask the visitor to confirm which one, by its cover.
  - One clear match: say it is probably that one, and why.
  - Several: list them briefly.
  - None: say so, and ask one useful question (anime or novel? about when?).
- **Wording:** never claim certainty from a cover description.

While you are in the prompt, fix the weak spots from `prompts/chatbot.local-eval-8b.md` without making the prompt longer for the 8B:
- ครับ/ค่ะ keeps appearing.
- The recommendation text repeats every card.
- A misspelt title ("freiren") is not retried with another spelling.

The retry can live in code instead: when `check_availability` or `search_catalog` finds nothing, the tool can try the closest-match search itself and say so.

### D4. Test it

- **Eval questions:** add these to `supabase/tests/chat-local-eval.mjs`:
  - the owner's exact question: the pass is the NOVEL volume 4 card among the candidates, and the reply asks the visitor to confirm
  - a story-only description of the same series in Thai
  - an English cover description of a different book from the sample
  - a description that matches nothing
- **Measure:** run the full eval on `qwen3:8b` with the sample index, and record time and pass/fail per question in `prompts/chatbot.local-eval-describe.md`.
- **Unit tests:** cover the index loader, the ranking (the right book is top-3 for hand-written descriptions over a fixture), the tool output shape, and the fallback when the index or `bge-m3` is missing.

---

## Part H: chat history (Claude Sonnet)

**Files you own:**
- `src/components/chat/**`
- `src/lib/chatSession.ts`, `src/lib/chatStore.ts`, `src/lib/chatMock.ts`
- a new `src/lib/chatHistory.ts`
- Your section of the progress file.

No backend files. `src/types/chat.ts` does not change.

- **Storage:** past conversations are saved in `localStorage` on this device.
  - The key is per account: `librarian.history.v1.<user id or "guest">`, so two people sharing a browser while signed in do not see each other's chats. Signing out does not delete anything.
  - Each conversation stores: id, title (the first visitor message, trimmed to about 60 chars), created and updated times, the text turns, and, for each assistant turn, the cards and actions shown with it. Store the cards so the history shows the covers again.
  - At most 30 conversations; the oldest is dropped first. Each conversation holds at most 20 turns, as today. Guard against `localStorage` being full or unavailable: the chat still works, only unsaved.
  - The conversation in progress is part of history from its first message. It replaces today's sessionStorage copy, and survives reload as it does now.
- **UI:** use the `frontend-design` skill within the panel's existing look.
  - The header gets a "History" button (clock icon, 44 px target) beside "New conversation".
  - **List view:** History replaces the transcript with a list: title, relative time ("2 ชม.ที่แล้ว" / "2h ago", following the visitor's language), and the first card's cover thumbnail when there is one. Newest first, grouped "Today / Earlier" only if it reads better.
  - **Opening one:** tapping a row opens that conversation, with its cards. Typing continues it (its text turns are sent as today).
  - **Deleting:** each row can be deleted, with an undo toast or an inline confirm, not a modal. "Clear history" sits at the bottom, behind one confirm.
  - **Empty history:** one plain line.
  - **Leaving the list:** a back button, and Esc goes back from the list to the conversation.
  - **"New conversation":** keeps the current conversation in history and starts a fresh one.
- **Mobile:** the list fits the bottom sheet; the peek bar shows the current conversation.
- **Accessibility:** the list is a proper list, each row is one button with its time read out, focus moves to the list heading on open and back to the History button on close, and contrast is AA in light and dark.
- **The mock:** `?chatMock=1` still works, and history records mock conversations too.
- **Verify** in the built-in browser with the `bookshelf-dev` launch config. If that port is taken it moves to 5174; the local chat server already allows 5174.
  - Use both the mock and the real local server (`librarian-local` launch config, already running or start it).
  - Check: three conversations, reload, reopen the second, continue it, delete one, undo, clear all, signed-out vs signed-in keys, the mobile preset, dark and light.
  - Reset the viewport afterwards.

---

## Done means

**Part D:**
- the owner's question finds the NOVEL volume 4 among the candidates with the sample index
- the new eval file shows the numbers
- the full-index command and its estimated time are written for the owner
- tests pass

**Part H:**
- history works end to end with the mock and the real local server
- typecheck, build and the bundle budget pass (the history code belongs in the lazy panel chunk, not the initial bundle)

**Both:** report what you verified and how, and anything still open.
