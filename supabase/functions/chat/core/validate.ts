// Checks a request body against the wire contract (../../_shared/chat-contract.ts) before anything is spent on it.
import type { ChatErrorCode, ChatItemRef, ChatPageContext, ChatRejection, ChatRejectReason, ChatRequest, ChatTaste, ChatTurn } from '../../_shared/chat-contract.ts'
import { clip, isUuid } from './util.ts'

export const MAX_TURNS = 20
export const MAX_USER_CHARS = 800
/** Assistant turns come back exactly as streamed; a reply is far shorter than this. */
export const MAX_ASSISTANT_CHARS = 12_000

/** Caps of the contract. A longer list is cut, not refused: the newest entries come first. */
export const MAX_REFS = 60
export const MAX_TASTE = 40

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

  // Being shown says nothing about why something was turned down.
  const shown = cleanRefs(body.shown)?.map(({ kind, id, seriesId }): ChatItemRef => ({ kind, id, ...(seriesId ? { seriesId } : {}) }))
  const rejected = cleanRefs(body.rejected)
  const taste = cleanTaste(body.taste)
  return { ok: true, request: { turns, page: cleanPage(body.page), locale, ...(shown ? { shown } : {}), ...(rejected ? { rejected } : {}), ...(taste ? { taste } : {}) } }
}

const REASONS: Record<ChatRejectReason, true> = { already_read: true, wrong_genre: true, not_the_one: true, wrong_info: true, other: true }
const isReason = (v: unknown): v is ChatRejectReason => typeof v === 'string' && Object.prototype.hasOwnProperty.call(REASONS, v)

/**
 * Items by id. A malformed entry is dropped, never fatal: a bad line in a browser's storage must not end the
 * chat. undefined when the client sent no list, which is not the same as an empty one.
 */
function cleanRefs(value: unknown): ChatRejection[] | undefined {
  if (!Array.isArray(value)) return undefined
  const out: ChatRejection[] = []
  const seen = new Set<string>()
  // Read no further than a few times the cap, so that a list of junk costs nothing.
  for (const r of value.slice(0, MAX_REFS * 4)) {
    if (out.length === MAX_REFS) break
    if (!isObject(r) || (r.kind !== 'series' && r.kind !== 'book') || !isUuid(r.id)) continue
    const id = r.id.toLowerCase()
    if (seen.has(`${r.kind}:${id}`)) continue
    seen.add(`${r.kind}:${id}`)
    const ref: ChatItemRef = { kind: r.kind, id, ...(r.kind === 'book' && isUuid(r.seriesId) ? { seriesId: r.seriesId.toLowerCase() } : {}) }
    out.push(isReason(r.reason) ? { ...ref, reason: r.reason } : ref)
  }
  return out
}

function cleanTaste(value: unknown): ChatTaste | undefined {
  if (!isObject(value)) return undefined
  const ids = (v: unknown) => (Array.isArray(v) ? [...new Set(v.slice(0, MAX_TASTE * 4).filter(isUuid).map((id) => id.toLowerCase()))].slice(0, MAX_TASTE) : [])
  const disliked = ids(value.disliked)
  // In both lists: the newer opinion is not known, so the careful one counts.
  const liked = ids(value.liked).filter((id) => !disliked.includes(id))
  const viewed = ids(value.viewed).filter((id) => !disliked.includes(id))
  return { liked, disliked, ...(viewed.length ? { viewed } : {}) }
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
