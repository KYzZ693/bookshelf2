// A local model through Ollama's native chat API: POST /api/chat with stream: true and tools, read
// as newline-delimited JSON. No SDK: fetch only. Used by scripts/chat-local/server.mjs.
//
// Small models break rules that Claude keeps, so this provider is defensive:
//   - reply text that is really a tool call written out (<tool_call>…, a JSON object naming a tool)
//     never reaches the visitor: the turn ends as `bad_tool_call` and the loop counts a failed round;
//   - tool arguments are handed over as parsed values; tools.ts repairs near misses and refuses the rest
//     with an error the model can read (lenientToolInput);
//   - the context window is set explicitly (Ollama's default is too small for the prompt plus tools) and
//     old turns are dropped before the prompt can overflow it, because Ollama truncates silently.
import type { ModelProvider, ModelSession, ModelToolCall, ModelTurn, SessionInit } from '../provider.ts'
import { DESCRIBE_RULES } from '../systemPrompt.ts'
import { DESCRIBE_RULES_LOCAL, SYSTEM_PROMPT_LOCAL } from '../systemPromptLocal.ts'

export const DEFAULT_OLLAMA_URL = 'http://127.0.0.1:11434'

export interface OllamaProviderOptions {
  model: string
  /** Base URL of the Ollama server. It must stay on localhost: Ollama has no authentication. */
  baseUrl?: string
  /** Context window in tokens (options.num_ctx). Chosen by measurement: see scripts/chat-local/README.md. */
  numCtx: number
  /** Layers to put on the GPU (options.num_gpu). Unset = Ollama decides, which is cautious on a 6 GB card. */
  numGpu?: number
  /** Most tokens one model turn may write (options.num_predict). */
  maxTokens?: number
  temperature?: number
  /** Model "thinking". Off by default: it multiplies the wait. The reasoning itself is never shown or kept. */
  think?: boolean
  /** How long Ollama keeps the model in memory after a reply, e.g. "30m". */
  keepAlive?: string
  /** undefined = the condensed local prompt; pass the full SYSTEM_PROMPT to compare. */
  systemPrompt?: string
  fetch?: typeof fetch
  log?: (entry: Record<string, unknown>) => void
}

/** An error Ollama reported itself. 4xx (model not pulled, bad request) is final; the rest may be retried once. */
export class OllamaError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.name = 'OllamaError'
    this.status = status
  }
}

interface OllamaToolCall {
  function?: { name?: unknown; arguments?: unknown }
}
interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool'
  content: string
  tool_calls?: { function: { name: string; arguments: unknown } }[]
  tool_name?: string
}
interface OllamaChunk {
  error?: unknown
  message?: { content?: unknown; thinking?: unknown; tool_calls?: OllamaToolCall[] }
  done?: boolean
  done_reason?: string
  prompt_eval_count?: number
  eval_count?: number
}

/** A rough token count, on the high side: Thai and other non-Latin text costs far more tokens per character. */
export function estimateTokens(text: string): number {
  let ascii = 0
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) < 128) ascii++
  return Math.ceil(ascii / 3.2 + (text.length - ascii) * 0.9)
}

// How a tool call looks when a model writes it as text instead of calling.
const OLDER_RESULT = '{"note":"This older result was removed to save space. Call the tool again if you need it."}'

const HOLD_STARTS = ['{', '[{', '```', '<tool_call', '<function', '<|', '<think']
const CUT_MARKS = ['<tool_call', '<function=', '<|tool', '<|im_start', '</tool_call']

/**
 * Lets reply text through as it streams, except text that is (or may turn out to be) a tool call written
 * as text. A reply that begins like one is held back whole until the turn ends and judged then.
 */
export class TextGate {
  private mode: 'probe' | 'stream' | 'hold' | 'cut' = 'probe'
  private buffer = ''
  private emit: (text: string) => void
  private toolNames: string[]
  /** Everything the model wrote, for the history. */
  raw = ''
  bad = false

  constructor(emit: (text: string) => void, toolNames: string[]) {
    this.emit = emit
    this.toolNames = toolNames
  }

  push(chunk: string): void {
    if (!chunk) return
    this.raw += chunk
    if (this.mode === 'cut') return
    this.buffer += chunk
    if (this.mode === 'probe') {
      const start = this.buffer.trimStart()
      if (!start) return
      if (HOLD_STARTS.some((m) => start.startsWith(m))) {
        this.mode = 'hold'
        return
      }
      // "<to" may still become "<tool_call": wait for more.
      if (HOLD_STARTS.some((m) => m.startsWith(start))) return
      this.mode = 'stream'
    }
    if (this.mode === 'stream') this.flush(false)
  }

  private flush(final: boolean): void {
    const lower = this.buffer.toLowerCase()
    let cut = -1
    for (const mark of CUT_MARKS) {
      const at = lower.indexOf(mark)
      if (at >= 0 && (cut < 0 || at < cut)) cut = at
    }
    if (cut >= 0) {
      const before = this.buffer.slice(0, cut).trimEnd()
      if (before) this.emit(before)
      this.buffer = ''
      this.mode = 'cut'
      this.bad = true
      return
    }
    // Keep back a tail that could be the beginning of a mark.
    let keep = 0
    if (!final) {
      const from = Math.max(0, this.buffer.length - 12)
      for (let i = from; i < this.buffer.length; i++) {
        const tail = lower.slice(i)
        if (CUT_MARKS.some((m) => m.startsWith(tail))) {
          keep = this.buffer.length - i
          break
        }
      }
    }
    const out = this.buffer.slice(0, this.buffer.length - keep)
    this.buffer = this.buffer.slice(this.buffer.length - keep)
    if (out) this.emit(out)
  }

  /** Call when the turn has ended. `hadToolCalls`: the model also made real tool calls in this turn. */
  end(hadToolCalls: boolean): void {
    if (this.mode === 'probe') this.mode = this.buffer.trim() ? 'stream' : 'cut'
    if (this.mode === 'hold') {
      const text = this.buffer.replace(/<think>[\s\S]*?(<\/think>|$)/gi, '').trim()
      this.buffer = text
      if (looksLikeToolCall(text, this.toolNames)) {
        this.bad = true
        this.buffer = ''
        return
      }
      // A real tool call next to JSON-looking text: the text was a draft of the call, not a reply.
      if (hadToolCalls && /^[[{`]/.test(text)) {
        this.buffer = ''
        return
      }
      this.mode = 'stream'
    }
    if (this.mode === 'stream') this.flush(true)
  }
}

/** True when a text is a tool call written out: tool-call tags, or JSON that names a tool or has name + arguments. */
export function looksLikeToolCall(text: string, toolNames: string[]): boolean {
  const lower = text.toLowerCase()
  if (CUT_MARKS.some((m) => lower.includes(m))) return true
  const names = toolNames.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')
  if (names && new RegExp(`"(name|tool|tool_name|function)"\\s*:\\s*"(${names})"`).test(text)) return true
  const body = text.replace(/^```[a-z]*\s*/i, '').replace(/```\s*$/, '').trim()
  try {
    const parsed: unknown = JSON.parse(body)
    const first = Array.isArray(parsed) ? parsed[0] : parsed
    if (first && typeof first === 'object') {
      const o = first as Record<string, unknown>
      if (typeof o.name === 'string' && ('arguments' in o || 'parameters' in o)) return true
      if (typeof o.function === 'object' && o.function !== null) return true
      if (Object.keys(o).length === 1 && toolNames.includes(Object.keys(o)[0])) return true
    }
  } catch {
    // Not JSON: a reply that merely starts with a bracket.
  }
  return names ? new RegExp(`^(\`\`\`[a-z]*\\s*)?(${names})\\s*\\(`).test(text) : false
}

function errorText(body: string): string {
  const text = body.slice(0, 300)
  try {
    return String((JSON.parse(text) as { error?: unknown }).error ?? text)
  } catch {
    return text
  }
}

export function ollamaProvider(options: OllamaProviderOptions): ModelProvider {
  const baseUrl = (options.baseUrl || DEFAULT_OLLAMA_URL).replace(/\/+$/, '')
  const doFetch = options.fetch ?? fetch
  const maxTokens = options.maxTokens ?? 900
  const log = options.log ?? (() => {})

  return {
    name: 'ollama',
    model: options.model,
    systemPrompt: options.systemPrompt ?? SYSTEM_PROMPT_LOCAL,
    describePrompt: options.systemPrompt ? DESCRIBE_RULES : DESCRIBE_RULES_LOCAL,
    lenientToolInput: true,
    tidyThai: true,
    guardMemory: true,
    routeDescriptions: true,
    routeOpenRecommendations: true,
    readsAsks: true,
    isFinalError: (err) => err instanceof OllamaError && err.status >= 400 && err.status < 500,

    start(init: SessionInit): ModelSession {
      const tools = init.tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } }))
      const toolNames = init.tools.map((t) => t.name)
      // The system message and the tools are the same bytes for every request, so the model server keeps
      // them evaluated between replies (thousands of tokens it does not read again). What changes per
      // request (date, page, signed in or not) therefore travels with the visitor's newest message.
      const system = init.system

      // Keep the newest turns that fit: Ollama drops the overflow without saying so, and it may drop the wrong end.
      const budget = options.numCtx - maxTokens - estimateTokens(system) - estimateTokens(init.context) - estimateTokens(JSON.stringify(tools)) - 256
      const turns = [...init.turns]
      const cost = () => turns.reduce((n, t) => n + estimateTokens(t.text) + 8, 0)
      let dropped = 0
      while (turns.length > 1 && cost() > budget) {
        turns.shift()
        dropped++
      }
      while (turns.length > 1 && turns[0].role !== 'user') {
        turns.shift()
        dropped++
      }
      if (dropped) log({ at: 'history_trimmed', dropped, kept: turns.length, num_ctx: options.numCtx })

      const newest = turns.map((t) => t.role).lastIndexOf('user')
      const messages: OllamaMessage[] = [
        { role: 'system', content: system },
        ...turns.map((t, i) => ({ role: t.role, content: i === newest ? `${init.context}\n\n# The visitor's message\n${t.text}` : t.text })),
      ]
      let last: OllamaMessage | null = null
      let callCount = 0
      let sendThink = true

      return {
        async turn({ allowTools, onText, signal }): Promise<ModelTurn> {
          // Results of earlier tool rounds are the first thing to go when the window fills up: the model has
          // already read them, and Ollama would otherwise cut the prompt wherever it likes.
          const room = options.numCtx - maxTokens - estimateTokens(JSON.stringify(tools)) - 128
          const size = () => messages.reduce((n, m) => n + estimateTokens(m.content) + 8, 0)
          const lastAssistant = messages.map((m) => m.role).lastIndexOf('assistant')
          for (let i = 0; i < lastAssistant && size() > room; i++) {
            if (messages[i].role !== 'tool' || messages[i].content === OLDER_RESULT) continue
            messages[i] = { ...messages[i], content: OLDER_RESULT }
            log({ at: 'tool_result_dropped', num_ctx: options.numCtx })
          }

          const request = (withThink: boolean) =>
            doFetch(`${baseUrl}/api/chat`, {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              signal,
              body: JSON.stringify({
                model: options.model,
                messages,
                stream: true,
                ...(withThink ? { think: options.think ?? false } : {}),
                ...(allowTools ? { tools } : {}),
                options: { num_ctx: options.numCtx, ...(options.numGpu != null ? { num_gpu: options.numGpu } : {}), num_predict: maxTokens, temperature: options.temperature ?? 0.3 },
                ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
              }),
            })
          let response = await request(sendThink)
          if (response.status === 400 && sendThink) {
            // A model without a thinking mode refuses the `think` field: ask again without it, and remember.
            const text = await response.text().catch(() => '')
            if (!/think/i.test(text)) throw new OllamaError(400, errorText(text) || 'Ollama answered 400')
            sendThink = false
            response = await request(false)
          }
          if (!response.ok || !response.body) {
            const detail = errorText(await response.text().catch(() => ''))
            throw new OllamaError(response.status || 502, detail || `Ollama answered ${response.status}`)
          }

          const gate = new TextGate(onText, toolNames)
          const calls: ModelToolCall[] = []
          const rawCalls: { function: { name: string; arguments: unknown } }[] = []
          let final: OllamaChunk | null = null

          const take = (line: string) => {
            const text = line.trim()
            if (!text) return
            const chunk = JSON.parse(text) as OllamaChunk
            if (chunk.error !== undefined) throw new OllamaError(500, String(chunk.error).slice(0, 300))
            if (typeof chunk.message?.content === 'string') gate.push(chunk.message.content)
            for (const call of chunk.message?.tool_calls ?? []) {
              const name = typeof call.function?.name === 'string' ? call.function.name : ''
              let input: unknown = call.function?.arguments ?? {}
              if (typeof input === 'string') {
                try {
                  input = JSON.parse(input)
                } catch {
                  // Left as text: the schema check refuses it and tells the model.
                }
              }
              calls.push({ id: `call_${++callCount}`, name, input })
              rawCalls.push({ function: { name, arguments: input } })
            }
            if (chunk.done) final = chunk
          }

          const reader = response.body.getReader()
          const decoder = new TextDecoder()
          let pending = ''
          try {
            for (;;) {
              const { done, value } = await reader.read()
              if (done) break
              pending += decoder.decode(value, { stream: true })
              let nl: number
              while ((nl = pending.indexOf('\n')) >= 0) {
                take(pending.slice(0, nl))
                pending = pending.slice(nl + 1)
              }
            }
            take(pending)
          } finally {
            reader.cancel().catch(() => {})
          }
          // No closing chunk: the connection broke or Ollama stopped. The caller may issue the turn again.
          const closing = final as OllamaChunk | null
          if (!closing) throw new Error('The model stream ended before it was complete')

          gate.end(calls.length > 0)
          last = { role: 'assistant', content: gate.raw, ...(rawCalls.length ? { tool_calls: rawCalls } : {}) }
          const usage = { input: closing.prompt_eval_count ?? 0, output: closing.eval_count ?? 0, cache_read: 0, cache_write: 0 }
          if (usage.input + usage.output > options.numCtx * 0.95) log({ at: 'context_full', tokens: usage.input + usage.output, num_ctx: options.numCtx })

          if (calls.length && allowTools) return { stop: 'tool_use', toolCalls: calls, usage, model: options.model }
          if (gate.bad || calls.length) return { stop: 'bad_tool_call', toolCalls: [], usage, model: options.model }
          return { stop: closing.done_reason === 'length' ? 'max_tokens' : 'end', toolCalls: [], usage, model: options.model }
        },

        toolResults(results) {
          if (last) messages.push(last)
          for (const r of results) messages.push({ role: 'tool', tool_name: r.name, content: r.content })
          last = null
        },

        seed(call, result) {
          messages.push({ role: 'assistant', content: '', tool_calls: [{ function: { name: call.name, arguments: (call.input ?? {}) as Record<string, unknown> } }] })
          messages.push({ role: 'tool', tool_name: result.name, content: result.content })
        },

        async extract({ note, schema, signal }) {
          // A model that always reasons would spend the whole answer on it.
          if (options.think || messages[messages.length - 1].role !== 'user') return null
          // The same messages, tools and options as the reply, with the note at the very end: all but the last few
          // lines stays evaluated on the model server and is not read a second time.
          const asked = messages.map((m, i) => (i === messages.length - 1 ? { ...m, content: `${m.content}\n\n${note}` } : m))
          const response = await doFetch(`${baseUrl}/api/chat`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            signal,
            body: JSON.stringify({
              model: options.model,
              messages: asked,
              stream: false,
              ...(sendThink ? { think: false } : {}),
              tools,
              format: schema,
              options: { num_ctx: options.numCtx, ...(options.numGpu != null ? { num_gpu: options.numGpu } : {}), num_predict: 260, temperature: 0 },
              ...(options.keepAlive ? { keep_alive: options.keepAlive } : {}),
            }),
          })
          if (!response.ok) {
            await response.text().catch(() => '')
            return null
          }
          const answer = (await response.json()) as OllamaChunk
          if (answer.done_reason === 'length' || typeof answer.message?.content !== 'string') return null
          return JSON.parse(answer.message.content) as unknown
        },

        reject(note) {
          if (last) messages.push({ role: 'assistant', content: last.content })
          messages.push({ role: 'user', content: note })
          last = null
        },
      }
    },
  }
}
