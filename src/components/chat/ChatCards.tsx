import { useState } from 'react'
import { Link } from 'react-router-dom'
import { Building2, PenLine } from 'lucide-react'
import { CoverImage } from '@/components/CoverImage'
import { EDITION_LABEL, FORMAT_LABEL } from '@/lib/labels'
import { peekChat } from '@/lib/chatStore'
import { formatVolume } from '@/lib/utils'
import type { ChatCard } from '@/types/chat'
import type { BookFormat, EditionType, ItemCategory } from '@/types/db'

const SHOWN = 4

const editionLabel = (e: string) => EDITION_LABEL[e as EditionType] ?? e.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase())
const typeLabel = (t: string) => FORMAT_LABEL[t as BookFormat] ?? t.replace(/_/g, ' ')

/**
 * A catalogue card: cover, title and subtitle, and the volume number set large at the right edge like the label on a
 * spine. The whole card is one link. Series show how many volumes the catalog holds in that place.
 */
function Card({ card }: { card: ChatCard }) {
  const isBook = card.kind === 'book'
  const isSeries = card.kind === 'series'
  const vol = isBook ? formatVolume(card.volume) : null
  const count = isSeries && card.volumeCount != null ? String(card.volumeCount) : null
  const spine = vol ?? count
  const category: ItemCategory = card.kind === 'merch' ? 'merchandise' : ((card.itemType as ItemCategory) ?? 'other')
  const edition = card.edition && card.edition !== 'regular' ? editionLabel(card.edition) : null
  const meta = [card.publisher, card.kind === 'merch' ? 'Merchandise' : card.itemType ? typeLabel(card.itemType) : null].filter(Boolean).join(' · ')

  return (
    <Link to={card.path} onClick={peekChat} className="chat-card" data-kind={card.kind}>
      {card.kind === 'publisher' || card.kind === 'person' ? (
        <span className="chat-card__icon" aria-hidden>
          {card.kind === 'publisher' ? <Building2 size={18} /> : <PenLine size={18} />}
        </span>
      ) : (
        <CoverImage src={card.coverUrl} title={card.title} category={category} className="chat-card__cover" rounded="rounded-md" sizes="48px" />
      )}
      <span className="chat-card__body">
        <span className="chat-card__title">{card.title}</span>
        {card.subtitle && <span className="chat-card__sub">{card.subtitle}</span>}
        {(meta || edition || card.shelf) && (
          <span className="chat-card__meta">
            {meta && <span className="chat-card__pub">{meta}</span>}
            {edition && <span className="chat-chip chat-chip--edition">{edition}</span>}
            {card.shelf && <span className={`chat-chip chat-chip--${card.shelf}`}>{card.shelf === 'owned' ? 'Owned' : 'Wishlist'}</span>}
          </span>
        )}
      </span>
      {spine && (
        <span className="chat-card__spine" aria-label={vol ? `Volume ${vol}` : `${count} volumes`}>
          <span className="chat-card__spine-label" aria-hidden>
            {vol ? 'Vol' : 'Vols'}
          </span>
          <span className="chat-card__spine-num" aria-hidden>
            {spine}
          </span>
        </span>
      )}
    </Link>
  )
}

export function ChatCards({ cards }: { cards: ChatCard[] }) {
  const [all, setAll] = useState(false)
  if (!cards.length) return null
  const shown = all ? cards : cards.slice(0, SHOWN)
  const hidden = cards.length - shown.length
  return (
    <div className="chat-cards">
      <ul>
        {shown.map((c) => (
          <li key={`${c.kind}-${c.id}`}>
            <Card card={c} />
          </li>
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
