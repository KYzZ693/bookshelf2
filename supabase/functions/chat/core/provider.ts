// The seam between the tool loop and whichever model answers. The loop (loop.ts) speaks only this
// interface: one streamed model turn in, text deltas and complete tool calls out, plus why it stopped.
// providers/anthropic.ts (Claude, the Edge Function) and providers/ollama.ts (a local model) implement it.
import type { ChatTurn } from '../../_shared/chat-contract.ts'

/** A tool as every provider can take it: the input schema is plain JSON Schema. */
export interface ToolSpec {
  name: string
  description: string
  schema: Record<string, unknown>
}

export interface ModelToolCall {
  id: string
  name: string
  /** Parsed arguments, not yet validated: tools.ts checks them against the schema before running. */
  input: unknown
}

/**
 * end: the reply is finished. tool_use: run toolCalls and call turn() again. max_tokens: cut short.
 * refusal: the model declined. bad_tool_call: the model wrote a tool call as text; nothing can run
 * and the text is not a reply (the loop counts it as a failed round).
 */
export type ModelStop = 'end' | 'tool_use' | 'max_tokens' | 'refusal' | 'bad_tool_call'

export interface ModelUsage {
  input: number
  output: number
  cache_read: number
  cache_write: number
}

export interface ModelTurn {
  stop: ModelStop
  toolCalls: ModelToolCall[]
  usage: ModelUsage
  /** The model that actually answered, when the provider reports it. */
  model?: string
  refusalCategory?: string | null
}

export interface ModelToolResult {
  id: string
  name: string
  /** JSON text of the tool's result. */
  content: string
  isError: boolean
}

export interface TurnOptions {
  /** false on the call after the last tool round: the model must answer in words. */
  allowTools: boolean
  /** Reply text for the visitor, as it arrives. */
  onText: (delta: string) => void
  signal?: AbortSignal
}

/** One reply's conversation with the model. It owns the history in the provider's own format. */
export interface ModelSession {
  /** Runs one model turn. A turn that throws leaves the history untouched, so it can be issued again. */
  turn(options: TurnOptions): Promise<ModelTurn>
  /** Adds the last turn (as the model wrote it) and the results of its tool calls to the history. */
  toolResults(results: ModelToolResult[]): void
  /** Adds the last turn and a note saying why it could not be used (see bad_tool_call). */
  reject(note: string): void
  /**
   * Adds a tool call the loop made itself, before the model's first turn, and its result: the model
   * then answers as if it had asked. Only providers that route (routeDescriptions, routeOpenRecommendations) need it.
   */
  seed?(call: ModelToolCall, result: ModelToolResult): void
  /**
   * Asks for one small JSON object about the conversation as it stands, without adding anything to the history.
   * Resolves to the parsed value (not yet checked: see intent.ts), or null when the model gave none.
   */
  extract?(options: ExtractOptions): Promise<unknown>
}

export interface ExtractOptions {
  /** What to read and how to fill the object. Goes after the visitor's newest message. */
  note: string
  /** JSON Schema of the object. */
  schema: Record<string, unknown>
  signal?: AbortSignal
}

export interface SessionInit {
  /** The stable system prompt. */
  system: string
  /** Per-request facts (date, page, signed in or not). */
  context: string
  /** The conversation, first turn from the visitor, blank turns removed. */
  turns: ChatTurn[]
  tools: ToolSpec[]
}

export interface ModelProvider {
  name: string
  /** For the usage log line. */
  model: string
  /** A shorter system prompt for models that cannot follow the full one; undefined = the full prompt. */
  systemPrompt?: string
  /** The rules added to the system prompt when find_by_description is offered; undefined = the full wording. */
  describePrompt?: string
  /** true = put near-miss tool arguments back into shape and explain refused ones in words (small models). */
  lenientToolInput?: boolean
  /**
   * true = when the visitor plainly describes a book they cannot name, the loop calls find_by_description
   * itself before the model's first turn (small models answer such a message from memory instead).
   */
  routeDescriptions?: boolean
  /**
   * true = when the visitor asks for a recommendation and names no preference ("แนะนำอะไรก็ได้"), the loop
   * calls recommend itself before the model's first turn (a small model otherwise makes titles up).
   */
  routeOpenRecommendations?: boolean
  /**
   * true = asks for a recommendation or a book from its description are read in code (and by extract() where code
   * cannot) and searched before the model's first turn. Claude fills the tool's arguments well by itself.
   */
  readsAsks?: boolean
  /** true = a reply given without any tool is read before the visitor sees it, and sent back when it states catalog facts (memoryGuard.ts). */
  guardMemory?: boolean
  /** true = take ครับ / ค่ะ out of the reply as it streams (small models add them against the rules). */
  tidyThai?: boolean
  start(init: SessionInit): ModelSession
  /** true for errors that a second attempt cannot fix (bad key, bad request, model not found). */
  isFinalError(err: unknown): boolean
}
