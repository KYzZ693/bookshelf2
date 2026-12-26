// Development only (imported dynamically behind import.meta.env.DEV in api/chat.ts, so production builds drop it).
// Replays scripted event streams while the `chat` Edge Function is not deployed. Cards are built from real catalog rows,
// fetched through the same RPC the search page uses. Turn it on with ?chatMock=1 (kept in localStorage) or
// localStorage.chatMock = '1'; ?chatMock=0 turns it off.
import { supabase } from '@/lib/supabase'
import type { StreamOptions } from '@/api/chat'
import type { ChatCard, ChatEvent, ChatRequest } from '@/types/chat'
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
  }
}

/** One card per series: the first row seen, with how many of its volumes matched. */
function seriesCards(rs: SearchRow[]): ChatCard[] {
  const seen = new Map<string, ChatCard>()
  const counts = new Map<string, number>()
  for (const r of rs) {
    if (!r.series_id) continue
    counts.set(r.series_id, (counts.get(r.series_id) ?? 0) + 1)
    if (seen.has(r.series_id)) continue
    seen.set(r.series_id, {
      kind: 'series',
      id: r.series_id,
      title: r.series_title ?? r.title,
      subtitle: null,
      publisher: r.publisher_name,
      itemType: r.item_type,
      coverUrl: r.image_url,
      path: `/series/${r.series_id}`,
    })
  }
  return [...seen.values()].map((c) => ({ ...c, volumeCount: counts.get(c.id) ?? null }))
}

type Step = ChatEvent | { wait: number }
type Script = (req: ChatRequest) => Promise<Step[]>

const words = (text: string): Step[] => {
  const out: Step[] = []
  for (const w of text.match(/\S+\s*/g) ?? []) out.push({ type: 'delta', text: w }, { wait: 28 })
  return out
}

const recommend: Script = async () => {
  const found = await rows('fantasy')
  const fallback = found.length ? found : await rows('witch')
  const cards = seriesCards(fallback).slice(0, 6)
  return [
    { type: 'status', label: 'กำลังค้นหามังงะแฟนตาซี…' },
    { wait: 700 },
    { type: 'cards', cards },
    ...words('นี่คือมังงะแนวแฟนตาซีที่มีในแคตตาล็อกตอนนี้ **เรียงตามความใกล้เคียง** ลองเปิดดูได้เลย ถ้าอยากได้เฉพาะเรื่องที่จบแล้ว บอกได้นะครับ\n\n- ตัวเลขใหญ่ที่ขอบการ์ดคือจำนวนเล่มในแคตตาล็อก\n- กดการ์ดเพื่อดูทุกฉบับ'),
    { type: 'done' },
  ]
}

const thisWeek: Script = async () => [
  { type: 'status', label: 'กำลังดูรายการออกใหม่สัปดาห์นี้…' },
  { wait: 900 },
  ...words('สัปดาห์นี้มีหนังสือออกใหม่หลายเล่ม ผมพาไปที่หน้า [New this week](/new) ให้เลย แยกตามสำนักพิมพ์ไว้แล้ว'),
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
        : 'ยังไม่พบ Witch Watch ในแคตตาล็อกครับ ลองพิมพ์ชื่อภาษาไทยหรือภาษาอังกฤษอีกครั้ง',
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
  ...words('ขอตรวจสอบก่อนนะครับ '),
  { type: 'error', code: 'unavailable', message: 'ตอนนี้ Librarian ใช้งานไม่ได้ ลองใหม่อีกครั้งในอีกสักครู่' },
]

function pick(text: string): Script {
  const t = text.toLowerCase()
  if (/\b(error|fail)\b|ผิดพลาด/.test(t)) return failing
  if (/rate|limit/.test(t)) return async () => [{ type: 'error', code: 'rate_limited', message: 'ส่งข้อความถี่เกินไป ลองใหม่อีกครั้งในอีกประมาณ 10 นาที' }]
  if (/wishlist|วิชลิสต์/.test(t)) return wishlist
  if (/witch watch/.test(t)) return witchWatch
  if (/สัปดาห์นี้|ออกใหม่|new this week|this week/.test(t)) return thisWeek
  if (/แฟนตาซี|fantasy|แนะนำ|recommend/.test(t)) return recommend
  return generic
}

export async function mockStreamChat(request: ChatRequest, { signal, onEvent }: StreamOptions): Promise<void> {
  const last = request.turns[request.turns.length - 1]?.text ?? ''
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
