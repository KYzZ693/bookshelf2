import { useEffect, useId, useRef, useState } from 'react'
import { ThumbsDown, ThumbsUp } from 'lucide-react'
import { chat, explain, findAgain, undoVote, vote, type ChatMsg, type SendEnv } from '@/lib/chatSession'
import { findVote, votes, type Vote } from '@/lib/chatVotes'
import { onPhone } from '@/lib/chatStore'
import type { ChatWords } from '@/lib/chatText'
import { createStore, useStore } from '@/lib/store'
import type { ChatRejectReason } from '@/types/chat'
import { focusComposer } from './useBooky'

/** Which vote has its reasons open: one at a time, so turning down three cards does not leave three forms standing. */
export const openForm = createStore<string | null>(null)

/** "Find others" disappears as it is pressed, so the keyboard goes to the message box (not on phones: no keyboard there). */
function askAgain(v: Vote, env: SendEnv, from: HTMLElement) {
  const box = from.closest('.ask, .chat-sheet')?.querySelector('textarea')
  openForm.set(null)
  findAgain(v, env)
  if (!onPhone()) focusComposer(box)
}

/** Optional reasons, optional words, and "find others". The vote already counts before any of it is touched. */
export function ReasonForm({ v, words, env }: { v: Vote; words: ChatWords; env: SendEnv }) {
  const { streaming } = useStore(chat)
  const [note, setNote] = useState(v.note ?? '')
  const id = useId()
  const latest = useRef({ v, note })
  latest.current = { v, note }
  const withNote = () => {
    const own = latest.current.note.trim() || undefined
    return own === latest.current.v.note ? latest.current.v : { ...latest.current.v, note: own }
  }
  const saveNote = () => {
    const next = withNote()
    if (next !== latest.current.v) explain(next, {})
    return next
  }
  // Under the last reply, or low on the shelf, it would open out of sight.
  const formRef = useRef<HTMLFormElement>(null)
  useEffect(() => {
    formRef.current?.scrollIntoView({ block: 'nearest' }) // returns a promise in new browsers: not the effect's result
  }, [])
  return (
    <form
      ref={formRef}
      className="chat-why"
      lang={words.lang}
      aria-label={words.why}
      // Closes the form like "Done", and only the form: the panel around it listens for Escape too.
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return
        e.preventDefault()
        e.currentTarget.requestSubmit()
      }}
      onSubmit={(e) => {
        e.preventDefault()
        saveNote()
        openForm.set(null)
        // Back to the control the form belongs to.
        e.currentTarget.closest('.chat-fb, .chat-card')?.querySelector<HTMLElement>('.chat-vote--down, .chat-out button')?.focus({ preventScroll: true })
      }}
    >
      <p className="chat-why__title" aria-hidden>
        {words.why}
      </p>
      <div className="chat-why__reasons">
        {(Object.keys(words.reasons) as (keyof ChatWords['reasons'])[]).map((r: ChatRejectReason) => (
          <button key={r} type="button" className="chat-reason" aria-pressed={v.reason === r} onClick={() => explain(withNote(), { reason: v.reason === r ? undefined : r })}>
            {words.reasons[r as keyof ChatWords['reasons']]}
          </button>
        ))}
      </div>
      <label className="chat-why__label" htmlFor={id}>
        {words.note}
      </label>
      <input id={id} className="chat-why__note" value={note} maxLength={300} autoComplete="off" enterKeyHint="done" onChange={(e) => setNote(e.target.value)} onBlur={saveNote} />
      <p className="chat-note">{words.included}</p>
      <div className="chat-why__foot">
        <button
          type="button"
          className="chat-again"
          disabled={streaming}
          onClick={(e) => askAgain(saveNote(), env, e.currentTarget)}
        >
          {words.again}
        </button>
        <button type="submit" className="chat-textbtn">
          {words.done}
        </button>
      </div>
    </form>
  )
}

/** "Fits" / "Doesn't fit" under a finished reply. Pressing the pressed one takes it back. */
export function ReplyFeedback({ m, words, env }: { m: ChatMsg; words: ChatWords; env: SendEnv }) {
  const v = findVote(useStore(votes), m.id)
  const open = useStore(openForm) === m.id
  const formId = useId()
  const noteRef = useRef<HTMLParagraphElement>(null)
  const press = (verdict: Vote['verdict']) => {
    if (v?.verdict === verdict) {
      undoVote(v)
      openForm.set(null)
      return
    }
    vote(m, verdict)
    openForm.set(verdict === 'down' ? m.id : null)
    // The note says what is sent along; under the last reply it appears below the edge.
    if (verdict === 'up') requestAnimationFrame(() => void noteRef.current?.scrollIntoView({ block: 'nearest' }))
  }
  return (
    <div className="chat-fb" lang={words.lang}>
      <div className="chat-fb__row" role="group" aria-label={words.ask}>
        <button type="button" className="chat-vote" aria-pressed={v?.verdict === 'up'} title={words.included} onClick={() => press('up')}>
          <ThumbsUp size={16} aria-hidden />
          {words.up}
        </button>
        <button
          type="button"
          className="chat-vote chat-vote--down"
          aria-pressed={v?.verdict === 'down'}
          aria-expanded={open}
          aria-controls={open ? formId : undefined}
          title={words.included}
          onClick={() => press('down')}
        >
          <ThumbsDown size={16} aria-hidden />
          {words.down}
        </button>
        {v?.verdict === 'down' && !open && (
          <>
            <button type="button" className="chat-textbtn" onClick={() => openForm.set(m.id)}>
              {words.change}
            </button>
            <AgainButton v={v} words={words} env={env} />
          </>
        )}
      </div>
      <p ref={noteRef} className="chat-note" role="status">
        {v?.verdict === 'up' ? words.thanks : ''}
      </p>
      {v && open && (
        <div id={formId}>
          <ReasonForm key={v.id} v={v} words={words} env={env} />
        </div>
      )}
    </div>
  )
}

function AgainButton({ v, words, env }: { v: Vote; words: ChatWords; env: SendEnv }) {
  const { streaming } = useStore(chat)
  return (
    <button type="button" className="chat-textbtn chat-textbtn--accent" disabled={streaming} onClick={(e) => askAgain(v, env, e.currentTarget)}>
      {words.again}
    </button>
  )
}

/** Leaving a conversation closes whatever form was open in it. */
export function useCloseForms(convId: string | null) {
  useEffect(() => () => openForm.set(null), [convId])
}
