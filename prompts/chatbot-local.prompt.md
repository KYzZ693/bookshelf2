# Prompt: run the Librarian on a local model (Ollama), shareable from the owner's laptop

Follow-up to `prompts/chatbot.prompt.md` (read it again, and `prompts/chatbot.progress.md`). Parts A and B are built. The owner decided, in Thai: ใช้ local AI บนเครื่องผมแทน และอยากให้คนอื่นใช้ได้ด้วย โดยเปิดคอมผมไว้เป็น server เอาแบบ local อย่างเดียวก่อน ถ้าไม่ work ค่อยทำแบบผสม (local + Haiku).

So: the Librarian's model runs in Ollama on the owner's laptop, a small Node server on the same laptop runs the existing core, and a tunnel (Tailscale Funnel) lets visitors of the live site reach that server. No hosted model, no cost. The Claude path stays in the code untouched, because the hybrid (local first, Haiku when the laptop is off) may come next.

**The machine:** Windows 11, i5-13420H, 16 GB RAM, RTX 4050 Laptop with 6 GB VRAM, Node v24. Ollama is being installed by the owner (`winget install Ollama.Ollama`, 0.40.x). Candidate models are pulled by the owner, not by you: `qwen3:4b` and `qwen3:8b`. If `ollama list` does not show them yet, build and unit-test everything first and leave the live comparison until they are there; say so in the progress file.

**Ground rules (unchanged):** no commits, no push, no deploy, nothing written to the hosted Supabase project, no downloads (no `ollama pull`, no installing Tailscale or anything else), no scheduled tasks or other persistent system configuration (document those steps for the owner instead). Do not revert or rewrite the owner's uncommitted changes. `npm run typecheck`, `npm run build`, `npm run check:bundle` and `npm run test:chat` must pass at the end. Keep the new `Local` section of `prompts/chatbot.progress.md` current.

## L1. A provider seam in core

- Add a small model-provider interface to `supabase/functions/chat/core/` so the tool loop does not depend on Anthropic types: one streamed model turn in (system, turns, tools in a neutral shape), text deltas and complete tool calls out, plus a stop reason. The Anthropic provider keeps today's behaviour exactly (same request body, same tests passing). Keep tool definitions, handlers, routes, validation, SSE and the system prompt shared.
- `core/providers/ollama.ts`: Ollama's native `POST /api/chat` with `stream: true` and `tools`, via `fetch` (no new dependency). Base URL from `OLLAMA_URL`, default `http://127.0.0.1:11434`. Turn thinking off for Qwen3 (`think: false`) unless measurement shows tool choice is clearly better with it. Set `options.num_ctx` explicitly (Ollama's default context is too small for our system prompt plus tools): measure what fits in 6 GB VRAM with each model and choose the largest that keeps the model fully on the GPU; record the numbers.
- Small models break rules that Claude keeps. Validate tool-call arguments against each tool's schema before running (already the case), return a clear error to the model on bad arguments, and keep the six-round cap. If a model writes a tool call as text instead of a real call, treat it as a failed round, not as reply text.
- If the full system prompt is too long for a small model to follow, add a condensed variant (`core/systemPromptLocal.ts`) with the same rules in fewer words, chosen by provider. Do not weaken the truth rules or the route allow-list.

## L2. The local server

`npm run chat:local` starts `scripts/chat-local/server.mjs` (Node, no framework), which imports core directly (Node runs `.ts` with type stripping, as the tests do):

- Listens on `127.0.0.1` only (port `CHAT_LOCAL_PORT`, default 8787). The tunnel connects to it locally. Ollama stays on localhost and is never exposed; say so in the README in bold.
- `POST /chat` speaks the same contract (`ChatRequest` in, `text/event-stream` of `ChatEvent` out), `OPTIONS` for CORS, `GET /health` (model name, whether Ollama answers, queue length; no secrets).
- CORS: only origins in `CHAT_ALLOWED_ORIGINS`, default `https://kyzz693.github.io` plus `http://localhost:5173`, `:4173`, `:4174`.
- Catalog reads through supabase-js with the publishable key from `.env` / `.env.local`; a visitor's `Authorization: Bearer <jwt>` is verified with `auth.getUser` and used for their own reads, as the Edge Function does.
- Rate limit in memory: 60 messages an hour per signed-in user, 15 per visitor address. Take the address from the tunnel's forwarding header only when the TCP peer is 127.0.0.1; document which header Tailscale Funnel sets and check it in the code.
- A queue: the GPU answers one reply at a time (`CHAT_LOCAL_CONCURRENCY`, default 1). A waiting visitor gets a `status` event ("รอคิวอยู่ อีก N คน" / "Waiting in line, N ahead"); at more than `CHAT_LOCAL_QUEUE_MAX` (default 6) waiting, answer `error` `unavailable` with a "busy, try again in a minute" message. Cancel the model request when the visitor disconnects.
- Limits from the contract still apply (20 turns, 800 chars). A whole reply times out after 90 s with a polite `error`.
- No message text in logs.

## L3. The frontend switch

The only change in `src/`: `src/api/chat.ts` posts to `import.meta.env.VITE_CHAT_URL` when it is set (a full URL ending in `/chat`), otherwise to the Edge Function as today. Same headers. Declare it in `src/vite-env.d.ts` and document it in `.env.example`. It is baked in at build time, so the live site needs a rebuild with it set; find out how this repo is built and deployed to GitHub Pages and write the exact steps.

## L4. Measure and choose

`npm run test:chat:local` (skips cleanly when Ollama or the models are missing) runs real questions through the local server against the hosted catalog, for each pulled model: a Thai recommendation, "Witch Watch ออกถึงเล่มไหนแล้ว", "เล่มนี้มีฉบับพิเศษไหม" with a series page as context, "พาไปหน้า new this week", "เพิ่มเข้า wishlist ยังไง", one English question, one question with a typo, and one off-topic question. For each: time to first text, total time, tool calls made, whether every title it stated came from a tool result, whether the Thai reads naturally. Write the transcripts and a comparison table to `prompts/chatbot.local-eval.md`, pick the default model with the reason, and set it as the default of `CHAT_LOCAL_MODEL`. Also add unit tests for the Ollama provider against a stub HTTP server (streamed text, a tool call, a malformed tool call, a broken connection) and for the server (CORS, queue, rate limit, disconnect).

## L5. For the owner

`scripts/chat-local/README.md`, in plain steps:
1. Start: Ollama running, `npm run chat:local`, check `http://127.0.0.1:8787/health`, try it from `npm run dev` with `VITE_CHAT_URL=http://127.0.0.1:8787/chat` in `.env.local`.
2. Share: install Tailscale, enable Funnel, the exact `tailscale funnel` command for port 8787, the resulting `https://<machine>.<tailnet>.ts.net/chat` URL, rebuild and deploy the site with `VITE_CHAT_URL` set to it.
3. Keep it up: stop the laptop sleeping on power, start Ollama, the server and Funnel at login (Task Scheduler steps, written out, not created), what visitors see when the laptop is off.
4. What to watch: GPU temperature, queue length on `/health`, how to stop sharing at once (`tailscale funnel` off).
5. How to go back to Claude Haiku (unset `VITE_CHAT_URL`, rebuild), and that the hybrid is the next step if local is not good enough.

## Done means

Unit tests pass; the local server answers through `npm run dev` with `VITE_CHAT_URL` set (verify in the built-in browser with the `bookshelf-dev` launch config, using the real panel, not the mock); the model comparison is in `prompts/chatbot.local-eval.md` if the models were available; the Claude path still passes its tests unchanged; the owner's steps are written. Report what you verified, the numbers, the default model and why, and anything open.
