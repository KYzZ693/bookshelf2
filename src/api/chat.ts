import { supabase } from '@/lib/supabase'
import type { ChatEvent, ChatRequest } from '@/types/chat'

export interface StreamOptions {
  signal?: AbortSignal
  onEvent: (event: ChatEvent) => void
}

/** Development only: is the scripted server on? (?chatMock=1 turns it on, ?chatMock=0 off; kept in localStorage.) */
export function mockOn(): boolean {
  if (!import.meta.env.DEV) return false
  try {
    const flag = new URLSearchParams(window.location.search).get('chatMock')
    if (flag === '1') localStorage.setItem('chatMock', '1')
    else if (flag === '0') localStorage.removeItem('chatMock')
    return localStorage.getItem('chatMock') === '1'
  } catch {
    return false
  }
}

const EVENT_TYPES = new Set(['status', 'delta', 'cards', 'action', 'done', 'error'])

/** One SSE message ("event: x" and "data: {...}" lines) to a ChatEvent, or null if it is not one of ours. */
function parseMessage(raw: string): ChatEvent | null {
  let name = ''
  const data: string[] = []
  for (const line of raw.split(/\r?\n/)) {
    if (!line || line.startsWith(':')) continue
    const i = line.indexOf(':')
    const field = i < 0 ? line : line.slice(0, i)
    const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '')
    if (field === 'event') name = value
    else if (field === 'data') data.push(value)
  }
  if (!data.length) return null
  try {
    const payload = JSON.parse(data.join('\n')) as Record<string, unknown>
    const type = (payload.type as string | undefined) ?? name
    if (!EVENT_TYPES.has(type)) return null
    return { ...payload, type } as ChatEvent
  } catch {
    return null
  }
}

/**
 * Sends the conversation to the `chat` Edge Function and reports every event as it arrives. Resolves when the stream
 * ends; rejects with the fetch error when the function cannot be reached (the caller shows "Couldn't reach...").
 */
export async function streamChat(request: ChatRequest, { signal, onEvent }: StreamOptions): Promise<void> {
  if (import.meta.env.DEV) {
    // Development only: scripted replies while the function is not deployed. Removed from production builds.
    if (mockOn()) {
      const { mockStreamChat } = await import('@/lib/chatMock')
      return mockStreamChat(request, { signal, onEvent })
    }
  }

  const url = import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/$/, '')
  const key = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY?.trim()
  const { data } = await supabase.auth.getSession()
  const token = data.session?.access_token ?? key

  // VITE_CHAT_URL (a full URL ending in /chat) sends the conversation to another server that speaks the same
  // contract, such as the local one in scripts/chat-local. Unset = the `chat` Edge Function.
  const endpoint = import.meta.env.VITE_CHAT_URL?.trim() || `${url}/functions/v1/chat`

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      apikey: key ?? '',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(request),
    signal,
  })

  if (!res.ok || !res.body) {
    // The function answers errors as a ChatEvent when it can; otherwise map the status.
    const body = (await res.json().catch(() => null)) as Partial<ChatEvent> | null
    if (body && body.type === 'error') return onEvent(body as ChatEvent)
    if (res.status === 429) return onEvent({ type: 'error', code: 'rate_limited', message: 'Too many messages. Please try again in a little while.' })
    if (res.status === 400) return onEvent({ type: 'error', code: 'bad_request', message: 'That message could not be sent. Please try again.' })
    return onEvent({ type: 'error', code: 'unavailable', message: 'Booky is unavailable right now. Please try again in a moment.' })
  }

  const reader = res.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  for (;;) {
    const { value, done } = await reader.read()
    buffer += decoder.decode(value, { stream: !done })
    // Messages end with a blank line; a chunk may hold several, or half of one.
    let m: RegExpExecArray | null
    while ((m = /\r?\n\r?\n/.exec(buffer))) {
      const event = parseMessage(buffer.slice(0, m.index))
      buffer = buffer.slice(m.index + m[0].length)
      if (event) onEvent(event)
    }
    if (done) break
  }
  const tail = buffer.trim() ? parseMessage(buffer) : null
  if (tail) onEvent(tail)
}
