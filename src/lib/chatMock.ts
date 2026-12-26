// Development only (imported dynamically behind import.meta.env.DEV in api/chat.ts, so production builds drop it).
// Replays scripted event streams while the `chat` Edge Function is not deployed. Cards are built from real catalog rows,
// fetched through the same RPC the search page uses. Turn it on with ?chatMock=1 (kept in localStorage) or
// localStorage.chatMock = '1'; ?chatMock=0 turns it off.
// Recommendations behave like v2: a score whose parts add up, nothing that was turned down, and the taste part only when
// the request carries a taste. "anything" / "อะไรก็ได้" has no score. "slow" streams slowly; "error" and "limit" fail.
// The last request is in window.__chatMockRequest, and feedback is logged to the console instead of being saved.
import { supabase } from '@/lib/supabase'
import type { StreamOptions } from '@/api/chat'
import { isThai } from '@/lib/chatText'
import { readRefusal } from '../../supabase/functions/_shared/chat-refusal.ts'
import type { ChatCard, ChatEvent, ChatMatch, ChatMatchPart, ChatRequest } from '@/types/chat'
import type { SearchRow } from '@/types/db'

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('Aborted', 'AbortError'))
    const t = setTimeout(resolve, ms)
    signal?.addEventListener(
      'abort',
      () => {
        clearTimeout(t)
        reject(new DOMException('Aborted', 'AbortError'))
      },
      { once: true },
    )
  })

async function rows(query: string, limit = 8): Promise<SearchRow[]> {
  const { data } = await supabase.rpc('search_books', {
    p_query: query,
    p_publisher_ids: null,
    p_item_types: null,
    p_genre_ids: null,
    p_statuses: null,
    p_collection: null,
    p_author_ids: null,
    p_illustrator_ids: null,
    p_translator_ids: null,
    p_limit: 40,
  })
  return ((data ?? []) as SearchRow[]).filter((r) => r.kind === 'book').slice(0, limit)
}

function bookCard(r: SearchRow, shelf?: ChatCard['shelf']): ChatCard {
  return {
    kind: 'book',
    id: r.id,
    title: r.series_title ?? r.title,
    subtitle: r.title !== r.series_title ? r.title : null,
    volume: r.volume_number,
    edition: r.edition_type === 'regular' ? null : r.edition_type,
    publisher: r.publisher_name,
    itemType: r.item_type,
    releaseDate: null,
    coverUrl: r.image_url,
    path: `/book/${r.id}`,
    shelf,
    seriesId: r.series_id,
  }
}

/** Real fantasy series with their real publishers and volume counts. */
async function fantasySeries(): Promise<ChatCard[]> {
  const { data, error } = await supabase
    .from('series_overview')
    .select('id, title, publisher_name, series_type, cover_url, regular_volume_count')
    .contains('genre_slugs', ['fantasy'])
    .order('regular_volume_count', { ascending: false })
    .limit(150)
  if (error) console.warn('[chat mock]', error.message)
  return (data ?? []).map((s) => ({
    kind: 'series',
    id: s.id as string,
    title: s.title as string,
    publisher: s.publisher_name as string | null,
    itemType: s.series_type as string,
    volumeCount: s.regular_volume_count as number,
    coverUrl: s.cover_url as string | null,
    path: `/series/${s.id}`,
  }))
}

type Step = ChatEvent | { wait: number }
type Script = (req: ChatRequest) => Promise<Step[]>

const words = (text: string): Step[] => {
  const out: Step[] = []
  for (const w of text.match(/\S+\s*/g) ?? []) out.push({ type: 'delta', text: w }, { wait: 28 })
  return out
}

/** Whole points that add up to the score, out of parts that add up to 100. The numbers are made up; the shape is not. */
function score(card: ChatCard, i: number, req: ChatRequest, thai: boolean): ChatMatch {
  const taste = req.taste && (req.taste.liked.length || req.taste.disliked.length)
  const seen = req.shown?.some((s) => s.id === card.id)
  const parts: ChatMatchPart[] = [
    { key: 'request', max: taste ? 60 : 75, points: (taste ? 58 : 72) - i * 5, note: thai ? 'แนว Fantasy มีในข้อมูลของเรื่อง' : 'Carries the genre Fantasy' },
    { key: 'catalog', max: taste ? 10 : 12, points: Math.max(2, 9 - i), note: thai ? `มี ${card.volumeCount ?? 1} เล่มในแคตตาล็อก` : `${card.volumeCount ?? 1} volumes in the catalog` },
    { key: 'fresh', max: taste ? 10 : 13, points: seen ? 0 : 10, note: seen ? (thai ? 'เคยแนะนำในบทสนทนานี้แล้ว' : 'Already suggested here') : undefined },
  ]
  if (taste) {
    const liked = req.taste!.liked.includes(card.id)
    parts.splice(1, 0, { key: 'taste', max: 20, points: liked ? 20 : 11 - i, note: thai ? 'เทียบกับเรื่องที่บอกว่าตรง' : 'Compared with what you said fits' })
  }
  return { score: parts.reduce((n, p) => n + p.points, 0), parts }
}

const recommend: Script = async (req) => {
  const text = req.turns.map((t) => (t.role === 'user' ? t.text : '')).join(' ')
  const last = req.turns[req.turns.length - 1].text
  const thai = isThai(last)
  const open = /อะไรก็ได้|anything/i.test(text)
  const out = new Set(req.rejected?.map((x) => x.id))
  const shown = new Set(req.shown?.map((x) => x.id))
  const fresh = (await fantasySeries()).filter((c) => !out.has(c.id))
  // New ones first, one per publisher in turn, like the real thing spreads them.
  const perPublisher = new Map<string, number>()
  const rank = new Map(fresh.map((c) => {
    const n = perPublisher.get(c.publisher ?? '') ?? 0
    perPublisher.set(c.publisher ?? '', n + 1)
    return [c.id, n + (shown.has(c.id) ? 100 : 0)]
  }))
  const cards = fresh
    .sort((a, b) => rank.get(a.id)! - rank.get(b.id)!)
    .slice(0, 6)
    .map((c, i) => (open ? c : { ...c, subtitle: thai ? 'แนว Fantasy' : 'Fantasy', match: score(c, i, req, thai) }))
  const again = readRefusal(last)
  return [
    { type: 'status', label: thai ? 'กำลังค้นหามังงะแฟนตาซี…' : 'Looking for fantasy manga…' },
    { wait: 700 },
    { type: 'cards', cards },
    ...words(
      thai
        ? again
          ? `ตัด ${out.size} เรื่องที่ไม่ตรงออกแล้ว ชุดนี้ยังเป็นแนวแฟนตาซี แต่**ไม่ซ้ำกับที่เคยแนะนำ**`
          : 'นี่คือมังงะแนวแฟนตาซีที่มีในแคตตาล็อก **เรียงจากที่ตรงกับคำขอมากสุด** จากหลายสำนักพิมพ์\n\n- กดคะแนนเพื่อดูว่ามาจากอะไร\n- ถ้าไม่ใช่แบบที่อยากได้ บอกได้เลย'
        : again
          ? `I left out ${out.size} that didn't fit. These are still fantasy, and **none of them were suggested before**.`
          : 'Fantasy manga from the catalog, **best fit first**, across several publishers.',
    ),
    { type: 'done' },
  ]
}

const slow: Script = async () => [...words('กำลังตอบแบบช้ามากเพื่อทดสอบปุ่มหยุด '.repeat(30)).map((s) => ('wait' in s ? { wait: 300 } : s)), { type: 'done' }]

const thisWeek: Script = async () => [
  { type: 'status', label: 'กำลังดูรายการออกใหม่สัปดาห์นี้…' },
  { wait: 900 },
  ...words('สัปดาห์นี้มีหนังสือออกใหม่หลายเล่ม พาไปที่หน้า [New this week](/new) ให้เลย แยกตามสำนักพิมพ์ไว้แล้ว'),
  { type: 'action', action: { type: 'navigate', path: '/new', label: 'เปิดหน้า New this week', auto: true } },
  { type: 'done' },
]

const witchWatch: Script = async () => {
  const found = await rows('witch watch')
  const books = found
    .filter((r) => r.volume_number != null)
    .sort((a, b) => Number(b.volume_number) - Number(a.volume_number))
    .slice(0, 6)
  const top = books[0]
  return [
    { type: 'status', label: 'กำลังค้นหา Witch Watch…' },
    { wait: 500 },
    { type: 'status', label: 'กำลังเช็กเล่มล่าสุด…' },
    { wait: 600 },
    ...(books.length ? [{ type: 'cards', cards: books.map((b, i) => bookCard(b, i === 0 ? 'owned' : i === 1 ? 'wishlist' : null)) } as ChatEvent] : []),
    ...words(
      top
        ? `Witch Watch ในแคตตาล็อกออกถึง **เล่ม ${top.volume_number}** แล้ว ด้านล่างคือเล่มล่าสุดที่มี`
        : 'ยังไม่พบ Witch Watch ในแคตตาล็อก ลองพิมพ์ชื่อภาษาไทยหรือภาษาอังกฤษอีกครั้ง',
    ),
    { type: 'done' },
  ]
}

const wishlist: Script = async () => [
  { wait: 500 },
  ...words(
    'ทำได้ในสองขั้นตอน\n\n- เปิดหน้าหนังสือเล่มที่ต้องการ แล้วกดปุ่ม **Wishlist** ใต้ปก\n- ดูรายการทั้งหมดได้ที่ [My Collection](/collection)\n\nต้องเข้าสู่ระบบก่อน ถ้ายังไม่ได้เข้า ปุ่ม Log in อยู่มุมขวาบน',
  ),
  { type: 'done' },
]

const generic: Script = async () => [
  { type: 'status', label: 'กำลังค้นหา…' },
  { wait: 600 },
  ...words('ตัวอย่างข้อความตอบกลับจากโหมดทดสอบ ลองกดตัวอย่างคำถามด้านบน หรือพิมพ์ "error" เพื่อดูข้อความผิดพลาด'),
  { type: 'done' },
]

const failing: Script = async () => [
  { type: 'status', label: 'กำลังค้นหา…' },
  { wait: 700 },
  ...words('ขอตรวจสอบก่อน '),
  { type: 'error', code: 'unavailable', message: 'ตอนนี้ Booky ใช้งานไม่ได้ ลองใหม่อีกครั้งในอีกสักครู่' },
]

function pick(text: string): Script {
  const t = text.toLowerCase()
  if (/\b(error|fail)\b|ผิดพลาด/.test(t)) return failing
  if (/rate|limit/.test(t)) return async () => [{ type: 'error', code: 'rate_limited', message: 'ส่งข้อความถี่เกินไป ลองใหม่อีกครั้งในอีกประมาณ 10 นาที' }]
  if (/\bslow\b/.test(t)) return slow
  if (readRefusal(text)) return recommend
  if (/wishlist|วิชลิสต์/.test(t)) return wishlist
  if (/witch watch/.test(t)) return witchWatch
  if (/สัปดาห์นี้|ออกใหม่|new this week|this week/.test(t)) return thisWeek
  if (/แฟนตาซี|fantasy|แนะนำ|recommend|อะไรก็ได้|anything/.test(t)) return recommend
  return generic
}

export async function mockStreamChat(request: ChatRequest, { signal, onEvent }: StreamOptions): Promise<void> {
  const last = request.turns[request.turns.length - 1]?.text ?? ''
  ;(window as unknown as { __chatMockRequest?: ChatRequest }).__chatMockRequest = request
  await sleep(350, signal)
  const steps = await pick(last)(request)
  for (const step of steps) {
    if ('wait' in step) await sleep(step.wait, signal)
    else {
      if (signal?.aborted) throw new DOMException('Aborted', 'AbortError')
      onEvent(step)
    }
  }
}
