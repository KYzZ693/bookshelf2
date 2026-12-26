import { useEffect, useRef, useState } from 'react'
import { Trash2 } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { clearHistory, deleteConversation, restoreConversation } from '@/lib/chatSession'
import { relativeTime, type Conversation } from '@/lib/chatHistory'
import type { ItemCategory } from '@/types/db'

const UNDO_MS = 7000

function firstCover(c: Conversation) {
  for (const m of c.msgs) for (const card of m.cards) if (card.coverUrl) return card
  return null
}

/** The saved conversations of this account, newest first. A row is one button (title, time, cover); delete sits beside it. */
export function ChatHistory({ convs, currentId, onOpen }: { convs: Conversation[]; currentId: string | null; onOpen: (id: string) => void }) {
  const [undo, setUndo] = useState<{ conv: Conversation; at: number } | null>(null)
  const [confirming, setConfirming] = useState(false)
  const undoBtn = useRef<HTMLButtonElement>(null)
  const timer = useRef(0)
  const [refocus, setRefocus] = useState<string | null>(null)
  const [now] = useState(() => Date.now())

  useEffect(() => () => window.clearTimeout(timer.current), [])
  useEffect(() => {
    if (!refocus) return
    document.getElementById(`chat-hist-${refocus}`)?.focus({ preventScroll: true })
    setRefocus(null)
  }, [refocus])
  useEffect(() => {
    if (undo) undoBtn.current?.focus({ preventScroll: true })
  }, [undo])

  const remove = (c: Conversation) => {
    const gone = deleteConversation(c.id)
    if (!gone) return
    window.clearTimeout(timer.current)
    setUndo({ conv: gone, at: convs.findIndex((x) => x.id === c.id) })
    timer.current = window.setTimeout(() => setUndo(null), UNDO_MS)
  }
  const undelete = () => {
    if (!undo) return
    window.clearTimeout(timer.current)
    restoreConversation(undo.conv)
    const id = undo.conv.id
    setUndo(null)
    setRefocus(id)
  }

  if (!convs.length && !undo) {
    return <p className="chat-hist__empty">No past conversations yet. Your chats with Booky are saved here, on this device.</p>
  }

  return (
    <div className="chat-hist">
      {undo && (
        <p className="chat-hist__undo" role="status">
          <span>Conversation deleted.</span>
          <button ref={undoBtn} type="button" className="chat-textbtn" onClick={undelete}>
            Undo
          </button>
        </p>
      )}
      {convs.length > 0 && (
        <ul className="chat-hist__list">
          {convs.map((c) => {
            const cover = firstCover(c)
            const when = relativeTime(c.updated, now, c.title)
            const current = c.id === currentId
            return (
              <li key={c.id} className="chat-hist__row">
                <button
                  id={`chat-hist-${c.id}`}
                  type="button"
                  className="chat-hist__open"
                  aria-current={current ? 'true' : undefined}
                  aria-label={`${c.title}, ${when}${current ? ', open now' : ''}`}
                  onClick={() => onOpen(c.id)}
                >
                  {cover ? (
                    <CoverImage
                      src={cover.coverUrl}
                      title={cover.title}
                      category={((cover.itemType as ItemCategory) ?? 'other') as ItemCategory}
                      className="chat-hist__cover"
                      rounded="rounded-md"
                      sizes="36px"
                    />
                  ) : (
                    <span className="chat-hist__cover chat-hist__cover--none" aria-hidden />
                  )}
                  <span className="chat-hist__text" aria-hidden>
                    <span className="chat-hist__title">{c.title}</span>
                    <span className="chat-hist__meta">
                      <time dateTime={new Date(c.updated).toISOString()}>{when}</time>
                      {current && <span className="chat-chip chat-chip--owned">Open now</span>}
                    </span>
                  </span>
                </button>
                <button type="button" className="chat-iconbtn chat-hist__del" onClick={() => remove(c)} aria-label={`Delete conversation: ${c.title}`}>
                  <Trash2 size={17} aria-hidden />
                </button>
              </li>
            )
          })}
        </ul>
      )}
      {convs.length > 0 && (
        <div className="chat-hist__foot">
          {confirming ? (
            <div className="chat-hist__confirm" role="group" aria-label="Clear all history">
              <span>
                Delete {convs.length === 1 ? 'this conversation' : `all ${convs.length} conversations`} and what Booky learned from your answers?
              </span>
              <button type="button" className="chat-textbtn" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                type="button"
                className="chat-textbtn chat-hist__danger"
                autoFocus
                onClick={() => {
                  window.clearTimeout(timer.current)
                  setUndo(null)
                  setConfirming(false)
                  clearHistory()
                }}
              >
                Delete all
              </button>
            </div>
          ) : (
            <button type="button" className="chat-textbtn" onClick={() => setConfirming(true)}>
              Clear history
            </button>
          )}
        </div>
      )}
    </div>
  )
}
