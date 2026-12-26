import { memo, useLayoutEffect, useRef, type ReactNode, type RefObject } from 'react'
import { ArrowRight, ArrowUp } from 'lucide-react'
import { onPhone, peekChat } from '@/lib/chatStore'
import { chat, draft, MAX_CHARS, retry, stop, type ChatMsg, type SendEnv } from '@/lib/chatSession'
import { thaiConversation, wordsFor, type ChatWords } from '@/lib/chatText'
import { useStore } from '@/lib/store'
import { ChatCards } from './ChatCards'
import { ReplyFeedback, useCloseForms } from './ChatFeedbackForm'
import { ChatMarkdown } from './ChatMarkdown'
import { focusComposer, takeDraft } from './useBooky'

interface ThreadProps {
  env: SendEnv
  navigate: (to: string) => void
  /** Shown before the first message. */
  empty: ReactNode
  /** The full page keeps results on the shelf at the side: a reply then points there instead of listing its cards. */
  cardsAs?: (m: ChatMsg) => ReactNode
  coverPx?: number
  hidden?: boolean
}

/** Space kept above the question when a long reply is followed. */
const ABOVE = 12

/** The transcript, following the newest text unless the visitor scrolled up. Used by the panel and the /ask page. */
export function ChatThread({ env, navigate, empty, cardsAs, coverPx, hidden }: ThreadProps) {
  const { msgs, streaming, status, announce, convId } = useStore(chat)
  const scrollRef = useRef<HTMLDivElement>(null)
  const words = wordsFor(thaiConversation(msgs))
  useCloseForms(convId)

  // Follows the newest text until its question reaches the top, and stops there: the answer and the best match are read
  // from the top, not from the last card up. A question just sent, and a conversation just opened, start that way
  // wherever the last one was left.
  const stick = useRef(true)
  const setTo = useRef(-1)
  const seen = useRef({ streaming, convId, hidden })
  useLayoutEffect(() => {
    const was = seen.current
    const fresh = (streaming && !was.streaming) || convId !== was.convId || (!!was.hidden && !hidden)
    seen.current = { streaming, convId, hidden }
    if (fresh) stick.current = true
    const el = scrollRef.current
    if (!el || hidden || !stick.current) return
    const bottom = el.scrollHeight - el.clientHeight
    const questions = el.querySelectorAll('.chat-turn--user')
    const question = questions[questions.length - 1]
    const top = question ? el.scrollTop + question.getBoundingClientRect().top - el.getBoundingClientRect().top - ABOVE : bottom
    // Someone who went on to the end of a long reply themselves is followed there.
    el.scrollTop = !fresh && el.scrollTop > top + 2 ? bottom : Math.min(bottom, top)
    setTo.current = el.scrollTop
  }, [msgs, status, hidden, streaming, convId])

  return (
    <>
      <div
        ref={scrollRef}
        className="chat-scroll"
        hidden={hidden}
        onScroll={(e) => {
          const el = e.currentTarget
          if (Math.abs(el.scrollTop - setTo.current) < 2) return // our own scrolling
          stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
        }}
      >
        {msgs.length === 0 ? (
          empty
        ) : (
          <div className="chat-thread">
            {msgs.map((m, i) => {
              const last = i === msgs.length - 1
              const live = streaming && last
              return <Turn key={m.id} m={m} live={live} status={live ? status : null} isLast={last} env={env} navigate={navigate} words={words} cardsAs={cardsAs} coverPx={coverPx} />
            })}
          </div>
        )}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {announce}
      </div>
    </>
  )
}

const Turn = memo(function Turn({
  m,
  live,
  status,
  isLast,
  env,
  navigate,
  words,
  cardsAs,
  coverPx,
}: {
  m: ChatMsg
  live: boolean
  status: string | null
  isLast: boolean
  env: SendEnv
  navigate: (to: string) => void
  words: ChatWords
  cardsAs?: (m: ChatMsg) => ReactNode
  coverPx?: number
}) {
  if (m.role === 'user') {
    return (
      <div className="chat-turn chat-turn--user">
        <p>{m.text}</p>
      </div>
    )
  }
  const showStatus = live && (status || !m.text)
  const finished = !live && !m.error && !m.stopped && !!(m.text.trim() || m.cards.length)
  return (
    <div className="chat-turn chat-turn--bot">
      {m.text && <ChatMarkdown text={m.text} />}
      {cardsAs ? cardsAs(m) : <ChatCards m={m} words={words} env={env} coverPx={coverPx} />}
      {m.actions.map((a, i) => (
        <button
          key={`${a.path}-${i}`}
          type="button"
          className="chat-action"
          onClick={() => {
            peekChat()
            navigate(a.path)
          }}
        >
          <span>{a.label}</span>
          <ArrowRight size={18} aria-hidden />
        </button>
      ))}
      {showStatus && (
        <p className="chat-status">
          {(status ?? 'Thinking').replace(/\s*(…|\.{2,})\s*$/, '')}
          <span className="chat-dots" aria-hidden>
            <i>.</i>
            <i>.</i>
            <i>.</i>
          </span>
        </p>
      )}
      {m.stopped && <p className="chat-note">Stopped.</p>}
      {m.error && (
        <div className="chat-error" role="alert">
          <p>{m.error.message}</p>
          {isLast && !live && (
            <button type="button" className="chat-textbtn" onClick={() => retry(env)}>
              Try again
            </button>
          )}
        </div>
      )}
      {finished && <ReplyFeedback m={m} words={words} env={env} />}
    </div>
  )
})

export function Starters({ items, submit }: { items: string[]; submit: (text: string) => void }) {
  return (
    <ul className="chat-starters">
      {items.map((s) => (
        <li key={s}>
          <button type="button" onClick={() => submit(s)}>
            <span>{s}</span>
            <ArrowRight size={16} aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  )
}

/** The message box; grows to five lines. Its text is shared, so half a question survives expanding the panel. */
export function Composer({ id, inputRef, submit, hidden, children }: { id?: string; inputRef: RefObject<HTMLTextAreaElement | null>; submit: (text: string) => void; hidden?: boolean; children?: ReactNode }) {
  const { streaming } = useStore(chat)
  const text = useStore(draft)
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el || hidden) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 145)}px`
  }, [text, hidden, inputRef])

  return (
    <form
      className="chat-composer"
      hidden={hidden}
      onSubmit={(e) => {
        e.preventDefault()
        if (!streaming) submit(takeDraft())
      }}
    >
      {children}
      <div className="chat-composer__row">
        <textarea
          id={id}
          ref={inputRef}
          value={text}
          rows={1}
          maxLength={MAX_CHARS}
          onChange={(e) => draft.set(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
          placeholder="Ask about a book or a page"
          aria-label="Message to Booky"
          enterKeyHint="send"
        />
        {streaming && (
          <button
            type="button"
            className="chat-stop"
            onClick={() => {
              stop()
              if (!onPhone()) focusComposer(inputRef.current) // this button goes away
            }}
          >
            Stop
          </button>
        )}
        <button type="submit" className="chat-send" disabled={streaming || !text.trim()} aria-label="Send">
          <ArrowUp size={20} aria-hidden />
        </button>
      </div>
      {text.length > 700 && (
        <p className="chat-count" aria-live="polite">
          {text.length}/{MAX_CHARS}
        </p>
      )}
    </form>
  )
}
