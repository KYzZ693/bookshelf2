// Server-sent events for the chat stream: `event: <type>` and `data: <the whole ChatEvent as JSON>`.
// The data line repeats `type`, so a client may read either the event name or the JSON alone.
import type { ChatEvent } from '../../_shared/chat-contract.ts'

export function encodeSse(event: ChatEvent): string {
  // JSON.stringify never emits a raw newline, so one data line always holds the whole payload.
  return `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`
}

export const SSE_HEADERS: Record<string, string> = {
  'Content-Type': 'text/event-stream; charset=utf-8',
  'Cache-Control': 'no-cache, no-transform',
  'X-Accel-Buffering': 'no',
}
