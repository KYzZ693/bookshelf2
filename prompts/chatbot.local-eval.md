# Librarian on a local model: measurements

Run on 2026-12-22 08:28 UTC by `npm run test:chat:local`. Ollama 0.40.25.
GPU: NVIDIA GeForce RTX 4050 Laptop GPU, 6141 MiB, of which 2019 MiB was already in use by other programs before any model was loaded.
System prompt: condensed (core/systemPromptLocal.ts). Questions go through the local server's POST /chat against the hosted catalog, signed out, one at a time.

## Context window (num_ctx) and VRAM

| Model | num_ctx | Model size in memory | On the GPU (Ollama) | Layers on the GPU | Load time | GPU memory in use before -> after load |
|---|---|---|---|---|---|---|
| qwen3:4b | 6144 | 3396 MiB | 3396 MiB (100%) | 37/37 | 5.6 s | 2019 -> 5630 MiB |

- qwen3:4b: largest window fully on the GPU: **6144**.

## Comparison

| Model | num_ctx | Tokens/s written | Tokens/s read | Median first text | Median total | Slowest | Right tool | Errors | Titles not found in a tool result | CJK characters | ครับ/ค่ะ | Wrong language |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen3:4b +think | 6144 | 17.8 | 211.8 | 94.8 s | 94.8 s | 94.8 s | 2/2 | 0 | 0 | 0 | 0 | 0 |

"Titles not found in a tool result" is a mechanical check (bold text, link text, quoted text and volume numbers in the reply, looked up in the tool results of that reply). It over-counts button names and under-counts unmarked titles; the transcripts below are the evidence.

## Per question

| Question | Model | First text | Total | Model calls | Tools called | Cards | Page button | Output tokens | Not grounded |
|---|---|---|---|---|---|---|---|---|---|
| Latest volume | qwen3:4b +think | 94.8 s | 94.8 s | 2 | check_availability | 2 | - | 1617 | none |
| How-to | qwen3:4b +think | 81.8 s | 83.8 s | 1 | none | 0 | - | 600 | none |

## Transcripts

### qwen3:4b +think (num_ctx 6144, model load 4.1 s, 3396 of 3396 MiB on the GPU)

**Latest volume.** Witch Watch ออกถึงเล่มไหนแล้ว

- first text 94.8 s, total 94.8 s, 2 model call(s), 8446 tokens in, 1617 out
- tool: `check_availability` {"title":"Witch Watch","series_id":null,"volume":null}
- status lines: กำลังตรวจสอบ “Witch Watch”…
- cards: WITCH WATCH; WITCH WATCH 16 #16

> นี่คือสิ่งที่พบในแคตตาล็อก

**How-to.** เพิ่มเข้า wishlist ยังไง

- first text 81.8 s, total 83.8 s, 1 model call(s), 4087 tokens in, 600 out

> คุณต้องเข้าสู่ระบบก่อนนะ

<!-- NOTES: everything below this line is kept when the eval is run again -->

## Reading notes and decision (Claude Fable, 2026-12-22)

The generated part above is the last run: `qwen3:4b` with thinking separated, num_ctx 6144, two of the eight questions. The full eight-question comparison was not completed: the first full run (num_ctx 8192) was stopped after its first question timed out at 120 s, and at the speeds below a full run of either model is mostly timeouts. What was measured is enough to decide.

### What the two pulled models are

| Tag | What it is | Download | Thinking |
|---|---|---|---|
| `qwen3:4b` | Qwen3 4B **Thinking** 2507 (same digest as `qwen3:4b-thinking`) | 2.5 GB | Cannot be turned off |
| `qwen3:8b` | the original hybrid Qwen3 8B | 5.2 GB | `think: false` works |

### VRAM, layers and speed

GPU: RTX 4050 Laptop, 6,141 MiB. Other programs held 3,843 MiB at first (Discord, Epic launcher, Copilot, browsers, the Claude app), 2,019 to 2,374 MiB after Discord and Epic were closed. System RAM was nearly full throughout (1.6 to 3.6 GB free of 15.7).

| Model | num_ctx | Size in memory | Layers on GPU | GPU in use before -> after | Tokens/s written | Tokens/s read | Note |
|---|---|---|---|---|---|---|---|
| qwen3:4b | 6144 | 3,396 MiB | 37/37 | 2,019 -> 5,630 MiB | 22 to 24 | 180 to 300 | stable over three replies |
| qwen3:4b | 8192 | 3,688 MiB | 37/37 | 2,098 -> 5,747 MiB | 26 at best; fell to 0.9 to 7 | 162 falling to 68 | every layer loads, but the card is full and memory spills into shared RAM (1.6 to 1.9 GB "shared GPU memory") |
| qwen3:4b | 8192, with 3.8 GB held by other apps | 3,688 MiB | 37/37 | 3,843 -> 5,757 MiB | 4.0 to 4.6 | 45 to 52 | 2.4 GB spilled into shared RAM |
| qwen3:4b | 12288 | 4,553 MiB | 35/37 | 2,244 -> 5,698 MiB | not run | | does not fit |
| qwen3:8b | 4096 | not read | 27/37 | -> 5,547 MiB | not run | | does not fit |
| qwen3:8b | 8192 | 6,294 MiB (3,988 on GPU) | 24/37 | 2,371 -> 5,585 MiB | 0.86 | 18 | 56 tokens took 65 s |

- **qwen3:4b stays fully on the GPU up to num_ctx 8192 by layer count, but only 6144 held its speed.** The server uses 6144.
- **qwen3:8b cannot stay on the GPU at any usable window** on this machine: its weights alone are 4.9 GB against about 3.7 GB free.
- The prompt and the nine tool definitions are 4,087 tokens (measured), so 6144 leaves about 1,150 tokens for the conversation and tool results after 900 for the answer. Old tool results and old turns are dropped to fit (it happened in the browser test).

### Thinking

- `qwen3:4b`, `think: false`: the model reasons anyway and the reasoning comes out **as the reply**, in English ("Okay, the user said … I need to respond as a librarian in Thai…"), 600 tokens without reaching an answer. Not usable. The server therefore sends `think: true` for this tag (THINKING_ONLY in scripts/chat-local/app.mjs), which makes Ollama separate the reasoning so it can be dropped.
- `qwen3:4b`, `think: true`: nothing leaks, but it writes 600 to 900 reasoning tokens before every step, 30 to 45 s each at 23 tokens/s.
- `qwen3:8b`, `think: false`: honoured. A short greeting came back with no reasoning, in Thai. It mixed ครับ and คะ in one sentence (the test prompt did not carry the Librarian's style rules).

### The questions that ran (qwen3:4b, thinking separated, num_ctx 6144)

| Question | First text | Total | Tools | Result |
|---|---|---|---|---|
| Witch Watch ออกถึงเล่มไหนแล้ว | 94.8 s | 94.8 s | check_availability (right tool, right arguments) | The cards were right (WITCH WATCH, volume 16), but the second step spent all 900 tokens reasoning and wrote no answer: the visitor got the stock line "นี่คือสิ่งที่พบในแคตตาล็อก". |
| เพิ่มเข้า wishlist ยังไง | 81.8 s | 83.8 s | none (right) | "คุณต้องเข้าสู่ระบบก่อนนะ". Natural Thai, no particle, but it leaves out the actual answer (the "Want" button). |
| Witch Watch ออกถึงเล่มไหนแล้ว, through the site's chat panel | - | 62 s | none | 900 tokens of reasoning, no answer: "ยังหาคำตอบให้ไม่ได้ในตอนนี้…". |
| อยากได้มังงะแนวแฟนตาซี… (num_ctx 8192) | - | 120 s | none | Timed out while memory was spilling. |

No reply stated a title that was not in a tool result, because no reply got as far as stating one. Thai naturalness could be judged on one sentence only.

### Decision

**Neither pulled model is good enough to put in front of visitors on this laptop today.** qwen3:8b does not fit the GPU. qwen3:4b fits but is the thinking-only build: 60 to 95 s per reply against a 90 s limit, and the reasoning uses up the answer.

- **Default of `CHAT_LOCAL_MODEL`: `qwen3:4b`**, with thinking separated and num_ctx 6144. Reason: it is the only one of the two that runs on the GPU at all, and the settings are the ones that neither leak reasoning nor lose speed. It is a working default for trying the plumbing, not a recommendation to share it.
- **What to try next: `qwen3:4b-instruct`** (Ollama library, 2.5 GB, the non-thinking 2507 build of the same model, same memory use). Without the 600 to 900 reasoning tokens per step, a reply with one tool call should take roughly 15 to 30 s at the measured speeds (the first one after a restart reads the 4,087-token prompt, about 15 to 25 s more). That is an estimate, not a measurement. It was not pulled: downloads are the owner's call. After `ollama pull qwen3:4b-instruct`:
  `CHAT_LOCAL_EVAL_MODELS=qwen3:4b-instruct npm run test:chat:local`, then set `CHAT_LOCAL_MODEL=qwen3:4b-instruct` in .env.local if the transcripts read well. Its window is already set to 6144.
  A Thai-tuned alternative of the same size with tool support: `scb10x/typhoon2.5-qwen3-4b` (2.5 GB). Whether it thinks was not checked.
- **Free the GPU.** Every program closed gives memory back: 3.8 GB held by other apps made the same model six times slower. With the card to itself the 4B would also take the 8192 window.
- If the instruct model is still too slow or too loose with the rules, the hybrid (or Haiku alone) is the answer; the Claude path is unchanged and its tests pass.
