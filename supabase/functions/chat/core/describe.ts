// Describe-to-find: the search behind the find_by_description tool. A visitor who does not know a title
// describes the cover ("a blonde girl sitting on a sofa") or the story; this ranks the books of a local
// description index against that. Pure code: no network, files or clock. The local server loads the
// index from disk (scripts/describe/lib/load.mjs) and hands it in; the Edge Function has none.
//
// Three signals, each optional per book:
//   cover, lexical    BM25 over the English cover description (written by a vision model), with
//                     "hair:blonde"-style field tokens so that a yellow background is not blonde hair
//   story, lexical    BM25 over character trigrams of the Thai synopsis and titles (Thai has no spaces)
//   embeddings        cosine between the query and the stored vectors, when an embedder is available
// A book is a candidate only when one signal clears an absolute bar, so "nothing matches" is an answer.
import type { Lang } from './util.ts'

export interface DescribeRow {
  id: string
  series_id: string
  title: string
  series_title: string | null
  volume: number | null
  item_type: string | null
  edition: string | null
  publisher: string | null
  genres: string[]
  synopsis: string | null
  cover_url: string | null
  /** The cover description, in the fixed shape scripts/describe/lib/vision.mjs asks for. null = not described yet. */
  cover: string | null
  /** Unit-length embedding of the cover description / of the synopsis, when embeddings were built. */
  cover_vec?: Float32Array | null
  story_vec?: Float32Array | null
}

export interface DescribeQuery {
  /** The visitor's own words. */
  description: string
  /** English keywords for the cover, as the model extracted them. */
  cover: string
  /** Keywords for the story. */
  story: string
  itemType: string | null
  genre: string | null
  limit?: number
}

export interface DescribeHit {
  row: DescribeRow
  score: number
  /** 0..1 each; a side that did not clear its bar is 0. */
  coverScore: number
  storyScore: number
  /** Canonical cover terms of the query found in this cover's description, e.g. ["girl", "hair:blonde", "sofa"]. */
  coverTerms: string[]
  /** The part of the synopsis that matched best. */
  snippet: string | null
}

export interface DescribeInfo {
  books: number
  /** Books that have a cover description. */
  described: number
  with_synopsis: number
  /** Books per item type. */
  types: Record<string, number>
  /** Cover descriptions per item type. */
  described_types: Record<string, number>
  /** Stored vectors exist and an embedder was given. */
  embeddings: boolean
}

export interface DescribeResult {
  hits: DescribeHit[]
  /** Whether the query embedding was used for this search (false = lexical only). */
  embeddings: boolean
  /** What the query asked about, after reading it. */
  asked: { cover: boolean; story: boolean }
}

export interface DescribeIndex {
  info: DescribeInfo
  search(query: DescribeQuery): Promise<DescribeResult>
}

export type Embedder = (texts: string[]) => Promise<ArrayLike<number>[]>

// ---------------------------------------------------------------------------
// Cover vocabulary
// ---------------------------------------------------------------------------
const COLOURS = new Set(['black', 'white', 'red', 'pink', 'orange', 'yellow', 'green', 'blue', 'purple', 'brown', 'grey', 'silver', 'blonde', 'gold'])

/** Words that mean the same thing on a cover, folded to one. */
const CANON: Record<string, string> = {
  blond: 'blonde', flaxen: 'blonde', golden: 'gold',
  gray: 'grey', violet: 'purple', lavender: 'purple', crimson: 'red', scarlet: 'red', navy: 'blue', teal: 'green', beige: 'brown', tan: 'brown', cream: 'white',
  woman: 'girl', women: 'girl', female: 'girl', lady: 'girl', schoolgirl: 'girl', heroine: 'girl', girls: 'girl', females: 'girl',
  man: 'boy', men: 'boy', male: 'boy', guy: 'boy', schoolboy: 'boy', boys: 'boy', males: 'boy',
  couch: 'sofa', armchair: 'sofa', settee: 'sofa',
  seated: 'sit', sitting: 'sit', sits: 'sit', sat: 'sit',
  standing: 'stand', stands: 'stand',
  lying: 'lie', laying: 'lie', lies: 'lie', reclining: 'lie',
  smiling: 'smile', smiles: 'smile', grin: 'smile', grinning: 'smile',
  crying: 'cry', tears: 'cry', tearful: 'cry',
  holding: 'hold', holds: 'hold',
  hugging: 'hug', embracing: 'hug', embrace: 'hug', hugs: 'hug',
  katana: 'sword', blade: 'sword', swords: 'sword',
  pistol: 'gun', rifle: 'gun', guns: 'gun',
  spectacles: 'glasses', eyeglasses: 'glasses', glasses: 'glasses',
  ocean: 'sea', beach: 'sea', seaside: 'sea', waves: 'sea',
  woods: 'forest', trees: 'forest', tree: 'forest',
  blossoms: 'blossom', sakura: 'blossom', petals: 'blossom',
  flowers: 'flower', roses: 'flower', rose: 'flower',
  kitten: 'cat', cats: 'cat', puppy: 'dog', dogs: 'dog',
  seifuku: 'uniform', sailor: 'uniform', blazer: 'uniform',
  armour: 'armor', armored: 'armor', armoured: 'armor',
  gown: 'dress', skirt: 'dress',
  nighttime: 'night', starry: 'star', stars: 'star',
  snowy: 'snow', rainy: 'rain', raining: 'rain',
  twintail: 'twintails', pigtails: 'twintails', twin: 'twintails',
  photograph: 'photo', photographic: 'photo', drawing: 'illustration', anime: 'illustration', manga: 'illustration', illustrated: 'illustration',
  two: '2', three: '3', one: '1', four: '4', couple: '2', pair: '2',
  children: 'child', kid: 'child', kids: 'child',
  wings: 'wing', horns: 'horn', ears: 'ear', books: 'book', eyes: 'eye', eyed: 'eye', haired: 'hair',
  elven: 'elf', elves: 'elf', magician: 'witch', mage: 'witch', wizard: 'witch', sorceress: 'witch',
  bedroom: 'bed', classroom: 'school', livingroom: 'living', motorbike: 'motorcycle', bike: 'bicycle', robots: 'robot', android: 'robot', mecha: 'robot',
}

const STOP = new Set(
  'a an the of on in at with and or to is are was be as by for from her his their its it this that there which who she he they them has have having wearing wears wear while looking look looks cover novel light story about into over under near next front back side around very large small some each other both no not none visible appears appear apparent apparently young style colors colours color colour dominant setting people person text title readable background foreground image picture shows show showing depicts features featuring character characters expression pose clothing i am im find me my where main volume vol cant dont remember know think called name something someone one whose what when how can could would please help trying try want need seen saw read reading among it its isnt was were been do does did you your we our but so if then than just only also really maybe probably kind sort like lot lots pile piles old new big little'.split(
    ' ',
  ),
)

/** "the book", "a light novel" in a request are the thing looked for, not something on the cover. */
const FRAMING = /\b(?:the|a|an|this|that|one)\s+(?:light\s+novel|book|novel|manga|series)\b|\bbook\s+cover\b/gi

/** Lower-case English words of a cover text, canonical, without stop words. */
function coverWords(text: string): string[] {
  const out: string[] = []
  for (const raw of text.replace(FRAMING, ' ').toLowerCase().replace(/[’']/g, '').match(/[a-z]+|\d+/g) ?? []) {
    let w = CANON[raw] ?? raw
    if (!(raw in CANON) && w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) w = CANON[w.slice(0, -1)] ?? w.slice(0, -1)
    if (STOP.has(raw) || STOP.has(w)) continue
    out.push(w)
  }
  return out
}

const HAIR_COLOUR: Record<string, string> = { yellow: 'blonde', gold: 'blonde', white: 'silver', grey: 'silver', platinum: 'silver', ginger: 'orange', auburn: 'red', dark: 'black', brunette: 'brown' }

/**
 * The tokens a cover text is indexed and searched by: its words, plus field tokens for what a colour or
 * length belongs to ("long blonde hair" -> hair:blonde, hair:long; "blue eyes" -> eye:blue).
 */
export function coverTokens(text: string): string[] {
  const out: string[] = []
  // Clause by clause, so that a colour never attaches to the hair of the next person.
  for (const clause of text.split(/[.;,\n:()]+/)) {
    const words = coverWords(clause)
    // A colour that describes hair or eyes is only that: "yellow hair" must not match a yellow background.
    const used = new Set<number>()
    const fields: string[] = []
    for (let i = 0; i < words.length; i++) {
      const w = words[i]
      if (w !== 'hair' && w !== 'eye') continue
      // Modifiers come before the noun ("long blonde hair"); a few models write "hair blonde" instead.
      const near: number[] = []
      for (let j = i - 1; j >= Math.max(0, i - 3) && words[j] !== 'hair' && words[j] !== 'eye'; j--) near.push(j)
      if (!near.length) for (let j = i + 1; j <= i + 2 && j < words.length && words[j] !== 'hair' && words[j] !== 'eye'; j++) near.push(j)
      for (const j of near) {
        const m = words[j]
        const colour = w === 'hair' ? (HAIR_COLOUR[m] ?? m) : m
        if (COLOURS.has(colour)) {
          fields.push(`${w}:${colour}`)
          used.add(j)
        } else if (w === 'hair' && (m === 'long' || m === 'short' || m === 'twintails' || m === 'ponytail' || m === 'braid')) fields.push(`hair:${m}`)
      }
    }
    for (let i = 0; i < words.length; i++) {
      if (used.has(i)) continue
      // "blonde" on its own is still hair.
      if (words[i] === 'blonde') fields.push('hair:blonde')
      else out.push(words[i])
    }
    out.push(...fields)
  }
  return out
}

// ---------------------------------------------------------------------------
// Thai cover words -> English, for visitors who describe the cover in Thai. The model is asked to
// extract English keywords itself; this is the net under it when a small model does not.
// ---------------------------------------------------------------------------
const TH_COLOUR: [string, string][] = [
  ['บลอนด์', 'blonde'], ['บรอนด์', 'blonde'], ['บลอน', 'blonde'], ['เหลือง', 'yellow'], ['ทอง', 'gold'], ['ชมพู', 'pink'], ['แดง', 'red'], ['ส้ม', 'orange'], ['เขียว', 'green'],
  ['น้ำเงิน', 'blue'], ['ฟ้า', 'blue'], ['ม่วง', 'purple'], ['ดำ', 'black'], ['ขาว', 'white'], ['เทา', 'grey'], ['เงิน', 'silver'], ['น้ำตาล', 'brown'],
]
const TH_COLOUR_RE = TH_COLOUR.map(([th]) => th).join('|')
const colourOf = (th: string) => TH_COLOUR.find(([t]) => t === th)?.[1] ?? ''

/** Longest first where one contains another. [Thai, English as coverTokens reads it]. */
const TH_WORDS: [string, string][] = [
  ['ห้องนั่งเล่น', 'living room'], ['ห้องเรียน', 'classroom school'], ['ห้องนอน', 'bedroom'], ['ห้องสมุด', 'library'], ['ห้องครัว', 'kitchen'],
  ['ชุดนักเรียน', 'school uniform'], ['ชุดว่ายน้ำ', 'swimsuit'], ['ชุดเกราะ', 'armor'], ['ชุดเมด', 'maid'], ['ชุดแต่งงาน', 'wedding dress'], ['ชุดเจ้าสาว', 'wedding dress'],
  ['เด็กผู้หญิง', 'girl'], ['เด็กผู้ชาย', 'boy'], ['ผู้หญิง', 'girl'], ['ผู้ชาย', 'boy'], ['หญิงสาว', 'girl'], ['ชายหนุ่ม', 'boy'], ['สาวน้อย', 'girl'], ['เด็กสาว', 'girl'], ['เด็กหนุ่ม', 'boy'],
  ['สองคน', '2'], ['สามคน', '3'], ['คนเดียว', '1'], ['คู่รัก', '2'],
  ['ผมยาว', 'long hair'], ['ผมสั้น', 'short hair'], ['ทวินเทล', 'twintails hair'], ['ผมแกละ', 'twintails hair'], ['หางม้า', 'ponytail hair'], ['ผมเปีย', 'braid hair'],
  ['โซฟา', 'sofa'], ['เก้าอี้', 'chair'], ['เตียง', 'bed'], ['โต๊ะ', 'table'], ['หน้าต่าง', 'window'], ['ประตู', 'door'],
  ['นั่ง', 'sit'], ['ยืน', 'stand'], ['นอน', 'lie'], ['ยิ้ม', 'smile'], ['ร้องไห้', 'cry'], ['กอด', 'hug'], ['จับมือ', 'hold hands'], ['วิ่ง', 'running'], ['กระโดด', 'jumping'],
  ['ดาบ', 'sword'], ['ปืน', 'gun'], ['ธนู', 'bow'], ['ไม้เท้า', 'staff'], ['คทา', 'staff'], ['โล่', 'shield'], ['หนังสือ', 'book'], ['ร่ม', 'umbrella'], ['แว่น', 'glasses'], ['หมวก', 'hat'],
  ['ดอกไม้', 'flower'], ['ซากุระ', 'blossom'], ['กุหลาบ', 'flower'], ['แมว', 'cat'], ['สุนัข', 'dog'], ['หมา', 'dog'], ['มังกร', 'dragon'], ['นก', 'bird'], ['ม้า', 'horse'], ['กระต่าย', 'rabbit'],
  ['ทะเล', 'sea'], ['ชายหาด', 'sea'], ['โรงเรียน', 'school'], ['ท้องฟ้า', 'sky'], ['กลางคืน', 'night'], ['พระจันทร์', 'moon'], ['ดวงจันทร์', 'moon'], ['ดวงดาว', 'star'], ['หิมะ', 'snow'], ['ฝน', 'rain'],
  ['ป่า', 'forest'], ['ปราสาท', 'castle'], ['เมือง', 'city'], ['ภูเขา', 'mountain'], ['ครัว', 'kitchen'], ['ร้านกาแฟ', 'cafe'], ['คาเฟ่', 'cafe'], ['รถไฟ', 'train'], ['จักรยาน', 'bicycle'],
  ['กิโมโน', 'kimono'], ['ยูกาตะ', 'yukata'], ['เมด', 'maid'], ['กระโปรง', 'dress'], ['เดรส', 'dress'], ['ผ้าพันคอ', 'scarf'], ['ผ้ากันเปื้อน', 'apron'], ['ริบบิ้น', 'ribbon'], ['มงกุฎ', 'crown'],
  ['หูแมว', 'cat ear'], ['หูสัตว์', 'animal ear'], ['ปีก', 'wing'], ['หาง', 'tail'], ['เอลฟ์', 'elf'], ['แม่มด', 'witch'], ['อัศวิน', 'knight'], ['เจ้าหญิง', 'princess'], ['เจ้าชาย', 'prince'], ['ปีศาจ', 'demon'],
  ['แก้ว', 'cup'], ['เค้ก', 'cake'], ['อาหาร', 'food'], ['กีตาร์', 'guitar'], ['มือถือ', 'phone'], ['โทรศัพท์', 'phone'], ['กล้อง', 'camera'], ['ตุ๊กตา', 'doll'], ['หมอน', 'pillow'],
  ['ภาพถ่าย', 'photo'], ['รูปถ่าย', 'photo'],
  ['หุ่นยนต์', 'robot'], ['มอเตอร์ไซค์', 'motorcycle'], ['รถยนต์', 'car'], ['เครื่องบิน', 'airplane'], ['ยานอวกาศ', 'spaceship'], ['เรือ', 'boat'], ['โครงกระดูก', 'skeleton'], ['หัวกะโหลก', 'skull'],
  ['หน้ากาก', 'mask'], ['เลือด', 'blood'], ['เปลวไฟ', 'fire'], ['นาฬิกา', 'clock'], ['กระจก', 'mirror'], ['เปียโน', 'piano'], ['ไวโอลิน', 'violin'], ['โคมไฟ', 'lantern'], ['เทียน', 'candle'], ['บันได', 'stairs'],
  ['สะพาน', 'bridge'], ['ศาลเจ้า', 'shrine'], ['วัด', 'temple'], ['สวน', 'garden'], ['ทุ่งหญ้า', 'grass field'], ['ม้านั่ง', 'bench'], ['ระเบียง', 'balcony'], ['ผีเสื้อ', 'butterfly'], ['ปลา', 'fish'], ['งู', 'snake'], ['หมาป่า', 'wolf'], ['จิ้งจอก', 'fox'],
]

/** English cover text read out of a Thai description: "ผู้หญิงนั่งอยู่บนโซฟา ผมสีเหลือง" -> "blonde hair girl sit sofa". */
export function thaiCoverText(text: string): string {
  const parts: string[] = []
  let rest = text
  const take = (re: RegExp, to: (m: RegExpExecArray) => string) => {
    rest = rest.replace(re, (...args) => {
      parts.push(to(args as unknown as RegExpExecArray))
      return ' '
    })
  }
  // "ผม" is also "I": it is hair only in front of a colour.
  take(new RegExp(`ผม\\s*(?:สี)?\\s*(${TH_COLOUR_RE})`, 'g'), (m) => `${colourOf(m[1])} hair`)
  take(new RegExp(`(?:ดวง)?ตา\\s*(?:สี)?\\s*(${TH_COLOUR_RE})`, 'g'), (m) => `${colourOf(m[1])} eyes`)
  take(new RegExp(`(?:ชุด|เสื้อ|กระโปรง|เดรส)\\s*(?:สี)?\\s*(${TH_COLOUR_RE})`, 'g'), (m) => `${colourOf(m[1])} dress`)
  for (const [th, en] of TH_WORDS) {
    if (!rest.includes(th)) continue
    parts.push(en)
    rest = rest.split(th).join(' ')
  }
  take(new RegExp(`สี\\s*(${TH_COLOUR_RE})`, 'g'), (m) => colourOf(m[1]))
  return parts.join(', ')
}

/** Cover terms in Thai, for the reason shown on a card. Unknown terms stay in English. */
const TERM_TH: Record<string, string> = {
  girl: 'ผู้หญิง', boy: 'ผู้ชาย', sofa: 'โซฟา', sit: 'นั่ง', stand: 'ยืน', lie: 'นอน', smile: 'ยิ้ม', cry: 'ร้องไห้', hug: 'กอด', sword: 'ดาบ', gun: 'ปืน', book: 'หนังสือ',
  umbrella: 'ร่ม', glasses: 'แว่น', hat: 'หมวก', flower: 'ดอกไม้', blossom: 'ซากุระ', cat: 'แมว', dog: 'สุนัข', dragon: 'มังกร', sea: 'ทะเล', school: 'โรงเรียน', sky: 'ท้องฟ้า',
  night: 'กลางคืน', moon: 'พระจันทร์', star: 'ดาว', snow: 'หิมะ', rain: 'ฝน', forest: 'ป่า', castle: 'ปราสาท', city: 'เมือง', uniform: 'ชุดนักเรียน', maid: 'ชุดเมด', kimono: 'กิโมโน',
  swimsuit: 'ชุดว่ายน้ำ', armor: 'ชุดเกราะ', dress: 'กระโปรง', bed: 'เตียง', chair: 'เก้าอี้', window: 'หน้าต่าง', wing: 'ปีก', elf: 'เอลฟ์', witch: 'แม่มด', knight: 'อัศวิน', princess: 'เจ้าหญิง',
  photo: 'ภาพถ่าย', illustration: 'ภาพวาด', living: 'ห้องนั่งเล่น', kitchen: 'ครัว', cup: 'แก้ว', cake: 'เค้ก', food: 'อาหาร', phone: 'โทรศัพท์', '2': 'สองคน', '1': 'หนึ่งคน',
  'hair:long': 'ผมยาว', 'hair:short': 'ผมสั้น', 'hair:twintails': 'ผมทวินเทล', 'hair:ponytail': 'ผมหางม้า',
}
const COLOUR_TH: Record<string, string> = Object.fromEntries([...TH_COLOUR].reverse().map(([th, en]) => [en, th]))
COLOUR_TH.blonde = 'บลอนด์'
COLOUR_TH.blue = 'ฟ้า'

/** "ปก: ผู้หญิง ผมบลอนด์ นั่ง โซฟา" / "Cover: girl, blonde hair, sit, sofa". */
export function coverReason(terms: string[], lang: Lang): string {
  // A field token says more than its bare words: drop "hair", "blonde" when "hair:blonde" is there.
  const fields = terms.filter((t) => t.includes(':'))
  const covered = new Set(fields.flatMap((t) => t.split(':')))
  const shown = [...terms.filter((t) => !t.includes(':') && !covered.has(t) && t !== 'hair' && t !== 'eye'), ...fields].slice(0, 6)
  const one = (t: string) => {
    const [field, value] = t.split(':')
    if (value === undefined) return lang === 'th' ? (TERM_TH[t] ?? (COLOURS.has(t) ? `สี${COLOUR_TH[t] ?? t}` : t)) : t
    if (lang !== 'th') return `${value} ${field === 'eye' ? 'eyes' : field}`
    return TERM_TH[t] ?? `${field === 'hair' ? 'ผม' : 'ตาสี'}${COLOUR_TH[value] ?? value}`
  }
  // People first, then the rest, as a person would say it.
  const order = (t: string) => (t === 'girl' || t === 'boy' ? 0 : t.startsWith('hair:') ? 1 : t.startsWith('eye:') ? 2 : 3)
  const words = [...shown].sort((a, b) => order(a) - order(b)).map(one)
  return lang === 'th' ? `ปก: ${words.join(' ')}` : `Cover: ${words.join(', ')}`
}

// ---------------------------------------------------------------------------
// Thai text: character trigrams
// ---------------------------------------------------------------------------
/** Letters and digits only, lower case; Thai tone marks and vowels stay (they carry the word). */
export const squash = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ').trim()

/** Character trigrams inside each run of letters ("นางฟ้า ข้างห้อง" never yields a trigram across the space). */
export function trigrams(text: string): string[] {
  const out: string[] = []
  for (const run of squash(text).split(' ')) {
    if (run.length < 3) {
      if (run.length === 2) out.push(run)
      continue
    }
    for (let i = 0; i + 3 <= run.length; i++) out.push(run.slice(i, i + 3))
  }
  return out
}

/**
 * The tokens a synopsis or title is indexed by: trigrams for Thai (no spaces between words), whole
 * words for Latin text. Trigrams of English would match every English synopsis a little.
 */
export function storyTokens(text: string): string[] {
  const out: string[] = []
  for (const run of squash(text).split(' ')) {
    if (!run) continue
    if (/[\u0E00-\u0E7F]/.test(run)) {
      if (run.length < 3) out.push(run)
      else for (let i = 0; i + 3 <= run.length; i++) out.push(run.slice(i, i + 3))
    } else if (run.length >= 3 && !STOP.has(run) && !/^\d+$/.test(run)) out.push(run)
  }
  return out
}

const COVER_WORDS = /หน้าปก|บนปก|ภาพปก|รูปปก|ปก(?:เป็น|มี|คือ|รูป|หนังสือ|สี)|\bcovers?\b/i
const NO_TITLE =
  /(?:จำ|นึก|รู้|ทราบ)ชื่อ(?:เรื่อง|หนังสือ|นิยาย|มังงะ|การ์ตูน)?(?:นี้|นั้น)?(?:ไม่|ม่าย|มิ)|ไม่(?:รู้|ทราบ|แน่ใจ)(?:ว่า)?ชื่อ|ลืมชื่อ|(?:can'?t|cannot|can ?not|don'?t|do not|couldn'?t)\s+(?:remember|recall|know|think of)\s+(?:the|its|what the)?\s*(?:title|name)|(?:forgot|forgotten|forget)\s+(?:the|its)?\s*(?:title|name)/i

/** The text says what is on a cover. */
export const aboutCover = (text: string) => COVER_WORDS.test(text)

/**
 * The visitor says they cannot name the book, or says what its cover shows: a request for
 * find_by_description. Deliberately narrow; everything else is left to the model.
 */
export const looksLikeDescription = (text: string) => NO_TITLE.test(text) || /หน้าปก|บนปก|ปก(?:เป็น|มี)|\bthe cover (?:shows|has|is|was|had)\b|\bon the cover\b/i.test(text)

// ---------------------------------------------------------------------------
// BM25 over an inverted index held in typed arrays (the manga set is 35k books)
// ---------------------------------------------------------------------------
const K1 = 1.2
const B = 0.6

export interface LexScore {
  bm25: Float32Array
  /** Share of the query's weight each document contains (0..1): the absolute measure. */
  coverage: Float32Array
  /** How many distinct query terms each document contains. */
  matched: Uint8Array
  terms: string[]
  /** The highest bm25 of any document. */
  max: number
}

export class LexIndex {
  private terms = new Map<string, number>()
  private start: Int32Array
  private docs: Int32Array
  private tfs: Uint8Array
  private idf: Float32Array
  private norm: Float32Array
  readonly size: number
  readonly maxIdf: number

  /** `docs[i]` is the token list of document i (an empty list = the document has no text of this kind). */
  constructor(docs: string[][]) {
    this.size = docs.length
    const counts: Map<number, number>[] = []
    const df: number[] = []
    let total = 0
    let withText = 0
    for (const tokens of docs) {
      const tf = new Map<number, number>()
      for (const t of tokens) {
        let id = this.terms.get(t)
        if (id === undefined) {
          id = this.terms.size
          this.terms.set(t, id)
          df.push(0)
        }
        tf.set(id, (tf.get(id) ?? 0) + 1)
      }
      for (const id of tf.keys()) df[id]++
      counts.push(tf)
      total += tokens.length
      if (tokens.length) withText++
    }
    const n = Math.max(1, withText)
    const avg = total / n || 1
    this.start = new Int32Array(df.length + 1)
    for (let i = 0; i < df.length; i++) this.start[i + 1] = this.start[i] + df[i]
    this.docs = new Int32Array(this.start[df.length])
    this.tfs = new Uint8Array(this.start[df.length])
    const fill = this.start.slice(0, df.length)
    this.norm = new Float32Array(docs.length)
    for (let d = 0; d < docs.length; d++) {
      this.norm[d] = K1 * (1 - B + (B * docs[d].length) / avg)
      for (const [id, tf] of counts[d]) {
        this.docs[fill[id]] = d
        this.tfs[fill[id]++] = Math.min(255, tf)
      }
    }
    this.idf = new Float32Array(df.length)
    for (let i = 0; i < df.length; i++) this.idf[i] = Math.log(1 + (n - df[i] + 0.5) / (df[i] + 0.5))
    this.maxIdf = Math.log(1 + (n + 0.5) / 0.5)
  }

  /** Weight of a query term: its idf, or the highest possible one for a term no document has. */
  weight(term: string): number {
    const id = this.terms.get(term)
    return id === undefined ? this.maxIdf : this.idf[id]
  }

  /**
   * Scores every document against the query's distinct terms.
   * `coverage[d]` is the share of the query's weight that document d contains (0..1): the absolute measure.
   */
  score(queryTerms: string[]): LexScore {
    const terms = [...new Set(queryTerms)]
    const bm25 = new Float32Array(this.size)
    const coverage = new Float32Array(this.size)
    const matched = new Uint8Array(this.size)
    let all = 0
    for (const t of terms) all += this.weight(t)
    let max = 0
    if (!all) return { bm25, coverage, matched, terms, max }
    for (const t of terms) {
      const id = this.terms.get(t)
      if (id === undefined) continue
      const w = this.idf[id]
      for (let p = this.start[id]; p < this.start[id + 1]; p++) {
        const d = this.docs[p]
        const tf = this.tfs[p]
        bm25[d] += (w * tf * (K1 + 1)) / (tf + this.norm[d])
        coverage[d] += w / all
        if (matched[d] < 255) matched[d]++
        if (bm25[d] > max) max = bm25[d]
      }
    }
    return { bm25, coverage, matched, terms, max }
  }
}

// ---------------------------------------------------------------------------
// The index
// ---------------------------------------------------------------------------
/** The part of a cover description that describes the picture: the "Text:" line (printed words) is left out. */
const pictureOf = (cover: string) =>
  cover
    .split('\n')
    .filter((l) => !/^\s*text\s*:/i.test(l))
    .join('\n')

const NOVELS = new Set(['novel', 'light_novel'])
/** "นิยาย" is both novel and light novel to a visitor, so one asks for both. */
const typeMatches = (wanted: string | null, actual: string | null) => !wanted || wanted === actual || (NOVELS.has(wanted) && NOVELS.has(actual ?? ''))

/** Genre names a visitor's Thai words point at (the catalog writes genres in English). */
const TH_GENRES: [RegExp, string][] = [
  [/โรแมนติก|โรมานซ์|รักโรแมน|ความรัก|แนวรัก|romance|romantic/i, 'romance'], [/แฟนตาซี|fantasy/i, 'fantasy'], [/ต่างโลก|อิเซไค|isekai/i, 'isekai'], [/ตลก|คอมเมดี้|comedy/i, 'comedy'],
  [/สยองขวัญ|ผี|horror/i, 'horror'], [/สืบสวน|ปริศนา|mystery/i, 'mystery'], [/แอ็?คชั่น|ต่อสู้|action/i, 'action'], [/ดราม่า|drama/i, 'drama'], [/ชีวิตประจำวัน|slice of life/i, 'slice of life'],
  [/โรงเรียน|school/i, 'school'], [/ไซไฟ|วิทยาศาสตร์|sci-?fi/i, 'sci-fi'], [/ผจญภัย|adventure/i, 'adventure'], [/ยูริ|yuri/i, 'yuri'], [/วาย|boys.? love|\bbl\b/i, 'boys love'],
]

// Bars a signal has to clear. Set on the hosted light novels and novels with the sample of 216 described
// covers (prompts/chatbot.local-eval-describe.md has the numbers).
export const BARS = {
  /** Cover keywords (the model's, or read from Thai): share of their weight found in the description. */
  cover: 0.6,
  /** A whole English sentence used as cover words is noisier: a lower share, but at least three words. */
  coverSentence: 0.5,
  /** Share of the query's story weight found in synopsis + titles; a query without Thai needs more. */
  story: 0.34,
  storyLatin: 0.55,
  /**
   * bge-m3 cosine. Unrelated short texts already score 0.4 to 0.6, and how high depends on the query, so a
   * vector match must clear both a fixed floor and the query's own 90th percentile by a margin.
   */
  embedFloor: 0.6,
  embedMargin: 0.04,
  /** Cosine this far above the bar counts as a full match. */
  embedSpan: 0.12,
  /** Candidates below this share of the top score are dropped. */
  keep: 0.55,
}

const dot = (a: ArrayLike<number>, b: ArrayLike<number>) => {
  let s = 0
  const n = Math.min(a.length, b.length)
  for (let i = 0; i < n; i++) s += a[i] * b[i]
  return s
}
function unit(v: ArrayLike<number>): Float32Array {
  const out = Float32Array.from(v)
  const len = Math.sqrt(dot(out, out)) || 1
  for (let i = 0; i < out.length; i++) out[i] /= len
  return out
}

const hasThai = (s: string) => /[฀-๿]/.test(s)

export function buildDescribeIndex(rows: DescribeRow[], options: { embed?: Embedder; embedTimeoutMs?: number } = {}): DescribeIndex {
  const coverDocs = rows.map((r) => (r.cover ? coverTokens(pictureOf(r.cover)) : []))
  const storyDocs = rows.map((r) => storyTokens([r.title, r.series_title && !r.title.includes(r.series_title) ? r.series_title : '', r.synopsis ?? ''].join(' ')))
  const coverIndex = new LexIndex(coverDocs)
  const storyIndex = new LexIndex(storyDocs)
  const coverSets = coverDocs.map((d) => new Set(d))
  const genreSets = rows.map((r) => new Set(r.genres.map((g) => g.toLowerCase())))
  const anyVectors = rows.some((r) => r.cover_vec || r.story_vec)

  const types: Record<string, number> = {}
  const describedTypes: Record<string, number> = {}
  let described = 0
  let withSynopsis = 0
  for (const r of rows) {
    const t = r.item_type ?? 'other'
    types[t] = (types[t] ?? 0) + 1
    if (r.cover) {
      described++
      describedTypes[t] = (describedTypes[t] ?? 0) + 1
    }
    if (r.synopsis) withSynopsis++
  }
  const info: DescribeInfo = { books: rows.length, described, with_synopsis: withSynopsis, types, described_types: describedTypes, embeddings: anyVectors && !!options.embed }

  async function embedQuery(texts: string[]): Promise<(Float32Array | null)[] | null> {
    if (!options.embed || !anyVectors || texts.every((t) => !t)) return null
    const asked = texts.map((t) => t || ' ')
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      const vectors = await Promise.race([
        options.embed(asked),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('embed timeout')), options.embedTimeoutMs ?? 4000)
        }),
      ])
      if (!Array.isArray(vectors) || vectors.length !== texts.length) return null
      return vectors.map((v, i) => (texts[i] && v && v.length ? unit(v) : null))
    } catch {
      return null // lexical search still answers
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  function snippetOf(synopsis: string | null, queryGrams: Set<string>): string | null {
    if (!synopsis) return null
    const text = synopsis.replace(/\s+/g, ' ').trim()
    if (text.length <= 70) return text
    const lower = text.toLowerCase()
    // The 64-character window that holds the most of the query's trigrams.
    const hits = new Uint8Array(text.length)
    for (let i = 0; i + 3 <= lower.length; i++) if (queryGrams.has(lower.slice(i, i + 3))) hits[i] = 1
    let best = 0
    let bestAt = 0
    let run = 0
    const W = 64
    for (let i = 0; i < text.length; i++) {
      run += hits[i]
      if (i >= W) run -= hits[i - W]
      if (run > best) {
        best = run
        bestAt = Math.max(0, i - W + 1)
      }
    }
    const cut = text.slice(bestAt, bestAt + W).trim()
    return `${bestAt > 0 ? '…' : ''}${cut}${bestAt + W < text.length ? '…' : ''}`
  }

  async function search(query: DescribeQuery): Promise<DescribeResult> {
    // (the story side is left out when the visitor's words are about the cover: see storyText below)
    const limit = Math.max(1, Math.min(query.limit ?? 6, 6))
    const description = query.description.trim()
    // Cover side. Keywords: the model's English ones and what the Thai words say. Sentence: an English description as written.
    const keywordText = [query.cover, thaiCoverText(description)].filter(Boolean).join(', ')
    const sentenceText = hasThai(description) ? '' : description
    const keywordQuery = coverTokens(keywordText)
    const sentenceQuery = coverTokens(sentenceText)
    const coverText = [keywordText, sentenceText].filter(Boolean).join(', ')
    // Story side: the visitor's words and the story keywords against synopses and titles.
    // Words about the cover are not the story: a synopsis that mentions a robot on the moon is no match
    // for "a robot on the cover". Then only the story keywords (if the model gave any) are used.
    const storyText = (aboutCover(description) ? [query.story] : [description, query.story]).filter(Boolean).join(' ')
    const storyQuery = storyTokens(storyText)
    const storyBar = hasThai(storyText) ? BARS.story : BARS.storyLatin
    const wantedGenres = new Set<string>()
    for (const [re, genre] of TH_GENRES) if (re.test(`${storyText} ${query.genre ?? ''}`)) wantedGenres.add(genre)
    if (query.genre) wantedGenres.add(query.genre.trim().toLowerCase())

    const plain = (terms: string[]) => terms.filter((t) => !t.includes(':')).length
    // One distinct cover word is too little to call a match ("girl" is on most covers).
    const keywords = plain([...new Set(keywordQuery)]) >= 2 ? coverIndex.score(keywordQuery) : null
    const sentence = plain([...new Set(sentenceQuery)]) >= 3 ? coverIndex.score(sentenceQuery) : null
    const story = storyQuery.length ? storyIndex.score(storyQuery) : null
    const vectors = await embedQuery([coverText, storyText])
    const coverVec = vectors?.[0] ?? null
    const storyVec = vectors?.[1] ?? null

    // Vector side: cosines of every book, and the bar this query sets for itself.
    const cosines = (vec: Float32Array | null, pick: (r: DescribeRow) => Float32Array | null | undefined) => {
      if (!vec) return null
      const cos = new Float32Array(rows.length).fill(-1)
      const seen: number[] = []
      for (let i = 0; i < rows.length; i++) {
        const v = pick(rows[i])
        if (!v) continue
        cos[i] = dot(vec, v)
        seen.push(cos[i])
      }
      let bar = BARS.embedFloor
      if (seen.length >= 30) {
        seen.sort((a, b) => b - a)
        bar = Math.max(bar, seen[Math.floor(seen.length * 0.1)] + BARS.embedMargin)
      }
      return { cos, bar }
    }
    const coverCos = cosines(coverVec, (r) => r.cover_vec)
    const storyCos = cosines(storyVec, (r) => r.story_vec)
    const sim = (c: { cos: Float32Array; bar: number } | null, i: number) =>
      c && c.cos[i] >= c.bar ? 0.5 + 0.5 * Math.min(1, (c.cos[i] - c.bar) / BARS.embedSpan) : 0
    const lex = (s: LexScore | null, i: number, bar: number, least: number) =>
      s && s.max > 0 && s.coverage[i] >= bar && s.matched[i] >= least ? s.coverage[i] * (0.6 + 0.4 * (s.bm25[i] / s.max)) : 0

    const scored: DescribeHit[] = []
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]
      if (!typeMatches(query.itemType, row.item_type)) continue

      const byKeywords = lex(keywords, i, BARS.cover, 2)
      const bySentence = lex(sentence, i, BARS.coverSentence, 3)
      const lexCover = Math.max(byKeywords, bySentence)
      const embCover = sim(coverCos, i)
      const coverScore = Math.max(lexCover, 0.9 * embCover) + 0.1 * Math.min(lexCover, embCover)

      const lexStory = lex(story, i, storyBar, hasThai(storyText) ? 1 : 3)
      const embStory = sim(storyCos, i)
      const storyScore = Math.max(lexStory, 0.9 * embStory) + 0.1 * Math.min(lexStory, embStory)

      if (coverScore === 0 && storyScore === 0) continue
      let genres = 0
      for (const g of wantedGenres) if (genreSets[i].has(g)) genres++
      const score = coverScore + storyScore + Math.min(genres, 2) * 0.08
      // What to show as the reason: the cover words of the query this cover has (also when the vector made the match).
      const source = byKeywords >= bySentence && keywords ? keywords : (sentence ?? keywords)
      scored.push({
        row,
        score,
        coverScore,
        storyScore,
        coverTerms: coverScore > 0 && source ? source.terms.filter((t) => coverSets[i].has(t)) : [],
        snippet: null,
      })
    }

    scored.sort((a, b) => b.score - a.score || (a.row.edition ? 1 : 0) - (b.row.edition ? 1 : 0) || (a.row.volume ?? 0) - (b.row.volume ?? 0))
    const hits: DescribeHit[] = []
    const perSeries = new Map<string, number>()
    const covers = new Set<string>()
    const top = scored[0]?.score ?? 0
    for (const hit of scored) {
      if (hits.length >= limit || hit.score < top * BARS.keep) break
      // The regular and the limited edition share a cover: one card.
      const coverKey = hit.row.cover_url ?? hit.row.id
      if (covers.has(coverKey)) continue
      // A story matches every volume of its series: show the series once. A cover match is about one volume.
      const cap = hit.coverScore > 0 ? 3 : 1
      const used = perSeries.get(hit.row.series_id) ?? 0
      if (used >= cap) continue
      perSeries.set(hit.row.series_id, used + 1)
      covers.add(coverKey)
      hits.push(hit)
    }
    const grams = new Set(trigrams(storyText))
    for (const hit of hits) if (hit.storyScore > 0) hit.snippet = snippetOf(hit.row.synopsis, grams)

    return { hits, embeddings: !!(coverVec || storyVec), asked: { cover: keywordQuery.length + sentenceQuery.length > 0, story: storyQuery.length > 0 } }
  }

  return { info, search }
}

// ---------------------------------------------------------------------------
// Title suggestions for a misspelt title ("freiren" -> FRIEREN), used by check_availability and
// search_catalog when the catalog search finds nothing. Local only: it needs the list of series titles.
// ---------------------------------------------------------------------------
export interface TitleRow {
  id: string
  title: string
  original_title?: string | null
}
export interface TitleSuggester {
  /** The catalog title closest to a misspelt one, or null when nothing is close enough to be worth a search. */
  suggest(query: string): { id: string; title: string; search: string } | null
}

/** Edit distance with adjacent swaps counted as one edit, cut off above `max`. */
export function editDistance(a: string, b: string, max = 2): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  let prev2: number[] = []
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const row = [i]
    let low = i
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1
      let v = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + cost)
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2] + 1)
      row.push(v)
      if (v < low) low = v
    }
    if (low > max) return max + 1
    prev2 = prev
    prev = row
  }
  return prev[b.length]
}

const latinWords = (s: string) => s.toLowerCase().match(/[a-z]{3,}/g) ?? []

export function buildTitleSuggester(series: TitleRow[]): TitleSuggester {
  // Latin words of every title -> the series that carry them.
  const byWord = new Map<string, number[]>()
  const thai: { grams: Set<string>; at: number }[] = []
  series.forEach((s, at) => {
    const text = `${s.title} ${s.original_title ?? ''}`
    for (const w of new Set(latinWords(text))) {
      const list = byWord.get(w)
      if (list) list.push(at)
      else byWord.set(w, [at])
    }
    if (hasThai(s.title)) thai.push({ grams: new Set(trigrams(s.title.replace(/[a-z0-9]+/gi, ' '))), at })
  })
  const vocabulary = [...byWord.keys()]

  return {
    suggest(query) {
      const words = [...new Set(latinWords(query))]
      if (words.length) {
        // Every word of the query must be a word of the title, exactly or within one or two edits.
        const votes = new Map<number, { cost: number; words: string[] }>()
        for (const w of words) {
          const max = w.length >= 8 ? 2 : w.length >= 4 ? 1 : 0
          const seen = new Map<number, { d: number; word: string }>()
          for (const v of vocabulary) {
            const d = v === w ? 0 : max ? editDistance(w, v, max) : 9
            if (d > max) continue
            for (const at of byWord.get(v) ?? []) {
              const old = seen.get(at)
              if (!old || d < old.d) seen.set(at, { d, word: v })
            }
          }
          for (const [at, m] of seen) {
            const vote = votes.get(at) ?? { cost: 0, words: [] }
            vote.cost += m.d
            vote.words.push(m.word)
            votes.set(at, vote)
          }
        }
        let best: { at: number; cost: number; words: string[]; extra: number } | null = null
        // A title that has every word as written exists: the spelling is fine, whatever else is close.
        for (const v of votes.values()) if (v.words.length === words.length && v.cost === 0) return null
        for (const [at, v] of votes) {
          if (v.words.length < words.length) continue
          const extra = latinWords(`${series[at].title} ${series[at].original_title ?? ''}`).length
          if (!best || v.cost < best.cost || (v.cost === best.cost && extra < best.extra)) best = { at, cost: v.cost, words: v.words, extra }
        }
        if (best) return { id: series[best.at].id, title: series[best.at].title, search: best.words.join(' ') }
        return null
      }
      // A Thai title: the series whose title shares most of its trigrams.
      const grams = new Set(trigrams(query))
      if (grams.size < 3) return null
      let best: { at: number; dice: number } | null = null
      for (const t of thai) {
        if (!t.grams.size) continue
        let shared = 0
        for (const g of grams) if (t.grams.has(g)) shared++
        const dice = (2 * shared) / (grams.size + t.grams.size)
        if (dice >= 0.45 && (!best || dice > best.dice)) best = { at: t.at, dice }
      }
      return best && best.dice < 0.999 ? { id: series[best.at].id, title: series[best.at].title, search: series[best.at].title } : null
    },
  }
}
