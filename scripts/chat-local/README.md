# Booky on your own laptop

This runs the site's chat assistant on a model inside [Ollama](https://ollama.com) on this laptop,
with no hosted model and no cost per message. A small server on the laptop (`npm run chat:local`)
does the same work as the Supabase Edge Function `chat`: it reads the catalog, asks the local model,
and streams the answer to the site. A tunnel (Tailscale Funnel) lets visitors of the live site reach
that server while the laptop is on.

```
visitor's browser ──https──> Tailscale Funnel ──> 127.0.0.1:8787 (this server) ──> 127.0.0.1:11434 (Ollama)
                                                          └──> Supabase (catalog, read-only)
```

**Ollama stays on localhost and is never exposed.** Only port 8787 goes through the tunnel. Ollama
has no login of its own: do not point the tunnel at port 11434, and do not set `OLLAMA_HOST` to
`0.0.0.0`.

The server itself listens on `127.0.0.1` only, so nothing on your Wi-Fi can reach it either; the
tunnel connects to it from this same machine.

The Claude path (the Edge Function) is untouched. Which one the site uses is decided by one setting,
`VITE_CHAT_URL`, when the site is built.

## 1. Start it

1. Start Ollama with the settings the 8B model needs, in its own PowerShell window, and leave it open:

   ```
   .\scripts\chat-local\start-ollama.ps1
   ```

   It stops the Ollama desktop app (its own server does not start on this laptop), keeps the models on
   D:, and turns on flash attention and an 8-bit conversation cache, which is what lets `qwen3:8b`
   fit 33 of its 37 layers on the 6 GB card. The model must be pulled once (`ollama pull qwen3:8b`;
   `ollama list` shows what you have).

2. In the project folder:

   ```
   npm run chat:local
   ```

   It prints the model, the allowed sites and "Ready." once the model is loaded into the GPU. Leave
   the window open. Stop it with Ctrl+C.

3. Check it: open <http://127.0.0.1:8787/health> in a browser. `"ok": true` means Ollama answers and
   the model is there. The page also shows how many visitors are being answered and waiting.

4. Try it in the site on this laptop. Add one line to `.env.local`:

   ```
   VITE_CHAT_URL=http://127.0.0.1:8787/chat
   ```

   then `npm run dev`, open <http://localhost:5173> and ask Booky something. (If the
   scripted test replies show up instead, open `http://localhost:5173/?chatMock=0` once.)
   Remove the line again when you are done, or the dev site keeps using the local server.

Settings are optional and listed at the top of `server.mjs` and in `.env.example`
(`CHAT_LOCAL_MODEL`, `CHAT_LOCAL_PORT`, `CHAT_LOCAL_NUM_CTX`, `CHAT_LOCAL_CONCURRENCY`,
`CHAT_LOCAL_QUEUE_MAX`, `CHAT_ALLOWED_ORIGINS`, `OLLAMA_URL`). Put them in `.env.local`.

## 2. Share it

1. Install Tailscale from <https://tailscale.com/download> and sign in (a free personal account is
   enough).

2. Turn Funnel on for port 8787, in a terminal:

   ```
   tailscale funnel --bg 8787
   ```

   The first time, Tailscale prints a link to enable HTTPS certificates and Funnel for your account:
   open it, accept, and run the command again. `--bg` keeps the tunnel on in the background, also
   after a restart.

3. The command prints your public address, of the form

   ```
   https://<machine>.<tailnet>.ts.net
   ```

   The chat URL is that address plus `/chat`. Check from a phone on mobile data:
   `https://<machine>.<tailnet>.ts.net/health` must show the same page as step 1.3. (A new address
   can take up to ten minutes to work everywhere.)

4. Point the live site at it. The site is built and published by GitHub Actions
   (`.github/workflows/deploy.yml`) on every push to `main`, and the chat URL is baked in at build
   time:

   - On GitHub: the repository → Settings → Secrets and variables → Actions → the **Variables** tab →
     **New repository variable**. Name `VITE_CHAT_URL`, value
     `https://<machine>.<tailnet>.ts.net/chat`.
   - The code of this change (including the line in `deploy.yml` that passes the variable to the
     build) must be on `main`.
   - Rebuild: Actions → "Deploy to GitHub Pages" → **Run workflow** (or push any commit to `main`).
   - After a few minutes <https://kyzz693.github.io/bookshelf2/> talks to your laptop.

   The server only answers pages of `https://kyzz693.github.io` (and the local dev addresses). If the
   site ever moves to another address, set `CHAT_ALLOWED_ORIGINS` in `.env.local` to it.

   To build by hand instead: `VITE_CHAT_URL=https://<machine>.<tailnet>.ts.net/chat npm run build`.

## 3. Keep it up

Visitors can only chat while this laptop is on, awake, online, and running Ollama, the server and
the tunnel.

- **No sleep on power.** Settings → System → Power & battery → Screen, sleep & hibernate timeouts →
  "When plugged in, put my device to sleep after": **Never**. To keep it running with the lid closed:
  Control Panel → Hardware and Sound → Power Options → "Choose what closing the lid does" → "When I
  close the lid", Plugged in: **Do nothing**.
- **Ollama at login.** The installer already does this (Task Manager → Startup apps → Ollama:
  Enabled).
- **The tunnel at login.** Nothing to do: `tailscale funnel --bg` is remembered by the Tailscale
  service, which starts with Windows.
- **The server at login.** Create a task in Task Scheduler (these steps are written for you to do;
  nothing was created):
  1. Start → "Task Scheduler" → **Create Task…** (not "Basic").
  2. General: name `Bookshelf Librarian`; "Run only when user is logged on".
  3. Triggers → New… → Begin the task: **At log on**, your user; Delay task for: **30 seconds**.
  4. Actions → New… → Start a program. Program: `cmd.exe`. Arguments:
     `/c npm run chat:local >> "%USERPROFILE%\bookshelf-chat.log" 2>&1`. Start in: `D:\bookshelf`.
  5. Conditions: untick "Start the task only if the computer is on AC power".
  6. Settings: untick "Stop the task if it runs longer than"; tick "If the task fails, restart
     every: 1 minute", up to 3 times.
  7. OK. Test it: right-click the task → Run, then open the health page.
  The log file holds one line per reply (time, model, token counts, tool rounds). It never holds
  what visitors wrote.
- **When the laptop is off or asleep**, the chat panel on the site shows "Couldn't reach
  Booky. Check your connection and try again." Everything else on the site works as usual.
  There is no automatic fallback to Claude yet (see section 5).

## 4. What to watch

- **Queue.** <http://127.0.0.1:8787/health> → `queue.answering` and `queue.waiting`. The GPU answers
  one visitor at a time; up to 6 more wait in line and see "รอคิวอยู่ อีก N คน"; beyond that
  visitors are told Booky is busy and to try again in a minute. If `waiting` is often above
  2 or 3, the laptop is too small for the traffic: that is the moment for the hybrid.
- **GPU temperature and memory.** In a terminal: `nvidia-smi` (or `nvidia-smi -l 5` to refresh every
  5 seconds), or Task Manager → Performance → GPU. Under steady chat traffic the GPU runs near full
  load; laptop GPUs are built for it but keep the vents clear. If it stays above about 85 °C, raise
  the back of the laptop or lower the traffic.
- **Other programs use the same 6 GB.** Games, Discord, launchers and browsers hold GPU memory. If
  the model no longer fits, Ollama moves part of it to the CPU and replies become several times
  slower. `ollama ps` shows it: the PROCESSOR column must say `100% GPU`.
- **Limits.** 60 messages an hour per signed-in user, 15 per visitor address, 800 characters per
  message, 20 turns per conversation, 90 seconds per reply. Counters are in memory and reset when
  the server restarts.
- **Stop sharing at once:**

  ```
  tailscale funnel reset
  ```

  (`tailscale funnel status` shows what is shared; it should then say nothing is.) Closing the
  server window (Ctrl+C) also stops the chat, and so does quitting Tailscale from the tray.

## 5. Going back to Claude Haiku

Remove the `VITE_CHAT_URL` variable on GitHub (or set it to empty) and run the "Deploy to GitHub
Pages" workflow again. The site then sends chat to the Supabase Edge Function `chat`, as described
in `supabase/functions/chat/README.md` (it needs its own one-time setup: the migration, the
Anthropic key, the deploy).

If the local model is not good enough, or the laptop cannot stay on, the next step is the
**hybrid**: the site asks the laptop first and falls back to Claude Haiku when the laptop does not
answer. That is not built yet; both halves it needs are in place.

## Numbers

See `prompts/chatbot.local-eval.md` for the full measurements and transcripts
(`npm run test:chat:local` produces it; it needs Ollama running and the models pulled, and it never
pulls anything itself).

Measured on this laptop on 2026-12-22 (RTX 4050, 6 GB), with Ollama started by
`start-ollama.ps1` and the card otherwise idle (about 0.2 GB in use):

| Model | On the GPU | Speed | Verdict |
|---|---|---|---|
| `qwen3:8b` (default) | 33 of 37 layers at an 8,192-token window (`num_gpu` 33) | about 21 tokens a second written, about 1,100 read | 8/8 eval questions used the right tool, no invented titles; median reply 7.9 s, slowest 37 s (a long recommendation). Transcripts: `prompts/chatbot.local-eval-8b.md`. |
| `qwen3:4b` | all layers at 6,144 | about 23 tokens a second | The "thinking" build: it reasons before every step and cannot be told not to. Replies took 60 to 95 s and often ended without an answer. Not usable. |

Before `start-ollama.ps1` (no flash attention, full-size cache, 2 to 4 GB of the card held by other
programs) the 8B ran at under 1 token a second: the settings and a free card are what make it work.

Weaknesses of the 8B that the code now covers: ครับ/ค่ะ are taken out of the reply as it streams, a
misspelt title ("freiren") is searched again under the nearest catalog title, and a described book,
a wish code can read and a turned-down answer ("ไม่ใช่", "not this one") are searched before the model
answers (see "Before the model speaks" in `supabase/functions/chat/README.md`). It can still list cards in the text now and then. `CHAT_LOCAL_NUM_GPU` and `CHAT_LOCAL_NUM_CTX` override the layer count and window.

Close games, launchers, Discord and spare browser windows while it serves: when other programs held
3.8 GB of the card, the same model was six times slower.

Numbers of the current version: `prompts/chatbot-v2.eval-after.md` (`npm run test:chat:v2`).

## Finding a book from a description

"I can't remember the title, the cover has a blonde girl sitting on a sofa": the local Booky can
answer that from an index it keeps on this laptop in `.describe/` (git-ignored). The index holds
every book's title and synopsis, what a small vision model (`qwen2.5vl:3b`) saw on each cover, and
`bge-m3` vectors of both. The hosted Claude path does not have this tool.

Build it (both models must be in `ollama list`; nothing is pulled for you):

```
npm run describe:full      # light novels and novels: catalog, covers, vectors
npm run describe:status    # what is in the index
```

- It can be stopped (Ctrl+C) and started again at any time: it goes on where it stopped.
- Covers take about 3.3 s each on the GPU: about 5 hours for the 5,734 light-novel and novel covers.
  Vectors take about 0.35 s per text on the CPU: about 1 hour.
- The cover step uses the GPU. It will not start while the chat server is answering, waits between
  covers when a visitor asks something, and at the end puts the chat model back on the GPU. The
  first chat reply during a cover run is slow (the two models take turns on the card), so run it
  overnight.
- Manga: `node scripts/describe/index.mjs catalog --manga`, then `covers --manga` and
  `embed --manga`. About 35,000 covers: 30 hours or more.
- Restart `npm run chat:local` afterwards: the server reads the index when it starts and prints
  one line about it. `/health` shows it under `describe`. `CHAT_LOCAL_DESCRIBE=0` turns it off.
- Try a search without the chat: `node scripts/describe/index.mjs search "ปกเป็นผู้หญิงผมบลอนด์นั่งบนโซฟา"`.

While the index covers only part of the catalog Booky says so. The question's vector is
computed on the CPU (about 0.1 to 0.2 s), so the chat model keeps the GPU; without `bge-m3` the
search still works on words alone. Measurements: `prompts/chatbot.local-eval-describe.md`.

## How visitors are told apart

The rate limit for signed-out visitors is per address. The tunnel connects to the server from this
machine, so the TCP address is always `127.0.0.1`; the visitor's real address arrives in the
`X-Forwarded-For` header, which Tailscale's proxy sets itself (replacing anything the visitor sent).
The server believes that header only when the connection comes from this machine
(`visitorAddress` in `app.mjs`). Tailscale's public documentation does not name the header; it is in
Tailscale's source code, so check it once after sharing: after the first message from outside,
`/health` must show `"forwarded_header_seen": true`. If it stays `false`, all signed-out visitors
share one allowance of 15 messages an hour, which is safe but stingy: tell whoever maintains this.

## Files

- `server.mjs`: reads the settings and starts listening.
- `app.mjs`: the server: CORS, health, queue, rate limit, timeout.
- `supabase/functions/chat/core/`: the shared chat core (tools, rules, tool loop), used by both this
  server and the Edge Function. `core/providers/ollama.ts` talks to Ollama;
  `core/systemPromptLocal.ts` is the shorter rule set a small model gets.
- `scripts/describe/`: builds the description index; `core/describe.ts` searches it.
- Tests: `npm run test:chat` (no Ollama needed), `npm run test:chat:local` (the real model).
