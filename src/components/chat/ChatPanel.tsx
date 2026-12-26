import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { matchPath, useLocation, useNavigate } from 'react-router-dom'
import { ArrowLeft, ArrowRight, ArrowUp, ChevronUp, History, X } from 'lucide-react'
import { chatUi, closeChat, onPhone, PANEL_ID, peekChat, takePending, openChat } from '@/lib/chatStore'
import { MAX_CHARS, bindHistoryUser, chat, clearChat, openConversation, retry, send, stop, type ChatMsg, type SendEnv } from '@/lib/chatSession'
import { useStore } from '@/lib/store'
import { useAuth } from '@/contexts/AuthContext'
import type { ChatPageContext } from '@/types/chat'
import { ChatCards } from './ChatCards'
import { ChatHistory } from './ChatHistory'
import { ChatMarkdown } from './ChatMarkdown'
import './chat.css'

const STARTERS = [
  'แนะนำมังงะแฟนตาซีที่จบแล้ว',
  'สัปดาห์นี้มีอะไรออกใหม่',
  'Witch Watch ออกถึงเล่มไหนแล้ว',
  'เพิ่มหนังสือเข้า wishlist ยังไง',
]

function pageContext(pathname: string, search: string): ChatPageContext {
  const ctx: ChatPageContext = { path: pathname + search }
  const series = matchPath('/series/:id', pathname)
  const book = matchPath('/book/:id', pathname)
  const merch = matchPath('/merch/:id', pathname)
  if (series) ctx.seriesId = series.params.id
  if (book) ctx.bookId = book.params.id
  if (merch) ctx.merchId = merch.params.id
  const title = document.title.trim().slice(0, 120)
  if (title) ctx.title = title
  return ctx
}

/** The four starter prompts; on a series or book page one of them is about that page. */
function startersFor(pathname: string): string[] {
  const list = [...STARTERS]
  if (matchPath('/book/:id', pathname)) list[3] = 'เล่มนี้มีฉบับพิเศษไหม'
  else if (matchPath('/series/:id', pathname)) list[3] = 'ซีรีส์นี้ออกถึงเล่มไหนแล้ว'
  else if (matchPath('/merch/:id', pathname)) list[3] = 'ชิ้นนี้เป็นของซีรีส์ไหน'
  return list
}

const plain = (t: string) =>
  t
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/\*\*/g, '')
    .replace(/^\s*[-*•]\s+/gm, '')
    .replace(/\s+/g, ' ')
    .trim()

export default function ChatPanel() {
  const { mode, pending } = useStore(chatUi)
  const { msgs, streaming, status, announce, convId, convs } = useStore(chat)
  const { user, initializing } = useAuth()
  const [view, setView] = useState<'chat' | 'history'>('chat')
  const historyBtn = useRef<HTMLButtonElement>(null)
  const historyHead = useRef<HTMLHeadingElement>(null)
  const userId = user?.id ?? null
  const [ready, setReady] = useState(false)
  const { pathname, search } = useLocation()
  const navigate = useNavigate()

  const sheetRef = useRef<HTMLElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const scrollRef = useRef<HTMLDivElement>(null)
  const stick = useRef(true)
  const [draft, setDraft] = useState('')

  // One stable env for the session module; it always sees the current location.
  const here = useRef({ pathname, search })
  here.current = { pathname, search }
  const env = useMemo<SendEnv>(
    () => ({
      page: () => pageContext(here.current.pathname, here.current.search),
      onAutoNavigate: (path) => {
        peekChat()
        navigate(path)
      },
    }),
    [navigate],
  )

  const submit = useCallback(
    (text: string) => {
      const t = text.trim()
      if (!t) return
      stick.current = true
      send(t, env)
    },
    [env],
  )

  // History is per account: bind once the session is known (a different user gets their own list).
  useLayoutEffect(() => {
    if (initializing) return
    bindHistoryUser(userId)
    setReady(true)
    setView('chat')
  }, [initializing, userId])

  // Where focus goes after the view changes: the list heading, or back to the History button / composer.
  const focusAfter = useRef<'heading' | 'button' | 'composer' | null>(null)
  const showHistory = () => {
    focusAfter.current = 'heading'
    setView('history')
  }
  const leaveHistory = (focus: 'button' | 'composer' = 'button') => {
    focusAfter.current = focus
    setView('chat')
  }
  useEffect(() => {
    const f = focusAfter.current
    focusAfter.current = null
    if (f === 'heading') historyHead.current?.focus({ preventScroll: true })
    else if (f === 'button') historyBtn.current?.focus({ preventScroll: true })
    else if (f === 'composer') (onPhone() ? sheetRef.current : inputRef.current)?.focus({ preventScroll: true })
  }, [view])

  // A closed panel reopens on the conversation, not on the list.
  useEffect(() => {
    if (mode === 'closed') setView('chat')
  }, [mode])

  // A question typed in a search box.
  const handled = useRef(0)
  useEffect(() => {
    if (!ready || !pending || handled.current === pending.id) return
    handled.current = pending.id
    takePending(pending.id)
    setView('chat')
    submit(pending.text)
  }, [ready, pending, submit])

  // Focus: into the composer on desktop when the panel opens (the sheet itself on phones, so the keyboard stays down).
  const prevMode = useRef<typeof mode>('closed')
  useEffect(() => {
    if (mode === 'open' && prevMode.current !== 'open') {
      if (onPhone()) sheetRef.current?.focus({ preventScroll: true })
      else inputRef.current?.focus({ preventScroll: true })
    }
    prevMode.current = mode
  }, [mode])

  // Keep the newest text in view unless the visitor scrolled up.
  useLayoutEffect(() => {
    const el = scrollRef.current
    if (el && stick.current) el.scrollTop = el.scrollHeight
  }, [msgs, status, mode])

  // The composer grows to five lines.
  useLayoutEffect(() => {
    const el = inputRef.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${Math.min(el.scrollHeight, 145)}px`
  }, [draft, mode])

  // ---- phone: drag the header down to close ---------------------------------------------------------------------
  const drag = useRef<{ y: number; t: number; dy: number; id: number } | null>(null)
  const onDown = (e: React.PointerEvent<HTMLElement>) => {
    if (!onPhone() || mode !== 'open' || (e.target as HTMLElement).closest('button')) return
    drag.current = { y: e.clientY, t: e.timeStamp, dy: 0, id: e.pointerId }
    e.currentTarget.setPointerCapture(e.pointerId)
    sheetRef.current?.setAttribute('data-dragging', '')
  }
  const onMove = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    d.dy = Math.max(0, e.clientY - d.y)
    sheetRef.current?.style.setProperty('--drag', `${d.dy}px`)
  }
  const onUp = (e: React.PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d || d.id !== e.pointerId) return
    drag.current = null
    const el = sheetRef.current
    el?.removeAttribute('data-dragging')
    const fast = d.dy / Math.max(1, e.timeStamp - d.t) > 0.5
    if (d.dy > 90 || (fast && d.dy > 24)) closeChat()
    el?.style.removeProperty('--drag')
  }

  const lastReply = [...msgs].reverse().find((m) => m.role === 'assistant' && m.text.trim())
  const peekText = streaming ? 'Thinking…' : lastReply ? plain(lastReply.text) : 'Tap to continue'
  const over = draft.length > 700
  const starters = startersFor(pathname)
  const inert = mode === 'closed'

  return (
    <section
      ref={sheetRef}
      id={PANEL_ID}
      className="chat-sheet print:hidden"
      role="region"
      aria-label="Librarian"
      data-mode={mode}
      tabIndex={-1}
      inert={inert}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && mode === 'open' && !e.defaultPrevented) {
          e.stopPropagation()
          if (view === 'history') leaveHistory()
          else closeChat()
        }
      }}
    >
      <header className="chat-head" inert={mode === 'peek'} onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={onUp}>
        <span className="chat-grip" aria-hidden />
        {view === 'history' ? (
          <>
            <button type="button" className="chat-iconbtn chat-head__back" onClick={() => leaveHistory()} aria-label="Back to the conversation">
              <ArrowLeft size={20} aria-hidden />
            </button>
            <h2 ref={historyHead} className="chat-title" tabIndex={-1}>
              History
            </h2>
          </>
        ) : (
          <>
            <h2 className="chat-title">Librarian</h2>
            {msgs.length > 0 && (
              <button type="button" className="chat-textbtn" onClick={clearChat}>
                New conversation
              </button>
            )}
            <button ref={historyBtn} type="button" className="chat-iconbtn" onClick={showHistory} aria-label="History" title="History">
              <History size={20} aria-hidden />
            </button>
          </>
        )}
        <button type="button" className="chat-iconbtn" onClick={closeChat} aria-label="Close the Librarian">
          <X size={20} aria-hidden />
        </button>
      </header>

      <button type="button" className="chat-peek" tabIndex={mode === 'peek' ? 0 : -1} aria-hidden={mode !== 'peek'} inert={mode !== 'peek'} onClick={openChat}>
        <span className="chat-peek__label">Librarian</span>
        <span className="chat-peek__text">{peekText}</span>
        <ChevronUp size={20} aria-hidden />
        <span className="sr-only">Open the Librarian</span>
      </button>

      <div className="chat-body" inert={mode === 'peek'}>
        {view === 'history' && (
          <div className="chat-scroll">
            <ChatHistory
              convs={convs}
              currentId={convId}
              onOpen={(id) => {
                stick.current = true
                openConversation(id)
                leaveHistory('composer')
              }}
            />
          </div>
        )}
        <div
          ref={scrollRef}
          className="chat-scroll"
          hidden={view === 'history'}
          onScroll={(e) => {
            const el = e.currentTarget
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
          }}
        >
          {msgs.length === 0 ? (
            <div className="chat-empty">
              <p className="chat-empty__lede">Ask in Thai or English. I can recommend books, check a volume, take you to a page, or explain how Book Shelf works.</p>
              <ul className="chat-starters">
                {starters.map((s) => (
                  <li key={s}>
                    <button type="button" onClick={() => submit(s)}>
                      <span>{s}</span>
                      <ArrowRight size={16} aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <div className="chat-thread">
              {msgs.map((m, i) => (
                <Turn key={m.id} m={m} live={streaming && i === msgs.length - 1} status={status} isLast={i === msgs.length - 1} env={env} navigate={navigate} />
              ))}
            </div>
          )}
        </div>
        <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
          {announce}
        </div>

        <form
          className="chat-composer"
          hidden={view === 'history'}
          onSubmit={(e) => {
            e.preventDefault()
            if (streaming) return
            submit(draft)
            setDraft('')
          }}
        >
          <div className="chat-composer__row">
            <textarea
              ref={inputRef}
              value={draft}
              rows={1}
              maxLength={MAX_CHARS}
              onChange={(e) => setDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
                  e.preventDefault()
                  e.currentTarget.form?.requestSubmit()
                }
              }}
              placeholder="Ask about a book, a page, or how something works"
              aria-label="Message to the Librarian"
              enterKeyHint="send"
            />
            {streaming && (
              <button type="button" className="chat-stop" onClick={stop}>
                Stop
              </button>
            )}
            <button type="submit" className="chat-send" disabled={streaming || !draft.trim()} aria-label="Send">
              <ArrowUp size={20} aria-hidden />
            </button>
          </div>
          {over && (
            <p className="chat-count" aria-live="polite">
              {draft.length}/{MAX_CHARS}
            </p>
          )}
        </form>
      </div>
    </section>
  )
}

function Turn({
  m,
  live,
  status,
  isLast,
  env,
  navigate,
}: {
  m: ChatMsg
  live: boolean
  status: string | null
  isLast: boolean
  env: SendEnv
  navigate: (to: string) => void
}) {
  if (m.role === 'user') {
    return (
      <div className="chat-turn chat-turn--user">
        <p>{m.text}</p>
      </div>
    )
  }
  const showStatus = live && (status || !m.text)
  return (
    <div className="chat-turn chat-turn--bot">
      {m.text && <ChatMarkdown text={m.text} />}
      <ChatCards cards={m.cards} />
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
    </div>
  )
}
