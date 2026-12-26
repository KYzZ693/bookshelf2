import { Fragment, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { peekChat } from '@/lib/chatStore'

/**
 * The Librarian's small markdown: paragraphs, "- " bullets, **bold** and [text](/app/path) links. Everything else is
 * plain text. No HTML is ever produced from the stream (React text nodes only); a link is followed only when it is an
 * app path ("/series/..."), never an external URL, and it routes with React Router so the deploy base is respected.
 */
const INLINE = /\*\*([^*\n]+)\*\*|\[([^\]\n]+)\]\((\/[^)\s]*)\)/g

function isAppPath(p: string) {
  return p.startsWith('/') && !p.startsWith('//') && !p.includes('\\')
}

function inline(text: string, keyBase: string): ReactNode[] {
  const out: ReactNode[] = []
  let last = 0
  let n = 0
  for (const m of text.matchAll(INLINE)) {
    if (m.index > last) out.push(text.slice(last, m.index))
    const key = `${keyBase}-${n++}`
    if (m[1] !== undefined) out.push(<strong key={key}>{m[1]}</strong>)
    else if (isAppPath(m[3])) {
      out.push(
        <Link key={key} to={m[3]} onClick={peekChat} className="chat-link">
          {m[2]}
        </Link>,
      )
    } else out.push(m[2])
    last = m.index + m[0].length
  }
  if (last < text.length) out.push(text.slice(last))
  return out
}

const BULLET = /^\s*[-*•]\s+(.*)$/

export function ChatMarkdown({ text }: { text: string }) {
  const blocks: ReactNode[] = []
  let para: string[] = []
  let list: string[] = []
  const flushPara = () => {
    if (para.length) {
      const k = `p${blocks.length}`
      blocks.push(
        <p key={k}>
          {para.map((line, i) => (
            <Fragment key={i}>
              {i > 0 && <br />}
              {inline(line, `${k}-${i}`)}
            </Fragment>
          ))}
        </p>,
      )
      para = []
    }
  }
  const flushList = () => {
    if (list.length) {
      const k = `l${blocks.length}`
      blocks.push(
        <ul key={k}>
          {list.map((item, i) => (
            <li key={i}>{inline(item, `${k}-${i}`)}</li>
          ))}
        </ul>,
      )
      list = []
    }
  }
  for (const line of text.replace(/\r/g, '').split('\n')) {
    const b = BULLET.exec(line)
    if (b) {
      flushPara()
      list.push(b[1])
    } else if (!line.trim()) {
      flushPara()
      flushList()
    } else {
      flushList()
      para.push(line)
    }
  }
  flushPara()
  flushList()
  return <div className="chat-prose">{blocks}</div>
}
