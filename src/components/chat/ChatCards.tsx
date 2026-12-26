import { useId, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { Building2, ChevronDown, PenLine } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { EDITION_LABEL, FORMAT_LABEL } from '@/lib/labels'
import { peekChat } from '@/lib/chatStore'
import { undoVote, vote, type ChatMsg, type SendEnv } from '@/lib/chatSession'
import { findVote, refOf, votes } from '@/lib/chatVotes'
import type { ChatWords } from '@/lib/chatText'
import { useStore } from '@/lib/store'
import { formatVolume } from '@/lib/utils'
import type { ChatCard, ChatMatch } from '@/types/chat'
import type { BookFormat, EditionType, ItemCategory } from '@/types/db'
import { openForm, ReasonForm } from './ChatFeedbackForm'

const SHOWN = 4

const editionLabel = (e: string) => EDITION_LABEL[e as EditionType] ?? e.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
const typeLabel = (t: string) => FORMAT_LABEL[t as BookFormat] ?? t.replace(/_/g, ' ')

/** A score is shown only when it is one: a whole number out of 100 with the parts it was made of. */
function soundMatch(m: ChatMatch | undefined): ChatMatch | null {
  if (!m || !Number.isInteger(m.score) || m.score < 0 || m.score > 100 || !Array.isArray(m.parts) || !m.parts.length) return null
  return m
}

/**
 * A catalogue card: cover, title and subtitle, and the volume number set large like the label on a spine. The title's
 * link covers the whole card; the score and "not this one" are buttons of their own above it. Series show how many
 * volumes the catalog holds in that place.
 */
function Card({ card, m, words, env, coverPx }: { card: ChatCard; m: ChatMsg; words: ChatWords; env: SendEnv; coverPx: number }) {
  const [why, setWhy] = useState(false)
  const partsId = useId()
  const formId = useId()
  const notThis = useRef<HTMLButtonElement>(null)
  const isBook = card.kind === 'book'
  const vol = isBook ? formatVolume(card.volume) : null
  const count = card.kind === 'series' && card.volumeCount != null ? String(card.volumeCount) : null
  const spine = vol ?? count
  const category: ItemCategory = card.kind === 'merch' ? 'merchandise' : ((card.itemType as ItemCategory) ?? 'other')
  const edition = card.edition && card.edition !== 'regular' ? editionLabel(card.edition) : null
  const type = card.kind === 'merch' ? 'Merchandise' : card.itemType ? typeLabel(card.itemType) : null
  const match = soundMatch(card.match)

  const ref = refOf(card)
  const list = useStore(votes)
  const out = ref ? findVote(list, m.id, ref) : undefined
  const formKey = `${m.id}:${card.kind}:${card.id}`
  const formOpen = useStore(openForm) === formKey && !!out

  return (
    <li className="chat-card" data-kind={card.kind} data-out={out ? '' : undefined}>
      {card.kind === 'publisher' || card.kind === 'person' ? (
        <span className="chat-card__icon" aria-hidden>
          {card.kind === 'publisher' ? <Building2 size={18} /> : <PenLine size={18} />}
        </span>
      ) : (
        <CoverImage src={card.coverUrl} title={card.title} category={category} className="chat-card__cover" rounded="rounded-md" sizes={`${coverPx}px`} />
      )}
      <div className="chat-card__text">
        <Link to={card.path} onClick={peekChat} className="chat-card__title">
          {card.title}
        </Link>
        {card.subtitle && <span className="chat-card__sub">{card.subtitle}</span>}
        {(card.publisher || type || edition || card.shelf) && (
          <span className="chat-card__meta">
            {card.publisher && <span className="chat-card__pub">{card.publisher}</span>}
            {type && <span className="chat-card__pub">{type}</span>}
            {edition && <span className="chat-chip chat-chip--edition">{edition}</span>}
            {card.shelf && <span className={`chat-chip chat-chip--${card.shelf}`}>{card.shelf === 'owned' ? 'Owned' : 'Wishlist'}</span>}
          </span>
        )}
      </div>
      {spine && (
        <span className="chat-card__spine">
          <span className="chat-card__spine-label">{vol ? 'Vol' : 'Vols'}</span> <span className="chat-card__spine-num">{spine}</span>
        </span>
      )}
      {(match || ref) && (
        <div className="chat-card__foot" lang={words.lang}>
          {match && !out && (
            <button type="button" className="chat-match" aria-expanded={why} aria-controls={why ? partsId : undefined} aria-label={`${words.match(match.score)}, ${card.title}`} onClick={() => setWhy((w) => !w)}>
              {words.match(match.score)}
              <ChevronDown size={14} aria-hidden />
            </button>
          )}
          {ref && !out && (
            <button
              ref={notThis}
              type="button"
              className="chat-notthis"
              aria-label={`${words.notThis}: ${card.title}`}
              onClick={() => {
                vote(m, 'down', card)
                openForm.set(formKey)
                // The button is replaced by "undo": keep the keyboard on this card.
                const li = notThis.current?.closest('li')
                requestAnimationFrame(() => li?.querySelector<HTMLElement>('.chat-out button')?.focus({ preventScroll: true }))
              }}
            >
              {words.notThis}
            </button>
          )}
          {out && (
            <p className="chat-out">
              <span role="status">{out.reason && out.reason !== 'other' ? words.reasons[out.reason] : words.isOut}</span>
              <button
                type="button"
                className="chat-textbtn"
                onClick={() => {
                  undoVote(out)
                  if (formOpen) openForm.set(null)
                  requestAnimationFrame(() => notThis.current?.focus({ preventScroll: true }))
                }}
              >
                {words.undo}
              </button>
              {!formOpen && (
                <button type="button" className="chat-textbtn" onClick={() => openForm.set(formKey)}>
                  {words.change}
                </button>
              )}
            </p>
          )}
        </div>
      )}
      {((match && why && !out) || formOpen) && (
        <div className="chat-card__more">
          {match && why && !out && (
            <div id={partsId} className="chat-parts" lang={words.lang}>
              <dl>
                {match.parts.map((p) => (
                  <div key={p.key}>
                    <dt>{words.matchParts[p.key] ?? p.key}</dt>
                    <dd className="chat-parts__points">
                      {p.points}/{p.max}
                    </dd>
                    {p.note && <dd className="chat-parts__note">{p.note}</dd>}
                  </div>
                ))}
              </dl>
              <p className="chat-note">{words.matchFoot}</p>
            </div>
          )}
          {formOpen && (
            <div id={formId}>
              <ReasonForm key={out.id} v={out} words={words} env={env} />
            </div>
          )}
        </div>
      )}
    </li>
  )
}

export function ChatCards({ m, words, env, all: showAll = false, coverPx = 64 }: { m: ChatMsg; words: ChatWords; env: SendEnv; all?: boolean; coverPx?: number }) {
  const [all, setAll] = useState(showAll)
  if (!m.cards.length) return null
  const shown = all ? m.cards : m.cards.slice(0, SHOWN)
  const hidden = m.cards.length - shown.length
  return (
    <div className="chat-cards">
      <ul>
        {shown.map((c) => (
          <Card key={`${c.kind}-${c.id}`} card={c} m={m} words={words} env={env} coverPx={coverPx} />
        ))}
      </ul>
      {hidden > 0 && (
        <button type="button" className="chat-more" onClick={() => setAll(true)}>
          Show {hidden} more
        </button>
      )}
    </div>
  )
}
