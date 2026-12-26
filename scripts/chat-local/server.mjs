#!/usr/bin/env node
// The Librarian on a local model:  npm run chat:local
// Listens on 127.0.0.1 only. Share it with a tunnel (Tailscale Funnel) that connects to it locally;
// Ollama itself is never exposed. Owner's guide: scripts/chat-local/README.md.
//
// Settings (environment, or .env / .env.local in the project root):
//   VITE_SUPABASE_URL, VITE_SUPABASE_PUBLISHABLE_KEY   the catalog (the same two the site uses; required)
//   CHAT_LOCAL_MODEL          Ollama model (default: see DEFAULT_MODEL in app.mjs)
//   CHAT_LOCAL_PORT           default 8787
//   CHAT_LOCAL_NUM_CTX        context window in tokens (default: per model, see NUM_CTX in app.mjs)
//   CHAT_LOCAL_NUM_GPU        layers on the GPU (default: per model, see NUM_GPU in app.mjs)
//   CHAT_LOCAL_CONCURRENCY    replies answered at the same time (default 1)
//   CHAT_LOCAL_QUEUE_MAX      visitors allowed to wait in line (default 6)
//   CHAT_ALLOWED_ORIGINS      comma-separated sites allowed to call it
//   OLLAMA_URL                default http://127.0.0.1:11434
//   CHAT_LOCAL_THINK=1 or 0   model "thinking" on or off. Default: off, except for models that cannot turn it off
//                             (THINKING_ONLY in app.mjs), where it is on so that the reasoning stays hidden
//   CHAT_LOCAL_PROMPT=full    use the full system prompt instead of the condensed local one
//   CHAT_LOCAL_MAX_TOKENS, CHAT_LOCAL_TEMPERATURE, CHAT_LOCAL_KEEP_ALIVE, CHAT_LOCAL_TIMEOUT_MS
//   DESCRIBE_DIR              the description index (default .describe in the project; built by scripts/describe)
//   CHAT_LOCAL_DESCRIBE=0     start without the description index even when it exists
import { createClient } from '@supabase/supabase-js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { openDescribeIndex } from '../describe/lib/load.mjs'
import { createChatApp } from './app.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

/** KEY=value lines of .env and .env.local; the real environment wins, then .env.local, then .env. */
export function loadEnv(root = ROOT, env = process.env) {
  const out = {}
  for (const name of ['.env', '.env.local']) {
    let text
    try {
      text = fs.readFileSync(path.join(root, name), 'utf8')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line)
      if (!m) continue
      out[m[1]] = m[2].trim().replace(/^(['"])(.*)\1$/, '$2')
    }
  }
  return (key) => String(env[key] ?? out[key] ?? '').trim()
}

const int = (value, fallback) => (Number.isFinite(parseInt(value, 10)) ? parseInt(value, 10) : fallback)

const env = loadEnv()
const supabaseUrl = env('VITE_SUPABASE_URL').replace(/\/+$/, '')
const supabaseKey = env('VITE_SUPABASE_PUBLISHABLE_KEY')
if (!supabaseUrl || !supabaseKey) {
  console.error('VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set in .env or .env.local (the same two values the site uses).')
  process.exit(1)
}

const port = int(env('CHAT_LOCAL_PORT'), 8787)
const ollamaBase = (env('OLLAMA_URL') || 'http://127.0.0.1:11434').replace(/\/+$/, '')

// The description index (find a book from what its cover or story is like). Optional: without it the
// Librarian simply does not have that tool.
let describe = null
if (env('CHAT_LOCAL_DESCRIBE') !== '0') {
  try {
    describe = await openDescribeIndex({ dir: env('DESCRIBE_DIR') ? path.resolve(env('DESCRIBE_DIR')) : path.join(ROOT, '.describe'), ollamaUrl: ollamaBase })
  } catch (e) {
    console.warn(`The description index could not be loaded (${e instanceof Error ? e.message : e}). Starting without it.`)
  }
}

const app = createChatApp({
  describe,
  model: env('CHAT_LOCAL_MODEL') || undefined,
  ollamaUrl: env('OLLAMA_URL') || undefined,
  numCtx: int(env('CHAT_LOCAL_NUM_CTX'), undefined),
  numGpu: int(env('CHAT_LOCAL_NUM_GPU'), undefined),
  think: env('CHAT_LOCAL_THINK') === '1' ? true : env('CHAT_LOCAL_THINK') === '0' ? false : undefined,
  fullPrompt: env('CHAT_LOCAL_PROMPT') === 'full',
  maxTokens: int(env('CHAT_LOCAL_MAX_TOKENS'), undefined),
  temperature: env('CHAT_LOCAL_TEMPERATURE') ? Number(env('CHAT_LOCAL_TEMPERATURE')) : undefined,
  keepAlive: env('CHAT_LOCAL_KEEP_ALIVE') || undefined,
  replyTimeoutMs: int(env('CHAT_LOCAL_TIMEOUT_MS'), undefined),
  allowedOrigins: env('CHAT_ALLOWED_ORIGINS'),
  concurrency: int(env('CHAT_LOCAL_CONCURRENCY'), 1),
  queueMax: int(env('CHAT_LOCAL_QUEUE_MAX'), 6),
  supabaseUrl,
  supabaseKey,
  createClient,
})

const ollamaUrl = env('OLLAMA_URL') || 'http://127.0.0.1:11434'
if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?\/?$/i.test(ollamaUrl)) {
  console.warn(`Warning: OLLAMA_URL is ${ollamaUrl}. Ollama has no login: keep it on this machine.`)
}

app.server.on('error', (e) => {
  console.error(e.code === 'EADDRINUSE' ? `Port ${port} is already in use. Is the server running in another window? (CHAT_LOCAL_PORT changes the port.)` : e)
  process.exit(1)
})

// 127.0.0.1 only: nothing on the network can reach this port. The tunnel connects from this machine.
app.server.listen(port, '127.0.0.1', async () => {
  console.log(`Librarian (local) listening on http://127.0.0.1:${port}`)
  console.log(`  model ${app.model}, context ${app.numCtx} tokens, allowed sites: ${[...app.origins].join(', ')}`)
  console.log(`  health: http://127.0.0.1:${port}/health`)
  if (describe) {
    const d = describe.summary
    console.log(`  description index: ${d.books} books, ${d.cover_descriptions} with a cover description, ${d.embeddings ? `embeddings (${d.embeddings}, on the CPU)` : 'words only (no embeddings)'}`)
    // Loads the embedding model into memory, so the first description search does not wait for it.
    describe.embed?.(['warm up']).catch(() => {})
  } else {
    console.log('  description index: none (npm run describe:sample builds one)')
  }
  const state = await app.ollamaState()
  if (!state.reachable) {
    console.log(`  Ollama does not answer at ${ollamaUrl}. Start Ollama; the server keeps running and will use it once it is up.`)
    return
  }
  if (!state.model_pulled) {
    console.log(`  Ollama is running (${state.version}) but the model is not there yet. Run:  ollama pull ${app.model}`)
    return
  }
  console.log(`  Ollama ${state.version} is running. Loading ${app.model} into memory...`)
  const warm = await app.warmUp()
  console.log(warm.ok ? `  Model loaded in ${(warm.ms / 1000).toFixed(1)} s. Ready.` : `  Could not load the model (status ${warm.status}). The first reply will load it.`)
})

for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, () => {
    app.server.close(() => process.exit(0))
    app.server.closeAllConnections?.()
  })
}
