// One chat reply: validate, rate-limit, then the manual tool loop over a model provider (provider.ts),
// streaming ChatEvents through `emit`. Always ends with exactly one `done` or `error`.
import type { ChatAction, ChatCard, ChatErrorCode, ChatEvent, ChatRequest } from '../../_shared/chat-contract.ts'
import type { ChatDeps, Emit } from './types.ts'
import { MAX_TOOL_ROUNDS, rateLimitedMessage } from './limits.ts'
import { looksLikeDescription } from './describe.ts'
import type { ModelProvider, ModelToolCall, ModelToolResult, ModelTurn } from './provider.ts'
import { anthropicProvider } from './providers/anthropic.ts'
import { looksLikeOpenRecommendation } from './recommendScore.ts'
import { DESCRIBE_RULES, SYSTEM_PROMPT, requestContext, withDescribeRules } from './systemPrompt.ts'
import { ThaiTidy, hasParticle } from './tidy.ts'
import type { ToolContext, ToolOutcome } from './tools.ts'
import { runTool, statusLabel, toolSpecs } from './tools.ts'
import type { Lang } from './util.ts'
import { bangkokToday, detectLang } from './util.ts'
import { validateRequest } from './validate.ts'

export { FALLBACK_BETA, MAX_TOKENS } from './providers/anthropic.ts'

const MESSAGES: Record<Exclude<ChatErrorCode, 'rate_limited'>, Record<Lang, string>> = {
  too_long: {
    th: 'ข้อความยาวเกินไป (ไม่เกิน 800 ตัวอักษรต่อข้อความ) หรือบทสนทนายาวเกินไป ลองย่อข้อความ หรือเริ่มบทสนทนาใหม่',
    en: 'That message is too long (800 characters at most), or the conversation has grown too long. Shorten it, or start a new conversation.',
  },
  bad_request: {
    th: 'อ่านคำถามนี้ไม่ได้ ลองพิมพ์ใหม่อีกครั้ง',
    en: 'That request could not be read. Please try sending it again.',
  },
  unavailable: {
    th: 'ตอนนี้บรรณารักษ์ยังตอบไม่ได้ ลองใหม่อีกครั้งในอีกสักครู่',
    en: 'The Librarian cannot answer right now. Please try again in a moment.',
  },
  refused: {
    th: 'เรื่องนี้ช่วยไม่ได้ ลองถามเกี่ยวกับหนังสือในแคตตาล็อก หนังสือออกใหม่ ชั้นหนังสือของคุณ หรือวิธีใช้เว็บไซต์ได้เลย',
    en: 'I can’t help with that. Ask me about books in the catalog, new releases, your shelf, or how the site works.',
  },
}

const NO_TEXT: Record<'action' | 'cards' | 'none', Record<Lang, string>> = {
  action: { th: 'หน้านี้น่าจะตรงกับที่ต้องการ', en: 'This page should be what you are looking for.' },
  cards: { th: 'นี่คือสิ่งที่พบในแคตตาล็อก', en: 'Here is what the catalog has.' },
  none: { th: 'ยังหาคำตอบให้ไม่ได้ในตอนนี้ ลองถามอีกครั้ง หรือถามให้เจาะจงขึ้น', en: 'I could not work out an answer just now. Please ask again, or be a little more specific.' },
}

/** Sent back to a model that wrote a tool call as text (see provider.ts, bad_tool_call). */
const BAD_TOOL_CALL_NOTE =
  'Your last message wrote a tool call as text, so nothing ran and the visitor saw nothing. To use a tool, make a real tool call. Otherwise answer the visitor now in plain words.'

/**
 * Ends the reply with an `error` event. The entry may throw one from deps.acquire (for example when its
 * queue is full) with its own message for the visitor; without a message the standard one is used.
 */
export class ChatStop extends Error {
  code: ChatErrorCode
  visitorMessage: string | undefined
  constructor(code: ChatErrorCode, visitorMessage?: string) {
    super(code)
    this.code = code
    this.visitorMessage = visitorMessage
  }
}
const Stop = ChatStop

/** The model behind this reply: the entry's own provider, or Claude built from deps.anthropic + deps.model. */
function providerOf(deps: ChatDeps): ModelProvider {
  if (deps.provider) return deps.provider
  if (!deps.anthropic || !deps.model) throw new Stop('unavailable')
  return anthropicProvider({ client: deps.anthropic, model: deps.model, isApiError: deps.isApiError, eagerToolInput: deps.eagerToolInput })
}

/**
 * Runs one reply. `body` is the parsed JSON request (unknown until validated). Never throws: every
 * failure is reported as an `error` event, and server-side through deps.log without any visitor text.
 */
export async function runChat(body: unknown, deps: ChatDeps, emit: Emit): Promise<void> {
  const log = deps.log ?? (() => {})
  let finished = false
  const send = (event: ChatEvent) => {
    if (finished) return
    if (event.type === 'done' || event.type === 'error') finished = true
    emit(event)
  }

  const checked = validateRequest(body)
  if (!checked.ok) {
    send({ type: 'error', code: checked.code, message: MESSAGES[checked.code][detectLang(checked.lastText ?? '', checked.locale)] })
    return
  }
  const request = checked.request
  const lang = detectLang(request.turns[request.turns.length - 1].text, request.locale)
  const fail = (code: Exclude<ChatErrorCode, 'rate_limited'>) => send({ type: 'error', code, message: MESSAGES[code][lang] })

  try {
    if (deps.limiter && deps.subject) {
      let allowed: boolean
      try {
        allowed = await deps.limiter.take(deps.subject, deps.rateLimit ?? 15)
      } catch (e) {
        // Fail closed: without the counter there is nothing between a script and the model bill.
        log({ at: 'rate_limit', error: errorName(e), code: (e as { code?: unknown } | null)?.code ?? null })
        throw new Stop('unavailable')
      }
      if (!allowed) {
        send({ type: 'error', code: 'rate_limited', message: rateLimitedMessage(lang, deps.now(), deps.userId !== null) })
        return
      }
    }
    // The entry's turn-taking (a queue in front of one GPU). It may report the place in line as status events.
    if (deps.acquire) await deps.acquire({ lang, status: (label) => send({ type: 'status', label }) })
    await reply(request, lang, deps, send, log)
    send({ type: 'done' })
  } catch (e) {
    if (deps.signal?.aborted) {
      finished = true // the visitor pressed Stop or left: nobody is listening
      return
    }
    if (e instanceof Stop) {
      if (e.code === 'rate_limited') return
      if (e.visitorMessage) send({ type: 'error', code: e.code, message: e.visitorMessage })
      else fail(e.code)
      return
    }
    log({ at: 'reply', error: errorName(e), status: (e as { status?: unknown } | null)?.status ?? null, code: (e as { code?: unknown } | null)?.code ?? null })
    fail('unavailable')
  }
}

const errorName = (e: unknown) => (e instanceof Error ? e.name : typeof e)

async function reply(
  request: ChatRequest,
  lang: Lang,
  deps: ChatDeps,
  send: Emit,
  log: (entry: Record<string, unknown>) => void,
): Promise<void> {
  const provider = providerOf(deps)
  const today = bangkokToday(deps.now())
  const describe = deps.describe ?? null
  const ctx: ToolContext = { db: deps.db, userId: deps.userId, today, lang, describe, titles: deps.titles ?? null }

  // The model wants the first message from the user: a transcript that starts with a reply loses that reply.
  const turns = [...request.turns]
  while (turns.length && turns[0].role !== 'user') turns.shift()

  const session = provider.start({
    // The description rules are part of the prompt only when the tool is offered: a stable text either way.
    system: describe ? withDescribeRules(provider.systemPrompt ?? SYSTEM_PROMPT, provider.describePrompt ?? DESCRIBE_RULES) : (provider.systemPrompt ?? SYSTEM_PROMPT),
    context: requestContext({ today, signedIn: deps.userId !== null, page: request.page, locale: request.locale }),
    turns: turns.filter((t) => t.text.trim()),
    tools: toolSpecs({ describe: describe !== null }),
  })

  const seenCards = new Set<string>()
  const seenActions = new Set<string>()
  let autoOpened = false
  let anyText = false
  let anyCards = false
  let endsWithNewline = true
  // Small models add ครับ / ค่ะ against the rules. They are taken out as the text streams, unless the page
  // or a tool result of this reply contains one (a title may), in which case the text is left alone.
  const tidy = provider.tidyThai && !hasParticle(request.page.title ?? '') ? new ThaiTidy() : null
  const usage = { input: 0, output: 0, cache_read: 0, cache_write: 0 }

  /** Sends a tool's cards and page button to the visitor and gives back what the model reads. */
  const deliver = (t: ModelToolCall, outcome: ToolOutcome): ModelToolResult => {
    const fresh: ChatCard[] = []
    for (const card of outcome.cards ?? []) {
      const key = `${card.kind}:${card.id}`
      if (seenCards.has(key)) continue
      seenCards.add(key)
      fresh.push(card)
    }
    if (fresh.length) {
      anyCards = true
      send({ type: 'cards', cards: fresh })
    }
    if (outcome.action && !seenActions.has(outcome.action.path)) {
      seenActions.add(outcome.action.path)
      // One page can open by itself per reply; a second "auto" becomes a button.
      const action: ChatAction = { ...outcome.action, auto: outcome.action.auto && !autoOpened }
      autoOpened = autoOpened || action.auto
      send({ type: 'action', action })
    }
    const content = JSON.stringify(outcome.result)
    if (tidy && hasParticle(content)) tidy.off()
    return { id: t.id, name: t.name, content, isError: outcome.isError === true }
  }

  let toolRounds = 0
  let retries = 0

  // A visitor who plainly describes a book they cannot name: the search runs before the model's first turn.
  // The same for a request to recommend "anything": the picks come from the catalog, not from the model's memory.
  const asked = turns.length ? turns[turns.length - 1] : null
  const routed: ModelToolCall | null =
    !session.seed || asked?.role !== 'user'
      ? null
      : describe && provider.routeDescriptions && looksLikeDescription(asked.text)
        ? { id: 'routed_1', name: 'find_by_description', input: { description: asked.text.trim().slice(0, 600) } }
        : provider.routeOpenRecommendations && looksLikeOpenRecommendation(asked.text)
          ? { id: 'routed_1', name: 'recommend', input: { like: [], genres: [], item_type: null, completed_only: false, max_volumes: null, publisher: null } }
          : null
  if (routed && session.seed) {
    const call = routed
    send({ type: 'status', label: statusLabel(call.name, call.input, lang) })
    const outcome = await runTool(call.name, call.input, ctx, { lenient: true })
    if (!outcome.isError) {
      session.seed(call, deliver(call, outcome))
      toolRounds++
      log({ at: 'routed', tool: call.name })
    }
  }

  for (;;) {
    // After the last tool round the model has to answer in words.
    const lastCall = toolRounds >= MAX_TOOL_ROUNDS
    let textThisCall = false
    let turn: ModelTurn
    const say = (delta: string) => {
      if (!delta) return
      if (!textThisCall && anyText && !endsWithNewline) send({ type: 'delta', text: '\n\n' })
      textThisCall = true
      anyText = true
      endsWithNewline = delta.endsWith('\n')
      send({ type: 'delta', text: delta })
    }
    try {
      turn = await session.turn({
        allowTools: !lastCall,
        signal: deps.signal,
        onText: (delta) => say(tidy ? tidy.push(delta) : delta),
      })
      if (tidy) say(tidy.end())
    } catch (e) {
      tidy?.reset()
      // Final errors (auth, rate limit, bad request, overloaded after the SDK's own retries) end the reply.
      // Anything else is an unparseable tool input or a dropped connection: re-issue the turn once,
      // unless text already reached the visitor.
      if (deps.signal?.aborted || provider.isFinalError(e) || textThisCall || retries >= 1) throw e
      retries++
      continue
    }
    usage.input += turn.usage.input
    usage.output += turn.usage.output
    usage.cache_read += turn.usage.cache_read
    usage.cache_write += turn.usage.cache_write

    if (turn.stop === 'refusal') {
      log({ at: 'refusal', category: turn.refusalCategory ?? null, model: turn.model ?? provider.model })
      throw new Stop('refused')
    }
    if (turn.stop === 'bad_tool_call' && !lastCall) {
      // A failed round: it counts against the cap, and the model is told what went wrong.
      toolRounds++
      retries = 0
      log({ at: 'bad_tool_call', model: provider.model, round: toolRounds })
      session.reject(BAD_TOOL_CALL_NOTE)
      continue
    }
    if (turn.stop !== 'tool_use' || turn.toolCalls.length === 0 || lastCall) break

    toolRounds++
    retries = 0
    const calls = turn.toolCalls
    for (const t of calls) send({ type: 'status', label: statusLabel(t.name, t.input, lang) })

    const lenient = provider.lenientToolInput === true
    const outcomes: ToolOutcome[] = await Promise.all(calls.map((t) => runTool(t.name, t.input, ctx, { lenient })))

    session.toolResults(calls.map((t, i) => deliver(t, outcomes[i])))
  }

  if (!anyText) send({ type: 'delta', text: NO_TEXT[seenActions.size ? 'action' : anyCards ? 'cards' : 'none'][lang] })
  log({ at: 'done', provider: provider.name, model: provider.model, tool_rounds: toolRounds, signed_in: deps.userId !== null, ...usage })
}
