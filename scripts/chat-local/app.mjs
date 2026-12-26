// The Librarian's local server, without the listening part (server.mjs starts it; the tests build it
// with fakes). It runs the same core as the Supabase Edge Function (supabase/functions/chat/core),
// with a local Ollama model instead of Claude:
//
//   POST /chat    ChatRequest in, text/event-stream of ChatEvent out (the contract of src/types/chat.ts)
//   OPTIONS       CORS preflight
//   GET  /health  model name, whether Ollama answers, queue length. No secrets.
//
// Node runs the core's .ts files directly (type stripping, Node 23.6+).
import http from 'node:http'
import { SIGNED_IN_PER_HOUR, SIGNED_OUT_PER_HOUR } from '../../supabase/functions/chat/core/limits.ts'
import { ChatStop, runChat } from '../../supabase/functions/chat/core/loop.ts'
import { ollamaProvider } from '../../supabase/functions/chat/core/providers/ollama.ts'
import { SSE_HEADERS, encodeSse } from '../../supabase/functions/chat/core/sse.ts'
import { SYSTEM_PROMPT } from '../../supabase/functions/chat/core/systemPrompt.ts'
import { supabaseDb } from '../../supabase/functions/chat/core/supabaseDb.ts'
import { detectLang } from '../../supabase/functions/chat/core/util.ts'

export const DEFAULT_ORIGINS = ['https://kyzz693.github.io', 'http://localhost:5173', 'http://localhost:4173', 'http://localhost:4174']
// Measured on the owner's laptop (RTX 4050, 6 GB) on 2026-12-22: prompts/chatbot.local-eval.md.
// Of the two pulled models only qwen3:4b fits the GPU (37/37 layers at 8192 tokens; 35/37 at 12288).
// qwen3:8b does not (24/37 layers at 8192, under 1 token a second).
// Re-measured the same day with the Ollama server started with OLLAMA_FLASH_ATTENTION=1 and
// OLLAMA_KV_CACHE_TYPE=q8_0 and the card otherwise idle (~0.3 GB in use): qwen3:8b at 8192 tokens with
// 33 of 37 layers on the GPU wrote 21 tokens a second and read ~1,100. All 37 layers fit too (26 written)
// but reading the prompt fell to ~270 a second as the card filled. So the 8B is the default.
export const DEFAULT_MODEL = 'qwen3:8b'
/**
 * Context window per model. 6144 for the 4B: at 8192 every layer still loads on the GPU, but with about
 * 2 GB of the card held by the desktop the memory spilled over and speed fell from 23 to 1-6 tokens a
 * second; at 6144 it held 23. The prompt and tools take about 4,100 tokens of it.
 */
export const NUM_CTX = { 'qwen3:4b': 6144, 'qwen3:4b-instruct': 6144, 'qwen3:8b': 8192 }
/** Layers on the GPU per model (num_gpu). Unlisted = Ollama decides; it put only 26-27 of the 8B's 37 there. */
export const NUM_GPU = { 'qwen3:8b': 33 }
/**
 * Models that reason before every answer and cannot be told not to. Ollama's plain qwen3:4b is
 * "Qwen3 4B Thinking 2507": with thinking "off" its reasoning comes out as reply text, in English.
 * For these the server asks Ollama to separate the reasoning (think: true) and drops it.
 */
export const THINKING_ONLY = ['qwen3:4b', 'qwen3:4b-thinking']
export const DEFAULT_NUM_CTX = 8192
const MAX_BODY_BYTES = 256 * 1024
const HOUR = 3_600_000

const TEXT = {
  queued: { th: (n) => `รอคิวอยู่ อีก ${n} คน`, en: (n) => `Waiting in line, ${n} ahead` },
  busy: {
    th: 'ตอนนี้มีคนถามบรรณารักษ์อยู่หลายคน ลองใหม่อีกครั้งในอีกสักหนึ่งนาที',
    en: 'The Librarian is busy with other visitors right now. Please try again in a minute.',
  },
  timeout: {
    th: 'ขออภัย คำตอบนี้ใช้เวลานานเกินไป ลองถามอีกครั้ง หรือถามให้สั้นลง',
    en: 'Sorry, that answer took too long. Please ask again, or ask something shorter.',
  },
  unavailable: {
    th: 'ตอนนี้บรรณารักษ์ยังตอบไม่ได้ ลองใหม่อีกครั้งในอีกสักครู่',
    en: 'The Librarian cannot answer right now. Please try again in a moment.',
  },
}

/** The GPU answers one reply at a time: everyone else waits in line, up to `max` of them. */
export class ReplyQueue {
  constructor(concurrency = 1, max = 6) {
    this.concurrency = Math.max(1, concurrency)
    this.max = Math.max(0, max)
    this.active = 0
    this.waiting = []
  }

  /**
   * Resolves with a release function when it is this caller's turn. Rejects with code "queue_full" when the
   * line is full, and with code "left" when `signal` aborts while waiting. onPosition(n): n people are ahead.
   */
  acquire({ signal, onPosition } = {}) {
    if (this.active < this.concurrency) {
      this.active++
      return Promise.resolve(this.releaser())
    }
    if (this.waiting.length >= this.max) return Promise.reject(Object.assign(new Error('queue full'), { code: 'queue_full' }))
    return new Promise((resolve, reject) => {
      const waiter = { resolve, onPosition, last: -1 }
      waiter.leave = () => {
        const i = this.waiting.indexOf(waiter)
        if (i < 0) return
        this.waiting.splice(i, 1)
        reject(Object.assign(new Error('left the queue'), { code: 'left' }))
        this.announce()
      }
      waiter.signal = signal
      signal?.addEventListener('abort', waiter.leave, { once: true })
      this.waiting.push(waiter)
      this.announce()
    })
  }

  announce() {
    this.waiting.forEach((w, i) => {
      if (w.last === i + 1) return
      w.last = i + 1
      try {
        w.onPosition?.(i + 1)
      } catch {
        // A visitor who left: their own abort removes them.
      }
    })
  }

  releaser() {
    let released = false
    return () => {
      if (released) return
      released = true
      const next = this.waiting.shift()
      if (next) {
        next.signal?.removeEventListener('abort', next.leave)
        next.resolve(this.releaser())
        this.announce()
      } else {
        this.active--
      }
    }
  }
}

/** Messages per subject per clock hour, in memory. A restart clears it; that is fine for one laptop. */
export function memoryLimiter(now = () => new Date()) {
  const seen = new Map()
  return {
    async take(subject, limit) {
      const window = Math.floor(now().getTime() / HOUR)
      if (seen.size > 5000) for (const [k, v] of seen) if (v.window !== window) seen.delete(k)
      const entry = seen.get(subject)
      if (!entry || entry.window !== window) {
        seen.set(subject, { window, count: 1 })
        return limit >= 1
      }
      if (entry.count >= limit) return false
      entry.count++
      return true
    },
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1'])

/**
 * The visitor's address, for the rate limit. Tailscale Funnel (like Tailscale Serve) proxies to this server
 * from the same machine and sets X-Forwarded-For to the address of the visitor it accepted the connection
 * from. The header is believed only when the TCP peer is this machine: nothing else can connect, because the
 * server listens on 127.0.0.1 alone. The last entry is used: it is the one the proxy itself wrote.
 */
export function visitorAddress(peer, headers) {
  if (peer && LOOPBACK.has(peer)) {
    const raw = headers['x-forwarded-for']
    const hops = (Array.isArray(raw) ? raw.join(',') : (raw ?? '')).split(',').map((h) => h.trim()).filter(Boolean)
    if (hops.length) return { address: hops[hops.length - 1].slice(0, 64), forwarded: true }
  }
  return { address: peer || 'unknown', forwarded: false }
}

/** A session token is a JWT (three dot-separated parts); the publishable key sent by signed-out visitors is not a session. */
function sessionToken(headers, publishableKey) {
  const m = /^Bearer\s+(.+)$/i.exec(String(headers.authorization ?? ''))
  const token = m?.[1].trim()
  if (!token || token === publishableKey || token === headers.apikey) return null
  return token.split('.').length === 3 ? token : null
}

const parseOrigins = (value) =>
  new Set(
    String(value ?? '')
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  )

/**
 * Builds the server. Nothing listens until the caller calls server.listen(port, '127.0.0.1').
 *
 * config:
 *   model, ollamaUrl, numCtx, numGpu, think, maxTokens, temperature, keepAlive, fullPrompt   the model
 *   allowedOrigins (array or comma-separated string)                                 CORS
 *   concurrency, queueMax, replyTimeoutMs                                            turn-taking
 *   supabaseUrl, supabaseKey, createClient                                           catalog reads (supabase-js)
 *   db(userId, token), verifyUser(token)                                             test seams replacing Supabase
 *   describe: { index, titles, summary }                                             the description index (scripts/describe), or absent
 *   now, log, fetch                                                                  clock, log sink, HTTP client
 */
export function createChatApp(config) {
  const model = config.model || DEFAULT_MODEL
  const ollamaUrl = (config.ollamaUrl || 'http://127.0.0.1:11434').replace(/\/+$/, '')
  const numCtx = config.numCtx || NUM_CTX[model] || DEFAULT_NUM_CTX
  const numGpu = config.numGpu ?? NUM_GPU[model]
  const modelOptions = { num_ctx: numCtx, ...(numGpu != null ? { num_gpu: numGpu } : {}) }
  const origins = Array.isArray(config.allowedOrigins)
    ? new Set(config.allowedOrigins)
    : parseOrigins(config.allowedOrigins).size
      ? parseOrigins(config.allowedOrigins)
      : new Set(DEFAULT_ORIGINS)
  const now = config.now ?? (() => new Date())
  const log = config.log ?? ((entry) => console.log(JSON.stringify({ t: new Date().toISOString(), ...entry })))
  const doFetch = config.fetch ?? fetch
  const replyTimeoutMs = config.replyTimeoutMs ?? 90_000
  const queue = new ReplyQueue(config.concurrency ?? 1, config.queueMax ?? 6)
  const limiter = memoryLimiter(now)
  const stats = { started: now().toISOString(), replies: 0, forwarded_header_seen: false }

  const provider = ollamaProvider({
    model,
    baseUrl: ollamaUrl,
    numCtx,
    numGpu,
    think: config.think ?? THINKING_ONLY.includes(model),
    maxTokens: config.maxTokens,
    temperature: config.temperature,
    keepAlive: config.keepAlive ?? '30m',
    systemPrompt: config.fullPrompt ? SYSTEM_PROMPT : undefined,
    fetch: doFetch,
    log,
  })

  const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  const verifyUser =
    config.verifyUser ??
    (async (token) => {
      try {
        const { data } = await config.createClient(config.supabaseUrl, config.supabaseKey, noSession).auth.getUser(token)
        return data.user?.id ?? null
      } catch {
        return null
      }
    })
  // Catalog reads run as the visitor: their own token when signed in (row level security shows their shelf), the publishable key otherwise.
  const dbFor =
    config.db ??
    ((userId, token) =>
      supabaseDb(
        config.createClient(config.supabaseUrl, config.supabaseKey, {
          ...noSession,
          global: userId && token ? { headers: { Authorization: `Bearer ${token}` } } : {},
        }),
        userId,
      ))

  function corsHeaders(origin) {
    const headers = { Vary: 'Origin' }
    if (origin && origins.has(origin)) {
      headers['Access-Control-Allow-Origin'] = origin
      headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type, x-client-info'
      headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS'
      headers['Access-Control-Max-Age'] = '86400'
    }
    return headers
  }

  async function ollamaState() {
    const state = { reachable: false, version: null, model_pulled: false }
    try {
      const signal = AbortSignal.timeout(1500)
      const version = await doFetch(`${ollamaUrl}/api/version`, { signal })
      if (!version.ok) return state
      state.reachable = true
      state.version = (await version.json()).version ?? null
      const tags = await (await doFetch(`${ollamaUrl}/api/tags`, { signal: AbortSignal.timeout(1500) })).json()
      const names = (tags.models ?? []).flatMap((m) => [m.name, m.model])
      state.model_pulled = names.includes(model) || names.includes(`${model}:latest`)
    } catch {
      // Not running: reachable stays false.
    }
    return state
  }

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []
      let size = 0
      req.on('data', (chunk) => {
        size += chunk.length
        if (size > MAX_BODY_BYTES) {
          reject(Object.assign(new Error('too long'), { code: 'too_long' }))
          req.destroy()
          return
        }
        chunks.push(chunk)
      })
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
      req.on('error', reject)
    })
  }

  async function chat(req, res, cors) {
    let body
    try {
      body = JSON.parse(await readBody(req))
    } catch (e) {
      if (res.destroyed) return
      res.writeHead(200, { ...SSE_HEADERS, ...cors })
      const event =
        e?.code === 'too_long'
          ? { type: 'error', code: 'too_long', message: 'That message is too long.' }
          : { type: 'error', code: 'bad_request', message: 'That request could not be read. Please try sending it again.' }
      res.end(encodeSse(event))
      return
    }

    res.writeHead(200, { ...SSE_HEADERS, ...cors })
    res.write(': ok\n\n') // opens the stream at once, through the tunnel too

    const abort = new AbortController()
    let terminal = false
    let timedOut = false
    let lang = 'th'
    let release = null
    let timer = null
    const started = Date.now()
    // The visitor pressed Stop or closed the page: give up the place in line and cancel the model request.
    res.on('close', () => {
      if (!terminal) abort.abort()
    })
    const ping = setInterval(() => {
      if (!res.destroyed) res.write(': ping\n\n')
    }, 15_000)

    const emit = (event) => {
      if (terminal || res.destroyed) return
      if (event.type === 'done' || event.type === 'error') terminal = true
      res.write(encodeSse(event))
    }

    try {
      const token = sessionToken(req.headers, config.supabaseKey)
      const userId = token ? await verifyUser(token) : null
      const who = visitorAddress(req.socket.remoteAddress, req.headers)
      if (who.forwarded) stats.forwarded_header_seen = true
      try {
        const turns = body?.turns
        lang = detectLang(String(turns?.[turns.length - 1]?.text ?? ''), typeof body?.locale === 'string' ? body.locale : undefined)
      } catch {
        // An unreadable body: runChat reports it.
      }

      await runChat(
        body,
        {
          provider,
          db: dbFor(userId, token),
          describe: config.describe?.index ?? null,
          titles: config.describe?.titles ?? null,
          userId,
          now,
          limiter,
          subject: userId ? `user:${userId}` : `ip:${who.address}`,
          rateLimit: userId ? SIGNED_IN_PER_HOUR : SIGNED_OUT_PER_HOUR,
          log: (entry) => log({ fn: 'chat-local', ...entry }),
          signal: abort.signal,
          async acquire(info) {
            lang = info.lang
            try {
              release = await queue.acquire({ signal: abort.signal, onPosition: (n) => info.status(TEXT.queued[lang](n)) })
            } catch (e) {
              if (e?.code === 'queue_full') throw new ChatStop('unavailable', TEXT.busy[lang])
              throw e
            }
            // The 90 seconds count from the moment the model starts on this reply, not from the wait in line.
            timer = setTimeout(() => {
              timedOut = true
              abort.abort()
            }, replyTimeoutMs)
          },
        },
        emit,
      )
    } catch (e) {
      // runChat does not throw; this is the last line of defence so the stream always ends properly.
      log({ fn: 'chat-local', at: 'entry', error: e instanceof Error ? e.name : typeof e })
    } finally {
      clearInterval(ping)
      if (timer) clearTimeout(timer)
      if (release) release()
      if (!terminal && !res.destroyed) {
        if (timedOut) log({ fn: 'chat-local', at: 'timeout', ms: Date.now() - started })
        // An abort ends runChat silently. If the visitor is still there, it was the timeout (or a bug): say so.
        emit({ type: 'error', code: 'unavailable', message: timedOut ? TEXT.timeout[lang] : TEXT.unavailable[lang] })
      }
      stats.replies++
      res.end()
    }
  }

  const server = http.createServer((req, res) => {
    const origin = typeof req.headers.origin === 'string' ? req.headers.origin.replace(/\/+$/, '') : null
    const cors = corsHeaders(origin)
    const path = (req.url ?? '/').split('?')[0].replace(/\/+$/, '') || '/'

    if (req.method === 'OPTIONS') {
      res.writeHead(204, cors)
      res.end()
      return
    }
    // A browser on an origin that is not on the list gets no answer to read. Requests without an Origin
    // header (curl, the health check in a browser tab) are still rate-limited like everyone else.
    if (origin && !cors['Access-Control-Allow-Origin']) {
      res.writeHead(403, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' })
      res.end('Origin not allowed')
      return
    }
    if (path === '/health' && req.method === 'GET') {
      ollamaState().then((ollama) => {
        res.writeHead(200, { ...cors, 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' })
        res.end(
          JSON.stringify({
            ok: ollama.reachable && ollama.model_pulled,
            model,
            num_ctx: numCtx,
            num_gpu: numGpu ?? null,
            ollama,
            queue: { answering: queue.active, waiting: queue.waiting.length, max_waiting: queue.max, concurrency: queue.concurrency },
            describe: config.describe?.summary ?? null,
            replies: stats.replies,
            forwarded_header_seen: stats.forwarded_header_seen,
            started: stats.started,
          }),
        )
      })
      return
    }
    if (path === '/chat') {
      if (req.method !== 'POST') {
        res.writeHead(405, { ...cors, Allow: 'POST, OPTIONS' })
        res.end('Method not allowed')
        return
      }
      chat(req, res, cors)
      return
    }
    res.writeHead(404, { ...cors, 'Content-Type': 'text/plain; charset=utf-8' })
    res.end('Not found')
  })

  /** Loads the model into memory with the right context size, so the first visitor does not wait for it. */
  async function warmUp() {
    const t0 = Date.now()
    try {
      const r = await doFetch(`${ollamaUrl}/api/generate`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ model, prompt: '', stream: false, options: modelOptions, keep_alive: config.keepAlive ?? '30m' }),
        signal: AbortSignal.timeout(120_000),
      })
      return { ok: r.ok, status: r.status, ms: Date.now() - t0 }
    } catch (e) {
      return { ok: false, status: 0, ms: Date.now() - t0, error: e instanceof Error ? e.name : typeof e }
    }
  }

  return { server, queue, provider, model, numCtx, origins, ollamaState, warmUp }
}
