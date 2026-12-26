# `chat`: Booky

The Supabase Edge Function behind Book Shelf's chat assistant. The browser posts the conversation
(`ChatRequest`), the function answers with a stream of `ChatEvent`s (`text/event-stream`). The wire
contract is `src/types/chat.ts`; `../_shared/chat-contract.ts` is a byte-identical copy.

It only reads. Catalog lookups run through Supabase with the visitor's own token, so row level
security decides what "my shelf" shows; signed-out visitors see the public catalog.

Nothing here is deployed until you run the steps below.

## Going live

You need the Supabase CLI (`npm i -g supabase`, then `supabase login` and
`supabase link --project-ref <ref>`), and an Anthropic API key.

### 1. Apply the migration

`supabase/migrations/20261222000100_chat_usage.sql` creates the rate-limit table `chat_usage` and
the function `chat_take`. Without it every message is answered with "unavailable" (the function
fails closed, so nothing is spent on the model).

The simplest way: open the SQL Editor in the Supabase dashboard, paste the file, run it. It can be
run twice without harm.

`supabase db push` also works, but it applies **every** migration that is not yet applied. At the
time of writing `20261207000100_recommendations.sql` is not applied on the hosted project
(`get_recommendations` answers "function not found"), so `db push` would apply that one too.
Booky works either way: without `get_recommendations` it recommends by shared genres.

### 2. Set the secrets

```
supabase secrets set ANTHROPIC_API_KEY=sk-ant-...
supabase secrets set CHAT_SALT=<a long random string, for example the output of: openssl rand -hex 32>
supabase secrets set ALLOWED_ORIGINS=https://your-site.example
```

| Secret | Required | What it does |
| --- | --- | --- |
| `ANTHROPIC_API_KEY` | yes | The key the function calls Claude with. Server-side only. |
| `CHAT_SALT` | yes | Signed-out visitors are counted by a hash of their address plus this salt. Changing it resets their counters. |
| `ALLOWED_ORIGINS` | for production | Comma-separated origins that may call the function from a browser: scheme and host only, no path (for a site at `https://example.com/bookshelf2/` the origin is `https://example.com`). `http://localhost:5173`, `:4173` and `:4174` are always allowed. |
| `CHAT_MODEL` | no | Model id. Empty means `claude-haiku-5-5` (the cheapest). |
| `CHAT_EAGER_TOOL_INPUT` | no | Set to `0` only if the logs show Anthropic rejecting requests (see Troubleshooting). |

`SUPABASE_URL`, `SUPABASE_ANON_KEY` and `SUPABASE_SERVICE_ROLE_KEY` are provided by Supabase; do
not set them. The service role key is used for one thing: calling `chat_take`.

### 3. Deploy

```
supabase functions deploy chat --no-verify-jwt
```

`--no-verify-jwt` is needed: a signed-out visitor's request carries the publishable key, which is
not a JWT, and the gateway would turn it away before the function runs. The function checks a
signed-in visitor's token itself (through Supabase Auth) and treats anything it cannot verify as
signed out.

The deploy bundles `chat/` and `_shared/`. Dependencies are pinned in `deno.json`.

### 4. Check it

```
curl -N https://<ref>.supabase.co/functions/v1/chat \
  -H "apikey: <publishable key>" -H "Authorization: Bearer <publishable key>" \
  -H "Content-Type: application/json" \
  -d '{"turns":[{"role":"user","text":"Witch Watch ออกถึงเล่มไหนแล้ว"}],"page":{"path":"/"}}'
```

You should see `event: status`, `event: cards`, several `event: delta` and a final `event: done`.
Then open the site, press "Ask", and try the same question. The frontend needs no new variable: it
calls `${VITE_SUPABASE_URL}/functions/v1/chat`.

Logs: `supabase functions logs chat` (or Edge Functions > chat > Logs in the dashboard). Each reply
logs one line with the model, the number of tool rounds and token counts. No message text is logged.

## Switching the model

```
supabase secrets set CHAT_MODEL=claude-opus-5-5      # better answers, about 40x the price
supabase secrets unset CHAT_MODEL                     # back to claude-haiku-5-5
```

A secret change reaches the function without a redeploy; if the logs still show the old model
after a minute, deploy again.

Rough cost per reply (the system prompt and tool definitions are about 6,000 tokens and are
cached, so a busy hour is cheaper than a quiet one): a few US cents on `claude-opus-5-5`, well
under a tenth of a cent on `claude-haiku-5-5`. These are estimates from list prices, not
measurements; the `done` log lines carry the real token counts.

Whatever the model, the function sends `effort: low`, leaves thinking at the model's default, and
never sends `temperature`, a prefilled reply or a forced tool choice (current models reject them).
On every model except Claude Haiku it also turns on Anthropic's server-side refusal fallback
(`fallbacks: "default"`, beta `server-side-fallback-2026-07-01`): when the model's safety
classifier declines a harmless question by mistake, Anthropic retries it on another model in the
same call. To turn it off, remove the `betas` / `fallbacks` line in `core/providers/anthropic.ts`.

## Limits

- 60 messages an hour signed in, 15 signed out (`core/limits.ts`). Over the limit the visitor is
  told in how many minutes to try again.
- A request holds at most 20 turns, each visitor message at most 800 characters.
- At most 6 rounds of catalog lookups per reply; then Booky answers with what it has.
- `max_tokens` 4096 per model call.

`chat_usage` stores `user:<uid>` or `ip:<hash>`, the hour, and a count. No address and no text.
Rows older than two days are deleted by `chat_take` itself.

## What it can do

Nine tools, all reads (`core/tools.ts`): `search_catalog`, `get_series`, `get_book`,
`check_availability`, `recommend`, `new_releases`, `list_publishers`, `my_shelf`, `open_page`.
`open_page` can only produce the app's own pages (`core/routes.ts`): `/`, `/search`, `/new`,
`/series/:id`, `/book/:id`, `/merch/:id`, `/merchandise`, `/collection`, `/profile`, `/ask`. `/admin` and
external URLs are refused on the server.

The assistant's instructions and its guide to the site are in `core/systemPrompt.ts`. (`core/systemPromptLocal.ts` is the shorter copy the local model gets; keep the two in step.) When the UI
changes (a button is renamed, a page is added), update the "Site guide" there and deploy again.

Two things about the data that shape its answers today:

- Every series on the hosted catalog has the status "ongoing"; none is marked completed. Asked for
  finished series, Booky says the catalog cannot tell, and recommends without that filter.
- Recommendations are ordered by relevance first (shared genres, the same author, the site's own
  `get_recommendations` when it exists), then by a quality number built from catalog facts: special
  editions, merchandise, how long the series runs, and whether a volume came out in the last twelve
  months. The weights and the reasoning are in `core/recommendScore.ts`. The catalog has no ratings
  or sales figures, so Booky states the fact ("4 special editions") and never says
  "popular" or "best-selling".
- Many books on the hosted catalog have no publication date, so "still coming out" only shows for
  publishers that record dates.

### Readers' shelves (optional migration)

`supabase/migrations/20261222000200_series_popularity.sql` adds `series_popularity(ids)`: how many
readers have each series on their shelf (owned or wishlist). It returns counts only, and 0 for any
series with fewer than 5 readers, so a count never points at one person. When the function exists
Booky folds that count into quality with the largest weight and may say "on 12 readers'
shelves"; when it does not (today), it is skipped silently.

It is **not applied**. Applying it is the owner's call. It belongs with the two other migrations
that are waiting: `20261207000100_recommendations.sql` (the site's "Recommended for you" and
`get_recommendations`) and `20261222000100_chat_usage.sql` (the rate limit, required before the
function is deployed). Paste each file into the SQL Editor, or run `supabase db push` once to apply
all three. Nothing needs redeploying afterwards: the function looks for it on every request.

## Before the model speaks

`core/intent.ts` and `core/plan.ts` read the newest message first; the model explains what code found.

1. **Is the last answer being turned down?** ("ไม่ใช่", "เคยอ่านแล้ว", "not this one", mixed wording.)
   Decided by rules in code, which leave ordinary sentences with "ไม่ใช่" alone. The browser's marks
   (`rejected`) count as well.
2. **What must not come back**: everything in `rejected`; after a typed refusal also the newest six
   cards of `shown` per refusal in a row, and the titles named or linked in those replies. `recommend`
   and `find_by_description` leave them out. `search_catalog` and `check_availability` do not: a title
   asked for by name is always found.
3. **Search again** with the earlier wishes plus the new ones. Every second refusal in a row without a
   new clue gets one question instead of another list; it is composed in code, without the model.
4. **The model's reading** (a small JSON, `INTENT_SCHEMA`) is asked for only when the rules cannot read
   the wish, or for the English keywords of a described cover. It is checked against the visitor's own
   words. Late (12 s), failed or unusable: the reply goes on as if it had not been asked.

On Claude only refusals and answers to Booky's question are searched by code; first questions stay with
the model and its tools. The log gets `{at:"intent"}`, `{at:"routed"}` and `{at:"asked"}` lines with
numbers and tool names, never words of the visitor.

### The score on a card

`match` (0-100) says how well a pick fits this request: the request, the visitor's taste (kept on
their device, sent as ids, never put into the prompt), catalog details, not suggested before. It is not
a rating. A book found by its cover gets the share of the details given that its description has; one
found by its story gets no score, because there is nothing to count.

When `chat_feedback_adjustments` exists (`20261226000100_chat_feedback.sql`, **not applied** today) its
small number per series moves the catalog part up or down a little. Without the function it is skipped.

## Layout

```
chat/index.ts            Deno entry: CORS, who is asking, clients, streaming response
chat/deno.json           pinned imports (@anthropic-ai/sdk, @supabase/supabase-js)
chat/core/loop.ts        validate -> rate limit -> plan -> tool loop -> events
chat/core/intent.ts      what the message asks for, and whether it turns the last answer down
chat/core/plan.ts        what is searched before the model speaks, and what is left out
chat/core/tools.ts       tool definitions and handlers
chat/core/recommendScore.ts  the quality number behind recommend's order, and its weights
chat/core/provider.ts    the model interface the loop speaks
chat/core/providers/     anthropic.ts (Claude, used here), ollama.ts (a local model, see scripts/chat-local)
chat/core/systemPrompt.ts  the assistant's instructions and site guide
chat/core/supabaseDb.ts  the catalog reads, over a Supabase client
chat/core/routes.ts      pages open_page may produce
chat/core/validate.ts, sse.ts, limits.ts, util.ts, types.ts
_shared/chat-contract.ts copy of src/types/chat.ts
_shared/chat-refusal.ts reads "not this"; the browser imports the same file (src/lib/chatSession.ts)
```

`core/` has no Deno or Node globals, so the tests run it under Node.

## Tests

```
npm run test:chat                         # contract copy, typecheck, migration on PGlite, loop, handlers
CHAT_TEST_CATALOG=1 npm run test:chat     # also runs every tool against the hosted catalog (reads only)
ANTHROPIC_API_KEY=sk-ant-... npm run test:chat   # also sends three real questions (costs a few cents)
```

## Troubleshooting

Every failure reaches the visitor as "Booky cannot answer right now"; the log line says why.

| Log line | Meaning | Fix |
| --- | --- | --- |
| `"at":"config","missing":{...}` | A secret is not set. | Step 2. |
| `"at":"rate_limit","code":"PGRST202"` | `chat_take` does not exist. | Step 1. |
| `"at":"reply","error":"AuthenticationError","status":401` | The Anthropic key is wrong or revoked. | Set `ANTHROPIC_API_KEY` again. |
| `"at":"reply","error":"BadRequestError","status":400` | Anthropic rejected the request shape. | Set `CHAT_EAGER_TOOL_INPUT=0` and try again. If it persists, check that `CHAT_MODEL` is a real model id. |
| `"at":"reply","error":"RateLimitError","status":429` | The Anthropic account's own rate limit. | Wait, or raise the limit in the Anthropic console. |
| `"at":"reply","error":"DbError","code":"..."` | A catalog read failed. | The code is the Postgres / PostgREST error code. |
| The browser console shows a CORS error | The site's origin is not in `ALLOWED_ORIGINS`. | Step 2. |
| `401` before the function runs | Deployed without `--no-verify-jwt`. | Step 3. |
