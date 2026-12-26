import { isSupabaseConfigured, supabase } from '@/lib/supabase'
import type { ChatFeedback } from '@/types/chat'

/**
 * Saving feedback on a Booky reply and taking it back (public.chat_feedback_save and _delete, migration 20261226000100).
 * The admin view reads it in components/admin/ChatFeedbackAdmin.tsx, so none of that is in the public bundle.
 */

const MISSING_CODES = new Set(['PGRST202', '42883'])
/** Until the migration is applied the function answers PGRST202; the session then stops asking. */
let hasRpc = true

const DEVICE_KEY = 'bookshelf-feedback-device'
const TIMEOUT_MS = 10_000
let device: string | null = null

/** A random id for this browser, so a signed-out visitor can change their own feedback. The server keeps only its hash. */
function deviceId(): string {
  if (device) return device
  try {
    const stored = localStorage.getItem(DEVICE_KEY)
    if (stored && /^[A-Za-z0-9_-]{16,64}$/.test(stored)) return (device = stored)
  } catch {
    /* storage unavailable: the id lasts for this page */
  }
  // getRandomValues, unlike randomUUID, also works on a plain http address (the site opened over the local network).
  device = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')
  try {
    localStorage.setItem(DEVICE_KEY, device)
  } catch {
    /* as above */
  }
  return device
}

/**
 * At most `max` characters that Postgres can store: no NUL, and no half of a surrogate pair (an emoji cut in two by
 * the clipping), either of which would make the database refuse the whole request.
 */
function clip(text: string, max: number): string {
  // Array.from walks whole characters, so an unpaired half comes out alone. (No lookbehind: older Safari cannot parse it.)
  return Array.from(text.slice(0, max))
    .filter((ch) => ch !== '\u0000' && !/^[\uD800-\uDFFF]$/.test(ch))
    .join('')
}

/** Calls one function; null = it did not work: not set up yet, offline, too slow. */
async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  if (!hasRpc || !isSupabaseConfigured) return null
  const abort = new AbortController()
  const timer = setTimeout(() => abort.abort(), TIMEOUT_MS)
  try {
    const { data: auth } = await supabase.auth.getSession()
    // Only signed-out feedback needs the device id, so a signed-in visitor's requests do not carry it.
    const { data, error } = await supabase.rpc(name, { ...args, p_device: auth.session ? null : deviceId() }).abortSignal(abort.signal)
    if (error?.code && MISSING_CODES.has(error.code)) hasRpc = false
    return error ? null : data
  } catch {
    return null
  } finally {
    clearTimeout(timer)
  }
}

const rowOf = (f: ChatFeedback) => ({
  id: f.id,
  conversationId: f.conversationId,
  verdict: f.verdict,
  item: f.item && { kind: f.item.kind, id: f.item.id },
  reason: f.reason,
  note: f.note && clip(f.note, 300),
  question: clip(f.question, 800),
  reply: clip(f.reply, 2000),
  // The server takes 24 cards and whole scores; a reply never shows that many.
  cards: f.cards.slice(0, 24).map((c) => ({ kind: c.kind, id: c.id, score: c.score })),
})

/** One request at a time, in order: a changed or undone vote must not arrive before the one it replaces. Never throws. */
let last: Promise<unknown> = Promise.resolve()
function inOrder<T>(job: () => Promise<T>, failed: T): Promise<T> {
  const result = last.then(job).catch(() => failed)
  last = result
  return result
}

/** 'saved' = on the server; 'local' = only on this device (not set up yet, over the limit, offline): that copy is what counts. */
export const saveFeedback = (f: ChatFeedback): Promise<'saved' | 'local'> =>
  inOrder(async () => ((await call('chat_feedback_save', { p_feedback: rowOf(f) })) === 'saved' ? 'saved' : 'local'), 'local')

/** Takes back a vote that was sent. false = the server has none by this visitor, or could not be reached. */
export const deleteFeedback = (id: string): Promise<boolean> => inOrder(async () => (await call('chat_feedback_delete', { p_id: id })) === true, false)
