# Prompt: give the Librarian's recommendations a quality signal, not only genre overlap

Follow-up to `prompts/chatbot.prompt.md`, `prompts/chatbot-local.prompt.md` and `prompts/chatbot-describe-history.prompt.md`; read them and `prompts/chatbot.progress.md` first. For: Claude Fable.

## Why

The owner asked where the recommendation scores come from. Today the answer is genre overlap only. `recommend` in `supabase/functions/chat/core/tools.ts` scores a series as:
- the number of the asked genres it shares,
- +3 for the same author as a liked title,
- plus the site's `get_recommendations`, which the hosted database does not have (`20261207000100_recommendations.sql` is not applied, PGRST202), so this part adds nothing today.

The catalog has no ratings, reviews or sales figures. Among series with the same genre count, order is whatever the database returns, so it is close to random. The owner said yes to adding a quality / popularity signal.

## What to build

### R1. Catalog signals (work today, no database change)

Public catalog data that hints a series matters. Compute per candidate series, ideally from data `seriesOverviews` already reads (add columns there only if they are cheap reads under the 3 s statement timeout):
- **Special editions:** how many special / limited / exclusive / boxset books the series has (`special_volume_count`). A publisher that makes several special editions expects the series to sell.
- **Merchandise:** how many merchandise items the series has.
- **Length:** regular volume count. A long run means it kept selling. Use a log curve so a 100-volume series does not swamp everything.
- **Still active:** a volume published, or announced, in the last 12 months.

Combine them into one `quality` number in [0, 1] (log-scaled, documented weights, kept in one small function with a comment explaining each weight). Then:
- **Relevance first.** Final score = relevance (genres, author, the site's recommendations) + a smaller quality term. Quality must break ties and reorder near-ties, never lift a series that matches fewer asked genres over one that matches more. Prove this with a unit test.
- **No preference given** (the visitor just says "แนะนำหน่อย"): order by quality, not by most recently added. Keep the at-most-two-per-publisher rule.
- **Reasons.** When quality decided a pick, the card's reason may say what is true, for example "มีฉบับพิเศษ 4 แบบ" / "4 special editions" or "ยังออกต่อเนื่อง, ล่าสุด ส.ค. 2569". Never "ดัง", "ขายดี", "popular", "best", or a rating. Update the tool description and both system prompts so the model does not claim popularity either (keep the 8B prompt no longer than it is now).

### R2. Readers' shelves (a migration, not applied)

The strongest signal is how many readers have a series on their shelf (`user_collections`, owned or want). RLS hides other users' rows from the chat, so this needs a database function.
- Write the migration `supabase/migrations/20261222000200_series_popularity.sql` (create the file only; never apply it):
  - `public.series_popularity(p_series_ids uuid[])` returns `(series_id uuid, readers int)`: the count of distinct users with any book or merchandise of the series as owned or want.
  - `security definer`, `stable`, `set search_path = ''`, at most 100 ids per call, execute granted to `anon` and `authenticated`.
  - **Privacy:** return counts only, and return 0 for any series with fewer than 5 readers, so a count can never point at one person. Say so in a comment.
  - It must be fast enough for the public role's 3 s statement timeout. Use the existing `user_collections_book_idx` / `_merch_idx` indexes; add one only if the plan needs it, and say why.
- In the chat, call it through a new `db.seriesPopularity(ids)`, softly: if the function is missing (PGRST202) or errors, skip it silently. When present, fold `readers` into `quality` (log-scaled, the largest weight, still under relevance).
- The reason may say "อยู่บนชั้นของผู้อ่าน 12 คน" / "on 12 readers' shelves" only when the count is shown.
- Add a short note to `supabase/functions/chat/README.md`: apply this migration together with `20261207000100_recommendations.sql` and `20261222000100_chat_usage.sql`; that is the owner's call.

### R3. Tests and measurement

- **Unit tests** in `supabase/tests/chat.mjs` (or a new `chat-recommend.mjs` added to `test:chat`), with fakes:
  - the quality function's range and monotonicity;
  - relevance beats quality (a 2-genre match outranks a 1-genre match with any quality);
  - quality breaks ties;
  - "no preference" orders by quality;
  - the popularity function missing, erroring, and present;
  - no forbidden words in reasons.
- **Against the hosted catalog (reads only):** for these asks, print the top 6 before and after the change, with each one's relevance, quality and reason, into `prompts/chatbot.recommend-before-after.md`:
  - "แนะนำนิยายรักโรแมนติกหน่อย"
  - "แนะนำมังงะแฟนตาซี"
  - "แนะนำอะไรก็ได้"
  - "อยากอ่านแนวคล้าย Frieren"
  Add a few lines of honest reading: did the order improve, and where does it still look wrong?
- **Local model:** run `npm run test:chat:local` on `qwen3:8b` once at the end and note any change in the recommendation questions.

## Ground rules

- **No commits, no push, no deploy.** Never apply a migration and never write to the hosted Supabase project. Reads with the publishable key are fine.
- **Do not revert or rewrite the owner's uncommitted changes.**
- **Files you own:**
  - `supabase/functions/chat/**`
  - the new migration file
  - `supabase/tests/chat*.mjs`
  - `package.json` scripts, only if you add a test file
  - the new before/after file
  - your section of the progress file

  Nothing under `src/`.
- **The local chat server and Ollama are running, and the owner may be chatting.**
  - Never stop either one.
  - Check `http://127.0.0.1:8787/health` before the local eval, and wait while it is answering.
  - The server only picks up code changes when it restarts. Say in your report that it needs a restart; do not restart it yourself.
- **Before you finish:** `npm run test:chat`, `npm run typecheck`, `npm run build` and `npm run check:bundle` must pass. If `test:chat` fails with "bad port", run it again: Windows sometimes hands Node a port it refuses.
- **Progress file:** keep `## Recommendation scoring (Claude Fable)` in `prompts/chatbot.progress.md` current. Place it before `## Review (Opus)`, re-read the file before each edit, and change only your section.

## Done means

- Recommendations carry a documented quality signal from catalog data.
- Relevance still decides first; a unit test proves it.
- The popularity migration is written and is used when it exists.
- The before/after file shows the four asks.
- All checks pass.
- Report: the files you changed, the weights and why, the before/after highlights, the test results, and what is open.
