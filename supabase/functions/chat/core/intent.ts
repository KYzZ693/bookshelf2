// What the visitor's newest message asks for, read before the model answers. Code reads first: whether the last
// answer is being turned down, and the wishes it can name (genre, format, a title to be like). Only what code
// cannot read goes to the model, once, as a small JSON answer that is checked here before anything uses it.
// The loop (loop.ts) then runs the search itself; the model explains the result.
import type { ChatTurn } from '../../_shared/chat-contract.ts'
import { ASKS_FACT, BY_SOMEONE, looksLikeDescription, OPENERS, OTHER_HOUSE, POINTED, READ, readRefusal } from '../../_shared/chat-refusal.ts'
import type { Refusal } from '../../_shared/chat-refusal.ts'
import { coverTokens, thaiCoverText } from './describe.ts'
import type { Lang } from './util.ts'
import { clip, fold } from './util.ts'

export { readRefusal }

/** What can be searched for. An empty wish is null, [] or ''. */
export interface Clues {
  /** Catalog genre names. */
  genres: string[]
  /** Genres that must not come. */
  avoid: string[]
  /** Titles the visitor wants something similar to. */
  like: string[]
  itemType: string | null
  completedOnly: boolean
  maxVolumes: number | null
  /** "เก่าๆ", "คลาสสิก", "an old one". */
  older: boolean
  /** A publisher named in the message, as the catalog writes it when code read it. */
  publisher: string | null
  /** What is on the cover, as English keywords (from the model only; the index reads Thai cover words itself). */
  cover: string
  /** What the story is about, in the visitor's words. */
  story: string
}

export type Family = 'recommend' | 'describe' | 'other'

export interface Intent {
  /** What this exchange is about: the newest message that says so, looking back over refusals. */
  family: Family
  /** Set when the newest message turns down the last answer. */
  refusal: Refusal | null
  /** How many refusals in a row, this one included. */
  streak: number
  /** Refusals in this whole exchange, also before an answer to our question. */
  refused: number
  /** The message only answers the question asked after two refusals ("มังงะ"). */
  answer: boolean
  /** The earlier clues of this exchange with the new ones over them. */
  clues: Clues
  /** The visitor's words of this exchange without the refusals, oldest first: what a description search reads. */
  words: string
  /** The newest message says something to search by that was not said before. */
  newClue: boolean
  /** Code understood every word that matters of the newest message. false = worth asking the model. */
  sure: boolean
  /** An earlier message of this exchange had words no rule could read: the wish in them is lost unless the model reads them. */
  earlierUnread: boolean
  /** The newest message asks for books of other publishers than those just shown. */
  otherHouse: boolean
}

export const NO_CLUES: Clues = { genres: [], avoid: [], like: [], itemType: null, completedOnly: false, maxVolumes: null, older: false, publisher: null, cover: '', story: '' }

// ---------------------------------------------------------------------------
// Turning an answer down
// ---------------------------------------------------------------------------
/** The refusing words of a message, for what is left of it once they are gone. */
const REFUSING = [
  /(?:ยัง)?ไม่ใช่(?:แค่)?(?:เล่ม|เรื่อง|อัน|แบบ|แนว|พวก|ตัว)?(?:ที่(?:หา|ต้องการ|อยากได้|ชอบ|ขอ))?(?:นี้|นั้น)?(?:เลย|อะ|อ่ะ|นะ)?/g,
  /ไม่(?:เอา|ตรง|ชอบ|ถูกใจ|โดน|อยากได้|อยากอ่าน)(?:พวก|เล่ม|เรื่อง|อัน|แบบ)?(?:นี้|นั้น|ที่ขอ)?(?:เลย|แล้ว)?/g,
  /คนละ(?:แนว|เรื่อง|เล่ม)(?:กับ)?(?:ที่ขอ|ที่หา)?|ผิด(?:แนว|เรื่อง|เล่ม)/g,
  /(?:เอา|ขอ|หา|ลอง|มี|ดู|แนะนำ|เปลี่ยน)*(?:เป็น)?(?:เรื่อง|เล่ม|อัน|แบบ|แนว)?อื่น(?:ๆ)?(?:อีก)?(?:ให้)?(?:หน่อย|ที|ด้วย|บ้าง|ไหม|มั้ย)?/g,
  /\b(?:no|nope|nah|not?|none|of|that'?s|this|that|these|those|it|is|isn'?t|either|the|one|ones|i|want|wrong|genre|please|look|for|find|recommend|give|show|me|something|anything|else|another|different|other|again|try)\b/gi,
]
/** Polite and empty words: neither a clue nor a doubt. */
const EMPTY =
  /ครับ|ค่ะ|คะ|นะ|จ้า|หน่อย|ด้วย|บ้าง|ไหม|มั้ย|ให้|ที่|สัก|อีก|แล้ว|เลย|ดีกว่า|ดี|ๆ|เอา|ขอ(?!ง)|หา|ช่วย|ลอง|อยาก(?:ได้|อ่าน|หา)?|ต้องการ|แนะนำ|มี|เป็น|เรื่อง|เล่ม|แนว|แบบ|ไหน|อะไร|ก็ได้|น่า|อ่าน|สนุก|หนังสือ|จาก|หรือ|กับ|และ|นี้|นั้น|แทน|จำชื่อ(?:เรื่อง)?ไม่ได้|ตามหา|\b(?:can|could|would|you|please|me|my|a|an|some|any|good|nice|book|books|series|title|titles|the|i|i'?m|im|want|to|read|looking|look|for|find|recommend|suggest|show|give|with|and|or|in|of|is|are|there|do|have|what|which|should|next|about|like|something|anything|genre|story|stories|one|ones|that|this|it)\b/gi

/** "เคยอ่าน Frieren แล้ว", "I've already read Frieren": the title between the words. */
const READ_TITLE = /เคยอ่าน\s*([^\s].{1,60}?)\s*(?:ไป|จบ|หมด)*แล้ว|already read ([^,.!?\n]{2,60})/i
const NO_TITLE = /^(?:ไป|หมด|จบ|มา|แล้ว|ทั้งหมด|ทุก|พวก|เล่ม|เรื่อง|อัน|แนว|it|this|that|these|those|them|all|both|one)(?![a-z])/i
/** A title the visitor says they have read, when they name one. */
export function readTitle(text: string): string | null {
  const m = READ_TITLE.exec(text)
  const title = (m?.[1] ?? m?.[2] ?? '').trim()
  return title.length >= 2 && !NO_TITLE.test(title) ? title : null
}
const withoutRead = (text: string) => (readTitle(text) ? text.replace(READ_TITLE, ' ') : text.replace(READ, ' '))

/** What a refusal says besides "no": "ไม่ใช่เล่มนี้ ผู้หญิงบนปกผมสีแดง" leaves the cover. */
export function withoutRefusal(text: string): string {
  let t = withoutRead(text.normalize('NFC').trim().replace(OPENERS, '').replace(POINTED, ''))
  for (const re of REFUSING) t = t.replace(re, ' ')
  return t.replace(/[\s,.!?…~]+/g, ' ').trim()
}

const letters = (t: string) => t.replace(/[^\p{L}\p{N}]/gu, '').length

// ---------------------------------------------------------------------------
// Wishes code can read
// ---------------------------------------------------------------------------
/** Words for a genre -> the catalog's own genre name. Longer readings first: "รักวัยเรียน" is both. */
const GENRES: [RegExp, string][] = [
  [/โรแมนติก\s*คอม?เมดี้?|รอมคอม|rom-?com|romantic comedy/i, 'Romantic Comedy'],
  [/(?:แนว|นิยาย|เรื่อง|มังงะ)?รักโรแมนติก|โรแมนติก|โรแมนซ์|โรมานซ์|ความรัก|(?:แนว|นิยาย|เรื่อง|มังงะ)รัก|\bromance\b|\bromantic\b|\blove stor(?:y|ies)\b/i, 'Romance'],
  [/แฟนตาซี|เวทมนตร์|\bfantasy\b/i, 'Fantasy'],
  [/ต่างโลก|อิเซไค|\bisekai\b/i, 'Isekai'],
  [/สยองขวัญ|สยอง|หลอน|เรื่องผี|\bhorror\b|\bscary\b/i, 'Horror'],
  [/ลึกลับ|ปริศนา|\bmyster(?:y|ies)\b/i, 'Mystery'],
  [/สืบสวน|นักสืบ|\bdetective\b/i, 'Detective'],
  [/ระทึกขวัญ|ทริลเลอร์|\bthriller\b/i, 'Thriller'],
  [/แอ็?[คก]ชั่?น|ต่อสู้|บู๊|\baction\b/i, 'Action'],
  [/ผจญภัย|\badventure\b/i, 'Adventure'],
  [/ตลก|คอมเมดี้|คอเมดี้|ขำๆ|\bcomed(?:y|ies)\b|\bfunny\b/i, 'Comedy'],
  [/ดราม่า|\bdrama\b/i, 'Drama'],
  [/ไซไฟ|วิทยาศาสตร์|\bsci-?fi\b|\bscience fiction\b/i, 'Science Fiction'],
  [/ชีวิตประจำวัน|สไลซ์ออฟไลฟ์|\bslice of life\b/i, 'Slice of Life'],
  [/วัยเรียน|ในโรงเรียน|แนวโรงเรียน|(?<!\bold[- ])\bschool\b/i, 'School'],
  [/กีฬา|\bsports?\b/i, 'Sport'],
  [/ย้อนเวลา|\btime travel\b/i, 'Time Travel'],
  [/กำลังภายใน|\bwuxia\b/i, 'Wuxia'],
  [/อิงประวัติศาสตร์|\bhistorical\b/i, 'Historical'],
  [/เหนือธรรมชาติ|\bsupernatural\b/i, 'Supernatural'],
  [/จิตวิทยา|\bpsychological\b/i, 'Psychological'],
  [/ฮาเร็ม|\bharem\b/i, 'Harem'],
  [/ยูริ|หญิงรักหญิง|\byuri\b|\bgirls'? love\b/i, 'Yuri'],
  [/นิยายวาย|แนววาย|มังงะวาย|ชายรักชาย|\bboys'? love\b|\bbl\b/i, "Boys' Love"],
  [/เรื่องสั้น(?!\s*ๆ)|\bshort stories\b/i, 'Short Stories'],
  [/เอาชีวิตรอด|\bsurvival\b/i, 'Survival'],
  [/อาหาร|ทำอาหาร|\bfood\b|\bcooking\b/i, 'Food'],
  [/ดนตรี|\bmusic\b/i, 'Music'],
]
export const GENRE_NAMES = GENRES.map(([, name]) => name)

const TYPES: [RegExp, string][] = [
  [/ไลท์?\s*โนเวล|ไลต์โนเวล|\blight novels?\b|\bln\b/i, 'light_novel'],
  [/มังงะ|หนังสือการ์ตูน|การ์ตูน|\bmangas?\b|\bcomics?\b/i, 'manga'],
  [/อาร์ต\s*บุ๊[คก]|\bart ?books?\b/i, 'artbook'],
  [/นิยาย|\bnovels?\b/i, 'novel'],
]
const FINISHED = /จบแล้ว|จบในตัว|ที่จบ|\bcompleted?\b|\bfinished\b/i
/** "A short one": five volumes at most, the size of a set one reads in a weekend. */
const SHORT = /เรื่องสั้นๆ|สั้น\s*ๆ|ไม่กี่เล่ม(?:จบ)?|\bshort (?:series|one)\b/i
/** Old books, not old people: "เรื่องเก่าๆ", "ยุค 90", "classic". "เก่าไปหน่อย" says the opposite. */
const OLDER = /(?:รุ่น)?เก่า(?!ไป|เกิน)(?:แก่)?(?:\s*ๆ)?|คลาสสิ[กค]|สมัยก่อน|ยุค\s*(?:19)?[789]0s?|\b(?:classics?|retro|oldies|old(?:er)?(?! (?:man|men|woman|women|lady|guy|people|person|brother|sister|boy|girl|friend)s?\b)(?: school)?)\b/i
const VOLUMES = /ไม่เกิน\s*(\d{1,3})\s*เล่ม|(?:under|at most|no more than|up to)\s*(\d{1,3})\s*(?:volumes|books)/i
const NEGATED = /(?:ไม่(?:เอา|ชอบ|ใช่|อยากอ่าน|อยากได้)(?:แนว|พวก|เรื่อง)?|ยกเว้น(?:แนว)?|\bno\b|\bnot\b(?: an?)?|\bwithout\b|\bexcept\b|\bdon'?t (?:like|want)\b)\s*$/i
const LIKE =
  /(?:คล้าย(?:\s*ๆ)?(?:\s*กับ)?|แนวเดียวกับ|แบบเดียวกับ|(?:แบบ|เหมือน)(?:กับ)?(?=\s*[A-Z"“'])|\bsimilar to\b|\b(?:something|anything|books?|series|manga|novels?|stor(?:y|ies)|more) like\b)\s*(?:เรื่อง\s*)?["“”'«]?\s*(.+)$/i
const LIKE_END = /["“”'»?!.]|\s+(?:อีก|ไหม|มั้ย|หน่อย|บ้าง|ให้|มี|ครับ|ค่ะ|คะ|นะ|แต่|ที่|please|but|with|that)(?=\s|$|[ก-๙])|(?:อีก)?(?:ไหม|มั้ย|หน่อย|บ้าง|ครับ|ค่ะ|นะ)+\s*$/i
const POINTING = /^(?:เรื่อง|เล่ม|อัน)?(?:นี้|นั้น|พวกนี้|เดิม|เมื่อกี้)|^(?:this|that|these|those|it|them)\b/i

/** How visitors write some publishers besides the catalog's own name: in Thai, or shortened. */
const HOUSE_ALIASES: Record<string, string[]> = {
  Amarin: ['อมรินทร์'], Animag: ['แอนิแมก'], Bongkoch: ['บงกช'], Burapat: ['บูรพัฒน์'], DEX: ['เด็กซ์'], Jamsai: ['แจ่มใส'], Luckpim: ['ลัคพิม', 'รักพิมพ์'], 'NED Comics': ['เนชั่น'], 'Phoenix Next': ['ฟีนิกซ์เน็กซ์', 'ฟีนิกซ์'],
  Punica: ['พูนิก้า'], 'SALMON BOOKS': ['แซลมอน'], Satapornbooks: ['สถาพรบุ๊คส์', 'สถาพรบุ๊ค', 'สถาพร'], 'SE-ED': ['ซีเอ็ด'], 'Siam Inter Comics': ['สยามอินเตอร์'], Vibulkij: ['วิบูลย์กิจ'], Zenshu: ['เซ็นชู'],
}
/** Worth reading the catalog's publishers for: a name in Latin letters or digits, a Thai spelling, or the word itself. */
export const mayNameHouse = (text: string) => /[a-z0-9]{3}|สำนักพิมพ์|สนพ|ค่าย/i.test(text) || Object.values(HOUSE_ALIASES).some((list) => list.some((as) => text.includes(as)))
const HOUSE_BEFORE = /(?:(?:ของ|จาก)\s*(?:สำนักพิมพ์|สนพ\.?|ค่าย)?|สำนักพิมพ์|สนพ\.?|ค่าย|\b(?:published by|from|by|publisher)(?: the)?)\s*$/i
const HOUSE_AFTER = /^\s*(?:publishers?\b|สำนักพิมพ์)/i
/** "นิยายแจ่มใส", "มังงะ DEX": a format right in front makes a short name a publisher too. */
const FORMAT_BEFORE = /(?:นิยาย|มังงะ|หนังสือ|การ์ตูน|ไลท์\s*โนเวล)\s*$/
/** Short names, and names that are words of their own, count only next to a word that makes them a publisher. */
const needsMarker = (spelling: string) => spelling.replace(/[^\p{L}\p{M}\p{N}]/gu, '').length < 6 || ['แจ่มใส', 'ฟีนิกซ์', 'เนชั่น', 'แซลมอน'].includes(spelling)

interface Spelling {
  name: string
  as: string
  re: RegExp
}
/** Per list of names: one reply reads every message of the conversation against the same list. */
const SPELLINGS = new WeakMap<string[], Spelling[]>()
function spellingsOf(houses: string[]): Spelling[] {
  let list = SPELLINGS.get(houses)
  if (list) return list
  list = houses
    .flatMap((name) => [name, name.replace(/\s+(?:publishing|comics|books|studio)$/i, ''), ...(HOUSE_ALIASES[name] ?? [])].map((as) => {
      // "Sataporn Books", "Phoenixnext": spaces and dashes are written any way.
      const letters = [...as].filter((c) => /[\p{L}\p{M}\p{N}]/u.test(c)).join('[\\s-]*')
      return { name, as, re: new RegExp(/[a-z0-9]/i.test(as) ? `(?<![a-z0-9])${letters}(?![a-z0-9])` : letters, 'i') }
    }))
    .sort((a, b) => b.as.length - a.as.length)
  SPELLINGS.set(houses, list)
  return list
}

/** The publisher a message names, and the message without it. `houses`: the catalog's publisher names. */
function takeHouse(text: string, houses: string[]): { name: string | null; text: string } {
  for (const { name, as, re } of spellingsOf(houses)) {
    const m = re.exec(text)
    if (!m) continue
    const before = text.slice(0, m.index)
    const after = text.slice(m.index + m[0].length)
    const marker = HOUSE_BEFORE.exec(before)
    if (!marker && !HOUSE_AFTER.test(after) && !FORMAT_BEFORE.test(before) && needsMarker(as)) continue
    const lead = marker ? before.slice(0, marker.index) : before
    const no = NEGATED.exec(lead)
    return { name: no ? null : name, text: `${no ? lead.slice(0, no.index) : lead} ${after.replace(HOUSE_AFTER, ' ')}` }
  }
  return { name: null, text }
}
/** The wishes in one message, and what is left of it that no rule could read. */
export function readClues(text: string, houses: string[] = []): { clues: Clues; rest: string } {
  const clues: Clues = { ...NO_CLUES, genres: [], avoid: [], like: [] }
  const house = takeHouse(text.normalize('NFC'), houses)
  clues.publisher = house.name
  let rest = house.text
  const like = LIKE.exec(rest)
  if (like) {
    const cut = LIKE_END.exec(like[1])
    const title = like[1].slice(0, cut ? cut.index : undefined).trim()
    if (title.length >= 2 && title.length <= 80 && !POINTING.test(title)) {
      clues.like.push(title)
      rest = rest.slice(0, like.index) + ' ' + rest.slice(like.index + like[0].indexOf(like[1]) + title.length)
    }
  }
  for (const [re, name] of GENRES) {
    const m = re.exec(rest)
    if (!m) continue
    const no = NEGATED.exec(rest.slice(0, m.index))
    ;(no ? clues.avoid : clues.genres).push(name)
    rest = rest.slice(0, no ? no.index : m.index) + ' ' + rest.slice(m.index + m[0].length)
    // "นิยายรัก" names a format as well as a genre: the format is still there to be read.
    if (/^นิยาย/.test(m[0])) rest += ' นิยาย'
    if (/^มังงะ/.test(m[0])) rest += ' มังงะ'
  }
  for (const [re, name] of TYPES) {
    const m = re.exec(rest)
    if (!m) continue
    const no = NEGATED.exec(rest.slice(0, m.index))
    // "ไม่ใช่มังงะ อยากได้นิยาย": the second one is the wish.
    if (!no && !clues.itemType) clues.itemType = name
    rest = rest.slice(0, no ? no.index : m.index) + ' ' + rest.slice(m.index + m[0].length)
  }
  if (FINISHED.test(rest)) {
    clues.completedOnly = true
    rest = rest.replace(FINISHED, ' ')
  }
  if (OLDER.test(rest)) {
    clues.older = true
    rest = rest.replace(new RegExp(OLDER.source, 'gi'), ' ')
  }
  const most = VOLUMES.exec(rest)
  if (most) {
    clues.maxVolumes = Number(most[1] ?? most[2]) || null
    rest = rest.replace(most[0], ' ')
  } else if (SHORT.test(rest)) {
    clues.maxVolumes = 5
    rest = rest.replace(SHORT, ' ')
  }
  return { clues, rest: rest.replace(EMPTY, ' ').replace(/[\s,.!?…~"“”']+/g, ' ').trim() }
}

/** Something to search by. */
const HOUSE_WORDS = /(?:ขอ|เอา|มี)?\s*(?:ของ|จาก|เป็น)?\s*(?:สำนักพิมพ์|สนพ\.?|ค่าย)\s*(?:อื่น)?\s*ๆ?\s*(?:บ้าง|ด้วย|ไหม|มั้ย|หน่อย)?|\b(?:from|by)?\s*(?:an?other|other|different)?\s*publishers?\b/gi

/** "นารูโตะกับบลีชเรื่องไหนมีเล่มเยอะกว่า", "which is longer, Naruto or Bleach": two titles to be compared by length. */
export function readLengthDuel(text: string): { titles: [string, string]; by: 'longest' | 'shortest' } | null {
  const t = text.trim().replace(/[?？"“”]/g, '')
  const by = /น้อยกว่า|สั้นกว่า|\b(?:shorter|fewer)\b/i.test(t) ? 'shortest' : /(?:เยอะ|มาก|ยาว)กว่า|\b(?:longer|more volumes)\b/i.test(t) ? 'longest' : null
  if (!by || !/เล่ม|ยาว|สั้น|volumes?|longer|shorter/i.test(t)) return null
  const m = /^(?:ระหว่าง\s*)?(.{2,60}?)\s*(?:กับ|หรือ|และ)\s*(.{2,60}?)\s*(?:เรื่อง|อัน|อย่าง)?ไหน/.exec(t) ?? /(?:which|what).*?(?:longer|shorter|volumes)\s*[,:]?\s*(.{2,60}?)\s+or\s+(.{2,60})$/i.exec(t)
  return m && !/สำนักพิมพ์|เจ้าไหน|publisher/i.test(t) ? { titles: [m[1].trim(), m[2].trim()], by } : null
}

export const says = (c: Clues) => c.genres.length + c.avoid.length + c.like.length > 0 || !!c.itemType || c.completedOnly || c.maxVolumes !== null || c.older || !!c.publisher || !!c.cover || !!c.story

/** `next` over `prev`: a new genre, format or title replaces the old one; what must not come adds up. */
export function mergeClues(prev: Clues, next: Clues): Clues {
  const avoid = [...new Set([...prev.avoid.filter((g) => !next.genres.includes(g)), ...next.avoid])]
  return {
    genres: (next.genres.length ? next.genres : prev.genres).filter((g) => !avoid.includes(g)),
    avoid,
    like: next.like.length ? next.like : prev.like,
    itemType: next.itemType ?? prev.itemType,
    completedOnly: next.completedOnly || prev.completedOnly,
    maxVolumes: next.maxVolumes ?? prev.maxVolumes,
    older: next.older || prev.older,
    publisher: next.publisher ?? prev.publisher,
    cover: [prev.cover, next.cover].filter(Boolean).join(', '),
    story: [prev.story, next.story].filter(Boolean).join(' '),
  }
}

const RECOMMEND =
  /แนะนำ|อยากอ่าน|น่าอ่าน|อ่านอะไรดี|หา(?:นิยาย|มังงะ|ไลท์โนเวล|หนังสือ|เรื่อง|อะไร)[^?]{0,20}อ่าน|คล้าย|แนวเดียวกับ|\brecommend|\bsuggest|\bsomething (?:like|similar)|\bsimilar to\b|\bwhat should i read|\bin the mood for\b/i
/** "แนะนำวิธีใช้เว็บ", "how do I..." ask about the site, and "do you have" about one title. */
const NOT_BOOKS = /วิธี|ยังไง|อย่างไร|เว็บ|\bhow (?:do|to|can)\b|\bwebsite\b/i

/** "This one" is the page the visitor is on, which only the model is told about. */
const THIS_ONE = /(?:เรื่อง|เล่ม|อัน|แนว|แบบ)(?:นี้|นั้น)|\b(?:this|that) (?:one|book|series|manga|novel)\b|\blike this\b/i

/** What a word means, how many there are, the visitor's own shelf: questions, though every word in them is a wish. */
const NOT_A_WISH = /คือ|แปลว่า|หมายถึง|ต่างกัน|กี่|\d|ของ(?:ฉัน|ผม|เรา|หนู)|ชั้นหนังสือ|\bwhat(?:'s| is| are) (?:an? |the )?(?:manga|light novel|novel|difference)|\bmy\b|\bdo i\b|\bi (?:have|own)\b|\bcollection\b/i
const WANTS = /^(?:ช่วย)?(?:ขอ(?!ง|โทษ|บคุณ)|อยากได้|หา|\b(?:i want|i'?d like|give me|find me|looking for|any)\b)/i
/** A publisher alone is asked about; with one of these words it is a wish for its books. */
const BOOKS = /หนังสือ|นิยาย|มังงะ|ไลท์|โนเวล|การ์ตูน|เรื่อง|เล่ม|อะไร|\b(?:books?|mangas?|novels?|titles?|series)\b/i

/**
 * `asked`: also a message that only names wishes ("ขอมังงะแนวโรแมนติกหน่อย", "มีมังงะสยองขวัญไหม") asks for
 * recommendations. Off for the answer to a question of ours, which looks the same.
 */
function familyOf(text: string, canDescribe: boolean, houses: string[], asked = true): Family {
  if (canDescribe && looksLikeDescription(text)) return 'describe'
  // "ของสำนักพิมพ์ Punica" names a wish; "สำนักพิมพ์นี้มีเรื่องอื่นไหม" asks about something only the model can place.
  const own = takeHouse(text, houses).text
  if (NOT_BOOKS.test(own) || THIS_ONE.test(own) || BY_SOMEONE.test(own)) return 'other'
  if (RECOMMEND.test(own)) return 'recommend'
  if (!asked || ASKS_FACT.test(own)) return 'other'
  const { clues, rest } = readClues(text, houses)
  // "ขอนิยายสืบสวนญี่ปุ่น": plainly a wish, with a word more than the rules know. The model reads that word.
  if (WANTS.test(own) && clues.genres.length && letters(rest) <= 30 && !NOT_A_WISH.test(own.replace(VOLUMES, ' '))) return 'recommend'
  if (letters(rest) > 2 || !says(clues) || NOT_A_WISH.test(own.replace(VOLUMES, ' '))) return 'other'
  return says({ ...clues, publisher: null }) || BOOKS.test(own) ? 'recommend' : 'other'
}

/** An answer to a question of ours is short and asks for nothing of its own. */
const isAnswer = (text: string) => text.length <= 80 && !ASKS_FACT.test(text) && !/ไหม|มั้ย|\?|พาไป|เปิดหน้า|\b(?:open|take me|do you have)\b/i.test(text)

/**
 * Reads the newest message together with the ones it leans on. Pure code. `turns` starts with a visitor turn and
 * ends with the message to read; `canDescribe`: find_by_description is offered; `forced`: the newest message is a
 * refusal although no rule here sees one (the model said so). `houses`: the catalog's publisher names.
 */
export function readIntent(turns: ChatTurn[], canDescribe: boolean, { forced = false, houses = [] }: { forced?: boolean; houses?: string[] } = {}): Intent {
  const said = turns.flatMap((t, i) => (t.role === 'user' ? [{ text: t.text, answered: i > 0 && turns[i - 1].role === 'assistant' }] : []))
  const refusals = said.map((s) => (s.answered ? readRefusal(s.text) : null))
  const last = said.length - 1
  if (forced) refusals[last] ??= { recheck: false, more: false }
  const plainNo = (i: number) => !!refusals[i] && !refusals[i]?.more && !refusals[i]?.recheck
  /** Two refusals before it: the message after them answers the question they got. */
  const answers = (i: number) => i >= 2 && !refusals[i] && plainNo(i - 1) && plainNo(i - 2) && isAnswer(said[i].text) && familyOf(said[i].text, canDescribe, houses, false) === 'other'

  let streak = 0
  for (let i = last; i >= 0 && plainNo(i); i--) streak++

  // Back to the message that opened this exchange.
  let from = last
  while (from > 0 && (refusals[from] || answers(from))) from--

  let clues = NO_CLUES
  let family: Family = 'other'
  const words: string[] = []
  let newClue = false
  let sure = true
  let earlierUnread = false
  for (let i = from; i <= last; i++) {
    const text = refusals[i] ? withoutRefusal(said[i].text) : said[i].text.trim()
    const read = readClues(refusals[i] ? withoutRead(said[i].text) : said[i].text, houses)
    if (OTHER_HOUSE.test(said[i].text)) clues = { ...clues, publisher: null }
    const before = JSON.stringify(clues)
    clues = mergeClues(clues, read.clues)
    const own = familyOf(said[i].text, canDescribe, houses)
    // "ไม่ใช่ เอาเรื่องอื่น" after a description is still about that description.
    if (i === from || (own !== 'other' && family === 'other')) family = own
    // "ขอของสำนักพิมพ์อื่น" is read by code (otherHouse): given to the model, it came back with genres nobody asked for.
    const rest = OTHER_HOUSE.test(said[i].text) ? read.rest.replace(HOUSE_WORDS, ' ') : read.rest
    const left = letters(refusals[i] ? withoutRefusal(rest) : rest)
    if (text && (!refusals[i] || left > 2)) words.push(text)
    if (i === last) {
      newClue = before !== JSON.stringify(clues) || left > 2
      sure = left <= 2
    } else if (left > 2) earlierUnread = true
  }
  const refused = refusals.slice(from).filter((r) => r && !r.recheck).length
  return { family, refusal: refusals[last] ?? null, streak, refused, answer: answers(last), clues, words: words.join(' ').slice(0, 600), newClue, sure, earlierUnread, otherHouse: OTHER_HOUSE.test(said[last].text) }
}

// ---------------------------------------------------------------------------
// Questions about the cards on the screen
// ---------------------------------------------------------------------------
/** What happens in it. */
const PLOT = /เกี่ยวกับอะไร|เรื่อง(?:ราว)?เป็น(?:ยังไง|อย่างไร|ไง)|เนื้อเรื่อง|เรื่องย่อ|เล่า(?:เรื่อง|เกี่ยวกับ|ให้ฟัง|ถึง)|\bplot\b|\bsynopsis\b|\bstory\b|\btell me (?:more|about)\b|\bwhat(?:'s| is| was)\b[^.?!]{0,50}\babout\b/i
const NTH: [RegExp, number][] = [
  [/(?:เรื่อง|เล่ม|อัน|ตัว)(?:แรก|ที่\s*(?:1(?!\d)|หนึ่ง))|\bfirst (?:one|book|series|manga|novel)?/i, 0],
  [/(?:เรื่อง|เล่ม|อัน|ตัว)ที่\s*(?:2(?!\d)|สอง)|\bsecond (?:one|book|series|manga|novel)?/i, 1],
  [/(?:เรื่อง|เล่ม|อัน|ตัว)ที่\s*(?:3(?!\d)|สาม)|\bthird (?:one|book|series|manga|novel)?/i, 2],
  [/(?:เรื่อง|เล่ม|อัน|ตัว)ที่\s*(?:4(?!\d)|สี่)|\bfourth (?:one|book|series|manga|novel)?/i, 3],
  [/(?:เรื่อง|เล่ม|อัน|ตัว)ที่\s*(?:5(?!\d)|ห้า)|\bfifth (?:one|book|series|manga|novel)?/i, 4],
  [/(?:เรื่อง|เล่ม|อัน|ตัว)ที่\s*(?:6(?!\d)|หก)|\bsixth (?:one|book|series|manga|novel)?/i, 5],
]
const WHICH = /(?:เรื่อง|เล่ม|อัน|ตัว)(?:ไหน|ใด)|\bwhich\b/i
const MOST: [RegExp, Compare][] = [
  [/สั้น(?:ที่)?สุด|น้อย(?:เล่ม)?(?:ที่)?สุด|จำนวนเล่มน้อย|\bshortest\b|\bfewest\b/i, 'shortest'],
  [/ยาว(?:ที่)?สุด|เยอะ(?:เล่ม)?(?:ที่)?สุด|เล่มเยอะสุด|\blongest\b|\bmost volumes\b/i, 'longest'],
]
export type Compare = 'shortest' | 'longest'
/** A question about the cards just shown: the story of the n-th one, or which is the shortest. null = something else. */
export function readAboutCards(text: string): { plot: number } | { who: number } | { compare: Compare } | null {
  const t = text.normalize('NFC')
  if (WHICH.test(t) && t.length <= 80) for (const [re, compare] of MOST) if (re.test(t)) return { compare }
  if (PLOT.test(t)) for (const [re, plot] of NTH) if (re.test(t)) return { plot }
  if (WHO.test(t)) for (const [re, who] of NTH) if (re.test(t)) return { who }
  return null
}
/** Asks for the story, not for a book with a good one ("มังงะเนื้อเรื่องดีๆ"). */
const TELL = /(?:เป็น(?:เรื่อง)?|เล่า|พูดถึง|มี)?(?:เรื่องราว)?เกี่ยวกับอะไร|เนื้อเรื่อง(?:ย่อ)?(?=\s*(?:ของ|เป็น|ยังไง|อย่างไร|คือ|$))|เรื่องย่อ|เรื่อง(?:ราว)?เป็น(?:ยังไง|อย่างไร|ไง)|เล่า(?:เรื่อง|เกี่ยวกับ|ถึง)?(?=.*ให้ฟัง)|^(?:ช่วย)?เล่า(?:เรื่อง|เกี่ยวกับ|ถึง)|\b(?:plot|synopsis|story) of\b|\btell me (?:more )?about\b|\bwhat(?:'s| is| are| was)\b(?=[^.?!]{1,80}\babout\b)/i
const TELL_FILLER = /ให้ฟัง|(?:เป็น)?(?:ยังไง|อย่างไร)|คืออะไร|^\s*(?:ช่วย|ขอ(?!ง)|อยากรู้(?:ว่า)?|บอก)+|(?:ครับ|ค่ะ|คะ|นะ|หน่อย|ที|บ้าง|เหรอ|หรอ|อะ|จ้า)+\s*$|\b(?:about|the|manga|novel|book|series|please|can you|could you)\b|[?!"“”'«»]/gi
/** The title in "Witch Watch เกี่ยวกับอะไร", "เล่าเนื้อเรื่องของ BERSERK ให้ฟังหน่อย". null = the story of nothing named. */
export function readPlotTitle(text: string): string | null {
  const t = text.normalize('NFC').trim()
  if (t.length > 140 || !TELL.test(t) || THIS_ONE.test(t) || /เว็บ|\bwebsite\b/i.test(t) || NTH.some(([re]) => re.test(t)) || RECOMMEND.test(t) || looksLikeDescription(t)) return null
  let left = t.replace(new RegExp(TELL.source, 'gi'), ' ')
  for (let i = 0; i < 3; i++) left = left.replace(TELL_FILLER, ' ').trim()
  left = left.replace(/^(?:ของ|เรื่อง|มังงะ|นิยาย|ไลท์โนเวล|การ์ตูน|หนังสือ|เล่า|\s)+/, '').replace(/\s+(?:มัน|นี่|เป็น|มี|เนื้อ)$/, '').replace(/\s+/g, ' ').trim()
  // "What are light novels about", "a funny story": a kind of book, not a title.
  return letters(left) >= 2 && !POINTING.test(left) && letters(readClues(left).rest) > 2 ? left : null
}
/** Who made it: "ใครเขียน BLEACH", "ผู้แต่งโบรุโตะคือใคร", "who wrote Witch Watch". Not "what else did they write". */
const MAKER = 'ผู้แต่ง|ผู้เขียน|คนเขียน|คนแต่ง|นักเขียน|นักวาด|ผู้วาด|คนวาด'
const WHO = new RegExp(`ใคร(?:เป็น)?\\s*(?:คน)?(?:เขียน|แต่ง|วาด|${MAKER})|(?:${MAKER})[^\\n]{0,80}ใคร|(?:เขียน|แต่ง|วาด)โดยใคร|\\bwho(?:'s| is| was)? (?:wrote|writes|drew|draws|made|created|(?:the )?(?:author|artist|writer|illustrator|mangaka))\\b`, 'i')
const WHO_WORDS = new RegExp(`ใคร|เป็น(?=\\s*(?:${MAKER}))|${MAKER}|(?:คน)?(?:เขียน|แต่ง|วาด)(?:โดย)?|คือ|\\b(?:who(?:'s)?|is|was|wrote|writes|drew|draws|made|created|author|artist|writer|illustrator|mangaka|of|by)\\b`, 'gi')
export function readWhoTitle(text: string): string | null {
  const t = text.normalize('NFC').trim()
  if (t.length > 140 || !WHO.test(t) || THIS_ONE.test(t) || NTH.some(([re]) => re.test(t))) return null
  let left = t.replace(WHO_WORDS, ' ')
  for (let i = 0; i < 3; i++) left = left.replace(TELL_FILLER, ' ').trim()
  left = left.replace(/^(?:ของ|เรื่อง|มังงะ|นิยาย|ไลท์โนเวล|การ์ตูน|หนังสือ|\s)+/, '').replace(/\s+(?:เป็น|นี่)$/, '').replace(/\s+/g, ' ').trim()
  return letters(left) >= 2 && !POINTING.test(left) ? left : null
}
export const asksWhoMadeThis = (text: string) => WHO.test(text) && THIS_ONE.test(text)
/** "What is this one about?", on a page or after a single card. */
export const asksPlotOfThis = (text: string) => PLOT.test(text) && THIS_ONE.test(text)

/** Code sees no refusal, but the message is short and has a sour or "more" word in it: worth asking the model. */
export const maybeRefusal = (text: string): boolean =>
  text.trim().length <= 70 && !ASKS_FACT.test(text) && /ไม่|เบื่อ|เก่าไป|สั้นไป|ยาวไป|เด็กไป|หนักไป|อื่น|อีก|\bnot\b|\bdon'?t\b|\bother|\belse\b|\bboring\b|\btoo\b/i.test(text)

// ---------------------------------------------------------------------------
// The model's reading
// ---------------------------------------------------------------------------
const ITEM_TYPES = ['manga', 'light_novel', 'novel', 'artbook']
const text = { type: 'string' }
export const INTENT_SCHEMA: Record<string, unknown> = {
  type: 'object',
  properties: {
    want: { type: 'string', enum: ['recommend', 'describe', 'lookup', 'other'] },
    refuses_last: { type: 'boolean' },
    genres: { type: 'array', items: { type: 'string', enum: GENRE_NAMES }, maxItems: 3 },
    avoid: { type: 'array', items: { type: 'string', enum: GENRE_NAMES }, maxItems: 3 },
    like: { type: 'array', items: text, maxItems: 2 },
    item_type: { anyOf: [{ type: 'string', enum: ITEM_TYPES }, { type: 'null' }] },
    publisher: { anyOf: [text, { type: 'null' }] },
    cover: text,
    story: text,
  },
  required: ['want', 'refuses_last', 'genres', 'avoid', 'like', 'item_type', 'publisher', 'cover', 'story'],
  additionalProperties: false,
}

/** Sent after the visitor's message, so everything before it is what the reply will read anyway (and stays cached). */
export const INTENT_NOTE = `# Do not answer yet
First read the visitor's newest message and fill the JSON. Use only what the visitor said; leave out what they did not say ([], null or "").
- want: recommend = wants something to read; describe = describes one book whose title they do not know; lookup = names a title, person or publisher; other = anything else.
- refuses_last: true only if they turn down the books of your last answer.
- genres: genres they want. avoid: genres they do not want. like: titles they want something similar to.
- item_type: manga, light_novel, novel or artbook, only if they said so. publisher: only if they named one.
- cover: everything they say is on the cover, translated to short English keywords: people, hair colour and length, clothes, pose, objects, place. Example: "girl, long red hair, white shirt, sitting, sofa".
- story: what they say happens in the story, in their own words.`

export interface ModelReading {
  want: 'recommend' | 'describe' | 'lookup' | 'other'
  refusesLast: boolean
  clues: Clues
}

/**
 * Checks the model's JSON. null = unusable. A wish the visitor's words do not support is dropped: a small model
 * likes to fill every field, and an invented filter empties the search.
 */
export function checkReading(value: unknown, said: string, houses: string[] = []): ModelReading | null {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const v = value as Record<string, unknown>
  if (v.want !== 'recommend' && v.want !== 'describe' && v.want !== 'lookup' && v.want !== 'other') return null
  const list = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string') : [])
  const line = (x: unknown, max: number) => (typeof x === 'string' && !/^(?:none|null|n\/a|unknown)$/i.test(x.trim()) ? (clip(x, max) ?? '') : '')
  const read = readClues(said, houses).clues
  const genres = [...new Set(list(v.genres).filter((g) => GENRE_NAMES.includes(g)))].slice(0, 3)
  const avoid = [...new Set(list(v.avoid).filter((g) => GENRE_NAMES.includes(g) && !genres.includes(g)))].slice(0, 3)
  const named = /คล้าย|เหมือน|แบบ|แนวเดียว|ชอบ|\blike|\bsimilar|\blov|\benjoy/i.test(said)
  // The title itself when it is in the message, or one Latin / Thai spelling of it for the search.
  const like = named ? list(v.like).map((s) => clip(s, 80) ?? '').filter((s) => s.length >= 2 && !GENRE_NAMES.some((g) => fold(g) === fold(s)) && !POINTING.test(s)).slice(0, 2) : []
  const type = typeof v.item_type === 'string' && ITEM_TYPES.includes(v.item_type) && TYPES.some(([re]) => re.test(said)) ? (read.itemType ?? v.item_type) : read.itemType
  const cover = line(v.cover, 200)
  const publisher = line(v.publisher, 60)
  return {
    want: v.want,
    refusesLast: v.refuses_last === true,
    clues: {
      genres: read.genres.length ? read.genres : genres,
      avoid: read.avoid.length ? read.avoid : avoid,
      like: read.like.length ? read.like : like,
      itemType: type,
      completedOnly: read.completedOnly,
      maxVolumes: read.maxVolumes,
      older: read.older,
      publisher: read.publisher ?? (publisher.length >= 2 && fold(said).includes(fold(publisher)) ? publisher : null),
      // English keywords were asked for; a Thai copy of the message would only repeat what the index reads itself.
      cover: /[฀-๿]/.test(cover) ? '' : cover,
      story: line(v.story, 200),
    },
  }
}

// ---------------------------------------------------------------------------
// One question after two refusals
// ---------------------------------------------------------------------------
const TYPE_ASK: Record<Lang, string> = { th: 'อยากได้แบบไหน มังงะ ไลท์โนเวล หรือนิยาย', en: 'Would you like a manga, a light novel or a novel?' }
const GENRE_TH: Record<string, string> = {
  Romance: 'โรแมนติก', Fantasy: 'แฟนตาซี', Mystery: 'ลึกลับ', Detective: 'สืบสวน', Action: 'แอ็กชัน', Adventure: 'ผจญภัย', Comedy: 'ตลก', Drama: 'ดราม่า', Horror: 'สยองขวัญ', Thriller: 'ระทึกขวัญ',
  'Science Fiction': 'ไซไฟ', 'Slice of Life': 'ชีวิตประจำวัน', School: 'วัยเรียน', Sport: 'กีฬา', Isekai: 'ต่างโลก', Supernatural: 'เหนือธรรมชาติ', Historical: 'อิงประวัติศาสตร์', 'Romantic Comedy': 'โรแมนติกคอมเมดี้', "Boys' Love": 'วาย', Yuri: 'ยูริ',
}

/**
 * The question that says most about what is still unknown. After two answers that missed, another list is a guess.
 * `nearby`: genres of what the search would show next, so the choices on offer exist in the catalog.
 */
export function askOne(intent: Intent, nearby: string[], lang: Lang): string {
  const th = lang === 'th'
  const { clues, words } = intent
  const questions: string[] = []
  if (intent.family === 'other') questions.push(th ? 'กำลังหาเล่มที่จำได้บางส่วนอยู่ หรืออยากให้แนะนำเรื่องใหม่ แบบไหนใกล้กว่ากัน' : 'Are you looking for a book you partly remember, or for something new to read?')
  if (intent.family === 'describe') {
    if (!clues.itemType) questions.push(th ? 'เล่มที่หาเป็นแบบไหน มังงะ ไลท์โนเวล หรือนิยาย' : 'Is the book you are looking for a manga, a light novel or a novel?')
    const seen = new Set(coverTokens(`${clues.cover}, ${thaiCoverText(words)}, ${words}`))
    if (![...seen].some((t) => t.startsWith('hair:'))) questions.push(th ? 'จำสีผมหรือชุดของตัวละครบนปกได้ไหม' : 'Do you remember the hair colour or the clothes of the character on the cover?')
    questions.push(th ? 'จำได้ไหมว่าเนื้อเรื่องเกี่ยวกับอะไร หรือตัวเอกเป็นใคร' : 'Do you remember what the story is about, or who the main character is?')
    questions.push(th ? 'เห็นเล่มนี้ประมาณปีไหน หรือจำสำนักพิมพ์ได้ไหม' : 'Roughly when did you see it, or do you remember the publisher?')
  } else {
    if (!clues.itemType) questions.push(TYPE_ASK[lang])
    const known = new Set([...clues.genres, ...clues.avoid])
    const choices = nearby.filter((g) => !known.has(g) && (!th || GENRE_TH[g])).slice(0, 3)
    const names = choices.map((g) => (th ? GENRE_TH[g] : g.toLowerCase()))
    if (names.length >= 2) {
      const listed = `${names.slice(0, -1).join(', ')} ${th ? 'หรือ' : 'or'} ${names[names.length - 1]}`
      questions.push(clues.genres.length ? (th ? `อยากให้หนักไปทางแนวไหน ${listed}` : `Should it lean towards ${listed}?`) : th ? `อยากได้แนวไหน เช่น ${listed}` : `Which genre: ${listed}, or another?`)
    } else questions.push(th ? 'อยากได้แนวไหนเป็นพิเศษ' : 'Which genre would you like?')
    questions.push(th ? 'ช่วยบอกชื่อเรื่องที่ชอบสักเรื่องได้ไหม จะได้หาที่ใกล้เคียง' : 'Could you name one series you liked, so I can look for something close to it?')
    questions.push(th ? 'อยากได้แบบไหน เรื่องสั้นไม่กี่เล่ม หรือเรื่องยาว' : 'Something short, or a long series?')
  }
  // The second refusal gets the first question, the fourth the next one.
  const pick = questions[Math.min(questions.length - 1, Math.max(0, Math.floor(intent.streak / 2) - 1))]
  return th ? `ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: ${pick}` : `Sorry, that was not it either. One question so I can look in the right place: ${pick}`
}
