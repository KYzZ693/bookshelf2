import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { matchPath } from 'react-router-dom'
import { ArrowLeft, ChevronUp, History, Maximize2, X } from 'lucide-react'
import { chatUi, closeChat, onPhone, openChat, PANEL_ID, rememberPage, warmAsk } from '@/lib/chatStore'
import { chat, clearChat, openConversation } from '@/lib/chatSession'
import { useStore } from '@/lib/store'
import { ChatHistory } from './ChatHistory'
import { ChatThread, Composer, Starters } from './ChatThread'
import { focusComposer, useBooky, useKeyboardInset } from './useBooky'
import './chat.css'

const STARTERS = [
  'แนะนำมังงะแฟนตาซีหน่อย',
  'สัปดาห์นี้มีอะไรออกใหม่',
  'Witch Watch ออกถึงเล่มไหนแล้ว',
  'เพิ่มหนังสือเข้า wishlist ยังไง',
]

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

/** The slide-over: for asking about the page you are on. The same conversation as /ask, which the header expands to. */
export default function ChatPanel() {
  const { mode } = useStore(chatUi)
  const { msgs, streaming, convId, convs } = useStore(chat)
  const [view, setView] = useState<'chat' | 'history'>('chat')
  const historyBtn = useRef<HTMLButtonElement>(null)
  const historyHead = useRef<HTMLHeadingElement>(null)
  const sheetRef = useRef<HTMLElement>(null)
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const { env, submit, navigate, userId, pathname } = useBooky(() => setView('chat'))
  useKeyboardInset(mode === 'open')
  useLayoutEffect(() => setView('chat'), [userId])

  const expand = () => {
    rememberPage()
    navigate('/ask')
  }

  /** The composer; on phones the sheet itself, so the keyboard stays down. */
  const focusBox = () => (onPhone() ? sheetRef.current?.focus({ preventScroll: true }) : focusComposer(inputRef.current))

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
    else if (f === 'composer') focusBox()
  }, [view])

  // A closed panel reopens on the conversation, not on the list.
  useEffect(() => {
    if (mode === 'closed') setView('chat')
  }, [mode])

  // Focus goes in when the panel opens.
  const prevMode = useRef<typeof mode>('closed')
  useEffect(() => {
    if (mode === 'open' && prevMode.current !== 'open') {
      focusBox()
    }
    prevMode.current = mode
  }, [mode])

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
  const inert = mode === 'closed'

  return (
    <section
      ref={sheetRef}
      id={PANEL_ID}
      className="chat-sheet print:hidden"
      role="region"
      aria-label="Booky"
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
            <h2 className="chat-title">Booky</h2>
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
        <button type="button" className="chat-iconbtn" onClick={expand} onPointerEnter={warmAsk} onFocus={warmAsk} aria-label="Open as a full page" title="Open as a full page">
          <Maximize2 size={18} aria-hidden />
        </button>
        <button type="button" className="chat-iconbtn" onClick={closeChat} aria-label="Close Booky">
          <X size={20} aria-hidden />
        </button>
      </header>

      <button type="button" className="chat-peek" tabIndex={mode === 'peek' ? 0 : -1} aria-hidden={mode !== 'peek'} inert={mode !== 'peek'} onClick={openChat}>
        <span className="chat-peek__label">Booky</span>
        <span className="chat-peek__text">{peekText}</span>
        <ChevronUp size={20} aria-hidden />
        <span className="sr-only">Open Booky</span>
      </button>

      <div className="chat-body" inert={mode === 'peek'}>
        {view === 'history' && (
          <div className="chat-scroll">
            <ChatHistory
              convs={convs}
              currentId={convId}
              onOpen={(id) => {
                openConversation(id)
                leaveHistory('composer')
              }}
            />
          </div>
        )}
        <ChatThread
          env={env}
          navigate={navigate}
          hidden={view === 'history'}
          empty={
            <div className="chat-empty">
              <p className="chat-empty__lede">Ask in Thai or English. I can recommend books, check a volume, take you to a page, or explain how Book Shelf works.</p>
              <Starters items={startersFor(pathname)} submit={submit} />
            </div>
          }
        />
        <Composer inputRef={inputRef} submit={submit} hidden={view === 'history'} />
      </div>
    </section>
  )
}
