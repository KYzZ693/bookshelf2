// Checks a request body against the wire contract (../../_shared/chat-contract.ts) before anything is spent on it.
import type { ChatErrorCode, ChatPageContext, ChatRequest, ChatTurn } from '../../_shared/chat-contract.ts'
import { clip, isUuid } from './util.ts'

export const MAX_TURNS = 20
export const MAX_USER_CHARS = 800
/** Assistant turns come back exactly as streamed; a reply is far shorter than this. */
export const MAX_ASSISTANT_CHARS = 12_000

export type Validated =
  | { ok: true; request: ChatRequest }
  | { ok: false; code: Extract<ChatErrorCode, 'too_long' | 'bad_request'>; locale?: string; lastText?: string }

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function validateRequest(body: unknown): Validated {
  if (!isObject(body)) return { ok: false, code: 'bad_request' }
  const locale = typeof body.locale === 'string' ? body.locale.slice(0, 35) : undefined
  const bad = (code: 'too_long' | 'bad_request', lastText?: string): Validated => ({ ok: false, code, locale, lastText })

  if (!Array.isArray(body.turns) || body.turns.length === 0) return bad('bad_request')
  const rawLast = body.turns[body.turns.length - 1]
  const lastText = isObject(rawLast) && typeof rawLast.text === 'string' ? rawLast.text.slice(0, 200) : undefined
  if (body.turns.length > MAX_TURNS) return bad('too_long', lastText)

  const turns: ChatTurn[] = []
  for (const t of body.turns) {
    if (!isObject(t) || (t.role !== 'user' && t.role !== 'assistant') || typeof t.text !== 'string') return bad('bad_request', lastText)
    if (t.role === 'user' && t.text.length > MAX_USER_CHARS) return bad('too_long', lastText)
    if (t.role === 'assistant' && t.text.length > MAX_ASSISTANT_CHARS) return bad('too_long', lastText)
    turns.push({ role: t.role, text: t.text })
  }
  const last = turns[turns.length - 1]
  if (last.role !== 'user' || !last.text.trim()) return bad('bad_request', lastText)

  return { ok: true, request: { turns, page: cleanPage(body.page), locale } }
}

/** The page context is client-supplied: keep only well-formed fields, and never more than a short title. */
function cleanPage(page: unknown): ChatPageContext {
  if (!isObject(page)) return { path: '/' }
  const path = typeof page.path === 'string' && page.path.startsWith('/') && !/[\r\n]/.test(page.path) ? page.path.slice(0, 300) : '/'
  const out: ChatPageContext = { path }
  if (isUuid(page.seriesId)) out.seriesId = page.seriesId
  if (isUuid(page.bookId)) out.bookId = page.bookId
  if (isUuid(page.merchId)) out.merchId = page.merchId
  const title = typeof page.title === 'string' ? clip(page.title, 120) : null
  if (title) out.title = title
  return out
}
