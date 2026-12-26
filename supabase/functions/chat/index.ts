// Supabase Edge Function `chat`: the Librarian. Thin Deno entry: CORS, who is asking, the three
// clients (Anthropic, Supabase as the visitor, Supabase as service role for the rate limit), then
// core/loop.ts does the work and this file streams its events back as text/event-stream.
//
// Secrets: ANTHROPIC_API_KEY (required), CHAT_SALT (required), CHAT_MODEL, ALLOWED_ORIGINS,
// CHAT_EAGER_TOOL_INPUT. SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided
// by the platform. See README.md.
import Anthropic from '@anthropic-ai/sdk'
import { createClient } from '@supabase/supabase-js'
import type { ChatEvent } from '../_shared/chat-contract.ts'
import { rateSubject } from './core/limits.ts'
import { runChat } from './core/loop.ts'
import { SSE_HEADERS, encodeSse } from './core/sse.ts'
import { supabaseDb } from './core/supabaseDb.ts'
import type { RateLimiter } from './core/types.ts'

declare const Deno: {
  env: { get(name: string): string | undefined }
  serve(handler: (req: Request) => Response | Promise<Response>): unknown
}

const DEFAULT_MODEL = 'claude-haiku-5-5'
const DEFAULT_ORIGINS = ['http://localhost:5173', 'http://localhost:4173', 'http://localhost:4174']
const MAX_BODY_BYTES = 256 * 1024

const env = (name: string) => (Deno.env.get(name) ?? '').trim()

const allowedOrigins = () =>
  new Set([
    ...DEFAULT_ORIGINS,
    ...env('ALLOWED_ORIGINS')
      .split(',')
      .map((o) => o.trim().replace(/\/+$/, ''))
      .filter(Boolean),
  ])

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { Vary: 'Origin' }
  if (origin && allowedOrigins().has(origin)) {
    headers['Access-Control-Allow-Origin'] = origin
    headers['Access-Control-Allow-Headers'] = 'authorization, apikey, content-type, x-client-info'
    headers['Access-Control-Allow-Methods'] = 'POST, OPTIONS'
    headers['Access-Control-Max-Age'] = '86400'
  }
  return headers
}

const log = (entry: Record<string, unknown>) => console.log(JSON.stringify({ fn: 'chat', ...entry }))

async function sha256Hex(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text))
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

/** A session token is a JWT (three dot-separated parts); the publishable / anon key sent by signed-out visitors is not a session. */
function sessionToken(req: Request, anonKey: string): string | null {
  const m = /^Bearer\s+(.+)$/i.exec(req.headers.get('authorization') ?? '')
  const token = m?.[1].trim()
  if (!token || token === anonKey || token === req.headers.get('apikey')) return null
  return token.split('.').length === 3 ? token : null
}

/** One SSE response that carries a single event (used before the stream proper starts). */
function single(event: ChatEvent, cors: Record<string, string>): Response {
  return new Response(encodeSse(event), { headers: { ...SSE_HEADERS, ...cors } })
}

Deno.serve(async (req) => {
  const origin = req.headers.get('origin')
  const cors = corsHeaders(origin)

  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors })
  // A browser on an origin that is not on the list gets no answer to read. Requests without an Origin
  // header (curl, server to server) are still rate-limited like everyone else.
  if (origin && !cors['Access-Control-Allow-Origin']) return new Response('Origin not allowed', { status: 403, headers: cors })
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405, headers: { ...cors, Allow: 'POST, OPTIONS' } })

  const unavailable: ChatEvent = { type: 'error', code: 'unavailable', message: 'The Librarian cannot answer right now. Please try again in a moment.' }

  const supabaseUrl = env('SUPABASE_URL')
  const anonKey = env('SUPABASE_ANON_KEY')
  const serviceKey = env('SUPABASE_SERVICE_ROLE_KEY')
  const apiKey = env('ANTHROPIC_API_KEY')
  const salt = env('CHAT_SALT')
  if (!supabaseUrl || !anonKey || !serviceKey || !apiKey || !salt) {
    log({ at: 'config', missing: { SUPABASE_URL: !supabaseUrl, SUPABASE_ANON_KEY: !anonKey, SUPABASE_SERVICE_ROLE_KEY: !serviceKey, ANTHROPIC_API_KEY: !apiKey, CHAT_SALT: !salt } })
    return single(unavailable, cors)
  }

  let body: unknown
  try {
    const raw = await req.text()
    if (raw.length > MAX_BODY_BYTES) return single({ type: 'error', code: 'too_long', message: 'That message is too long.' }, cors)
    body = JSON.parse(raw)
  } catch {
    return single({ type: 'error', code: 'bad_request', message: 'That request could not be read. Please try sending it again.' }, cors)
  }

  // Who is asking. The token is verified by Supabase Auth; a missing, expired or forged one means "signed out".
  const noSession = { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }
  const token = sessionToken(req, anonKey)
  let userId: string | null = null
  if (token) {
    try {
      const { data } = await createClient(supabaseUrl, anonKey, noSession).auth.getUser(token)
      userId = data.user?.id ?? null
    } catch {
      userId = null
    }
  }

  // Catalog reads run as the visitor: their JWT when signed in (row level security shows their own shelf), anon otherwise.
  const visitor = createClient(supabaseUrl, anonKey, {
    ...noSession,
    global: userId && token ? { headers: { Authorization: `Bearer ${token}` } } : {},
  })
  // The service role is used for one thing only: the rate-limit counter.
  const service = createClient(supabaseUrl, serviceKey, noSession)
  const limiter: RateLimiter = {
    async take(subject, limit) {
      const { data, error } = await service.rpc('chat_take', { p_subject: subject, p_limit: limit })
      if (error) throw Object.assign(new Error('chat_take failed'), { code: error.code })
      return data === true
    },
  }
  const { subject, limit } = await rateSubject(userId, req.headers.get('x-forwarded-for'), salt, sha256Hex)

  const anthropic = new Anthropic({ apiKey, maxRetries: 1, timeout: 90_000 })
  const abort = new AbortController()
  req.signal.addEventListener('abort', () => abort.abort(), { once: true })

  const encoder = new TextEncoder()
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let open = true
      const emit = (event: ChatEvent) => {
        if (!open) return
        try {
          controller.enqueue(encoder.encode(encodeSse(event)))
        } catch {
          open = false // the visitor left
        }
      }
      runChat(
        body,
        {
          anthropic,
          db: supabaseDb(visitor, userId),
          userId,
          now: () => new Date(),
          model: env('CHAT_MODEL') || DEFAULT_MODEL,
          limiter,
          subject,
          rateLimit: limit,
          log,
          isApiError: (e) => e instanceof Anthropic.APIError,
          eagerToolInput: env('CHAT_EAGER_TOOL_INPUT') !== '0',
          signal: abort.signal,
        },
        emit,
      )
        .catch((e) => {
          // runChat does not throw; this is a last line of defence so the stream always ends properly.
          log({ at: 'entry', error: e instanceof Error ? e.name : typeof e })
          emit(unavailable)
        })
        .finally(() => {
          open = false
          try {
            controller.close()
          } catch {
            /* already closed by a cancel */
          }
        })
    },
    cancel() {
      abort.abort()
    },
  })

  return new Response(stream, { headers: { ...SSE_HEADERS, ...cors } })
})
