import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, History, SquarePen, X } from 'lucide-react'
import { ChatCards } from '@/components/chat/ChatCards'
import { ChatHistory } from '@/components/chat/ChatHistory'
import { ChatThread, Composer, Starters } from '@/components/chat/ChatThread'
import { focusComposer, useBooky, useKeyboardInset } from '@/components/chat/useBooky'
import { CoverImage } from '@/components/CoverImage'
import { useMediaQuery } from '@/hooks/useMediaQuery'
import { ASK_INPUT_ID, chatUi, onPhone } from '@/lib/chatStore'
import { chat, clearChat, openConversation, type ChatMsg } from '@/lib/chatSession'
import { thaiConversation, wordsFor } from '@/lib/chatText'
import { useStore } from '@/lib/store'
import type { ItemCategory } from '@/types/db'
import '@/components/chat/chat.css'
import '@/components/chat/ask.css'

const STARTERS = [
  'แนะนำมังงะแฟนตาซีหน่อย',
  'จำชื่อไม่ได้ หน้าปกเป็นผู้หญิงผมบลอนด์นั่งบนโซฟา',
  'สัปดาห์นี้มีอะไรออกใหม่',
  'Witch Watch ออกถึงเล่มไหนแล้ว',
]
const SHELF_ID = 'ask-shelf'
const COVERS_SHOWN = 4

/**
 * Booky as a full page: past conversations, the conversation, and a shelf with the books of the reply being looked at.
 * Below 1200 px the history takes the conversation's place when asked for; on phones the books stand in the replies.
 * The same conversation as the slide-over (chatSession.ts), which is never mounted while this page is.
 */
export default function AskPage() {
  const { msgs, convId, convs, streaming } = useStore(chat)
  const { about } = useStore(chatUi)
  const rail = useMediaQuery('(min-width: 1200px)')
  const hasShelf = useMediaQuery('(min-width: 768px)')
  const [listOpen, setListOpen] = useState(false)
  const showList = listOpen && !rail
  // The reply whose books are on the shelf; null = the newest one that has any.
  const [picked, setPicked] = useState<string | null>(null)

  const inputRef = useRef<HTMLTextAreaElement>(null)
  const historyBtn = useRef<HTMLButtonElement>(null)
  const listHead = useRef<HTMLHeadingElement>(null)
  const { env, submit, navigate } = useBooky(() => setListOpen(false))
  useKeyboardInset(true)

  // The page is Booky's now: closes the panel, and tells the navbar, the side book and Ctrl+J. A page opened from here
  // may already have moved the conversation into the panel; then it is left there.
  useLayoutEffect(() => {
    chatUi.set((s) => ({ ...s, mode: 'page' }))
    return () => chatUi.set((s) => (s.mode === 'page' ? { ...s, mode: 'closed' } : s))
  }, [])
  useEffect(() => {
    const before = document.title
    document.title = 'Ask Booky · Book Shelf'
    if (!onPhone()) focusComposer(inputRef.current)
    return () => {
      document.title = before
    }
  }, [])

  // A new question puts its own books on the shelf when they arrive.
  useEffect(() => {
    if (streaming) setPicked(null)
  }, [streaming, convId])

  // Where focus goes once the view has changed.
  const focusAfter = useRef<'heading' | 'button' | 'input' | null>(null)
  const closeList = (focus: 'button' | 'input') => {
    focusAfter.current = focus
    setListOpen(false)
    if (!listOpen && !onPhone()) focusComposer(inputRef.current) // the rail: no view to wait for
  }
  useEffect(() => {
    const f = focusAfter.current
    focusAfter.current = null
    if (f === 'heading') listHead.current?.focus({ preventScroll: true })
    else if (f === 'button' || (f === 'input' && onPhone())) historyBtn.current?.focus({ preventScroll: true })
    else if (f === 'input') focusComposer(inputRef.current)
  }, [listOpen])
  const openPast = (id: string) => {
    openConversation(id)
    closeList('input')
  }
  const startNew = () => {
    clearChat()
    if (!onPhone()) focusComposer(inputRef.current)
  }

  const withCards = msgs.filter((m) => m.cards.length)
  const onShelf = withCards.find((m) => m.id === picked) ?? withCards[withCards.length - 1]
  const shelfId = onShelf?.id
  const shelfRef = useRef<HTMLElement>(null)
  useLayoutEffect(() => {
    shelfRef.current?.scrollTo({ top: 0 })
  }, [shelfId])
  const words = wordsFor(useMemo(() => thaiConversation(msgs), [msgs]))
  const question = onShelf && msgs.slice(0, msgs.indexOf(onShelf)).reverse().find((m) => m.role === 'user')?.text

  // On wider screens a reply points at the shelf instead of repeating its cards.
  const pointer = useCallback((m: ChatMsg) => (m.cards.length ? <ShelfPointer m={m} current={m.id === shelfId} onPick={() => setPicked(m.id)} /> : null), [shelfId])

  return (
    <div className="ask">
      {rail && (
        <aside className="ask-rail" aria-label="Past conversations">
          <button type="button" className="ask-new" onClick={startNew} disabled={!msgs.length}>
            <SquarePen size={17} aria-hidden />
            New conversation
          </button>
          <h2 className="ask-rail__title">History</h2>
          <ChatHistory convs={convs} currentId={convId} onOpen={openPast} />
        </aside>
      )}

      <section
        className="ask-main"
        aria-label="Conversation"
        onKeyDown={(e) => {
          if (e.key === 'Escape' && showList && !e.defaultPrevented) closeList('button')
        }}
      >
        {/* The heading stays in the page when the history covers the conversation, so there is always one h1. */}
        <header className="ask-head">
          {showList ? (
            <>
              <button type="button" className="chat-iconbtn chat-head__back" onClick={() => closeList('button')} aria-label="Back to the conversation">
                <ArrowLeft size={20} aria-hidden />
              </button>
              <h1 ref={listHead} className="chat-title" tabIndex={-1}>
                History
              </h1>
            </>
          ) : (
            <>
              <h1 className="chat-title">Ask Booky</h1>
              {!rail && msgs.length > 0 && (
                <button type="button" className="chat-textbtn" onClick={startNew}>
                  New conversation
                </button>
              )}
              {!rail && (
                <button
                  ref={historyBtn}
                  type="button"
                  className="chat-iconbtn"
                  aria-label="History"
                  title="History"
                  onClick={() => {
                    focusAfter.current = 'heading'
                    setListOpen(true)
                  }}
                >
                  <History size={20} aria-hidden />
                </button>
              )}
            </>
          )}
        </header>

        {showList && (
          <div className="chat-scroll">
            <ChatHistory convs={convs} currentId={convId} onOpen={openPast} />
          </div>
        )}
        <ChatThread
          env={env}
          navigate={navigate}
          hidden={showList}
          cardsAs={hasShelf ? pointer : undefined}
          coverPx={88}
          empty={
            <div className="ask-empty">
              <p className="ask-empty__lede">Tell me what you feel like reading, or what you remember of a book: the cover, the story, a bit of the title.</p>
              <p className="chat-empty__lede">Thai or English. I look through the catalog of Book Shelf, and can check volumes and open pages for you too.</p>
              <Starters items={STARTERS} submit={submit} />
            </div>
          }
        />
        <Composer id={ASK_INPUT_ID} inputRef={inputRef} submit={submit} hidden={showList}>
          {about && (
            <p className="ask-about">
              <span>
                About <b>{about.title}</b>
              </span>
              <button
                type="button"
                className="chat-iconbtn"
                aria-label={`Stop asking about ${about.title}`}
                title="Stop asking about this page"
                onClick={() => {
                  chatUi.set((s) => ({ ...s, about: null }))
                  focusComposer(inputRef.current)
                }}
              >
                <X size={16} aria-hidden />
              </button>
            </p>
          )}
        </Composer>
      </section>

      {hasShelf && (
        <aside ref={shelfRef} id={SHELF_ID} className="ask-shelf" aria-label="Results" tabIndex={-1}>
          <header className="ask-shelf__head">
            <h2>On the shelf</h2>
            {question && <p>{question}</p>}
          </header>
          {onShelf ? (
            <ChatCards key={onShelf.id} m={onShelf} words={words} env={env} all coverPx={120} />
          ) : (
            <div className="ask-shelf__empty">
              <span className="ask-plank" aria-hidden />
              <p>The books Booky finds stand here. When you ask for a recommendation, each one says how well it fits.</p>
            </div>
          )}
        </aside>
      )}
    </div>
  )
}

/** In a reply: its first covers and how many results it has. Puts them on the shelf. */
function ShelfPointer({ m, current, onPick }: { m: ChatMsg; current: boolean; onPick: () => void }) {
  const covers = m.cards.filter((c) => c.coverUrl).slice(0, COVERS_SHOWN)
  const n = m.cards.length
  return (
    <button
      type="button"
      className="ask-pointer"
      aria-pressed={current}
      aria-controls={SHELF_ID}
      onClick={onPick}
    >
      {covers.length > 0 && (
        <span className="ask-pointer__covers" aria-hidden>
          {covers.map((c) => (
            <CoverImage key={`${c.kind}-${c.id}`} src={c.coverUrl} title={c.title} category={(c.itemType as ItemCategory) ?? 'other'} className="ask-pointer__cover" rounded="rounded-sm" sizes="32px" />
          ))}
        </span>
      )}
      <span>
        {n} {n === 1 ? 'result' : 'results'} {current ? 'on the shelf' : 'from this answer'}
      </span>
    </button>
  )
}
