// Whether a message turns down the last answer. One set of rules for both sides: the server searches again by it
// (chat/core/intent.ts) and the browser marks the cards it is about (src/lib/chatSession.ts imports this file). No
// dependencies and no globals, so it runs in Deno, Node and the browser.
import type { ChatRejectReason } from './chat-contract.ts'

export interface Refusal {
  reason?: ChatRejectReason
  /** "Something you said is wrong, check again": the facts are doubted, the books are not turned down. */
  recheck: boolean
  /** "Any others?" asks for more without turning anything down: it does not count towards two in a row. */
  more: boolean
}

const NO_TITLE =
  /(?:จำ|นึก|รู้|ทราบ)ชื่อ(?:เรื่อง|หนังสือ|นิยาย|มังงะ|การ์ตูน)?(?:นี้|นั้น)?(?:ไม่|ม่าย|มิ)|ไม่(?:รู้|ทราบ|แน่ใจ)(?:ว่า)?ชื่อ|ลืมชื่อ|(?:can'?t|cannot|can ?not|don'?t|do not|couldn'?t)\s+(?:remember|recall|know|think of)\s+(?:the|its|what the)?\s*(?:title|name)|(?:forgot|forgotten|forget)\s+(?:the|its)?\s*(?:title|name)/i

/**
 * The visitor says they cannot name the book, or says what its cover shows: a request for
 * find_by_description. Deliberately narrow; everything else is left to the model.
 */
export const looksLikeDescription = (text: string) => NO_TITLE.test(text) || /หน้าปก|บนปก|ปก(?:เป็น|มี)|\bthe cover (?:shows|has|is|was|had)\b|\bon the cover\b/i.test(text)

/** Small words people start with: "อืม ไม่ใช่", "hmm, no". */
export const OPENERS = /^(?:[\s,.!?…~]+|(?:อืม+|อื้ม|เอ่อ|อ๋อ|อ้อ|โอเค|ขอโทษ(?:ที|นะ)?|โทษที|แต่|แต่ว่า|ขอบคุณ|hmm+|umm*|uh|oh|ok(?:ay)?|sorry|thanks|but|well|ah)(?=[\s,.!?…~]|ไม่|ยัง|เคย|$))+/i

/** "ไม่ใช่" is a refusal when it is about what was shown, not when it starts an ordinary sentence ("ไม่ใช่แค่...", "ไม่ใช่แฟนมังงะแต่..."). */
const NOT_IT =
  /^(?:ยัง)?ไม่ใช่(?=$|[\s,.!?…]|เลย|อะ|อ่ะ|นะ|น่ะ|ครับ|ค่ะ|คะ|จ้า|ๆ|นี่|นี้|เล่ม|เรื่อง|อัน|แบบ|แนว|ตัว|พวก|ทั้ง|สัก|ที่(?:หา|ต้อง|อยาก|ชอบ|ขอ|บอก|คิด)|หมายถึง|มังงะ|นิยาย|ไลท์|การ์ตูน)/
/** Things pointed at, before the "no": "เล่มนี้ไม่ใช่", "ทุกเรื่องเคยอ่านแล้ว". */
export const POINTED = /^(?:(?:อัน|เล่ม|เรื่อง|พวก|แบบ|แนว)(?:นี้|นั้น|พวกนี้|เหล่านี้|แรก|ที่(?:แนะนำ|ให้|บอก)(?:มา)?)+|ทั้งหมด(?:นี้|นั้น)?|ทุก(?:เล่ม|เรื่อง|อัน)|ที่(?:แนะนำ|ให้|บอก)มา|(?:this|these|that|those|they|all of (?:them|these|those))(?: ones?| books?)?(?: is| are|'s|'re)?)\s*(?:ก็|นี่|มัน|เลย|ๆ|\s)*/i
const TURNED = /^(?:ยัง|ก็|\s)*(?:ไม่เอา(?!ไหน|ถ่าน)|ไม่ตรง|ไม่ชอบ|ไม่ถูกใจ|ไม่โดน|ไม่ค่อย(?:ตรง|ชอบ|โดน|ถูกใจ)|ไม่อยาก(?:ได้|อ่าน)|คนละ(?:แนว|เรื่อง|เล่ม)|ผิด(?:แนว|เรื่อง|เล่ม))/
const TURNED_EN =
  /^(?:(?:no|nope|nah)(?=[\s,.!?…]|$|[^a-z])(?!,?\s+(?:idea|problem|problems|worries|thanks|thank you|rush|spoilers?|longer|matter|doubt|one)\b)|not?\s+(?:this|that|these|those|it|them|the (?:one|ones|right|book|same)|what i|quite|really|for me|my (?:taste|thing)|อัน|เล่ม|เรื่อง|แนว)|(?:that|this|it)(?:'s| is)(?: still)? not (?:it|this|that|the|what|right|quite)|(?:that|this|it) (?:isn'?t|ain'?t) (?:it|the|what|right|quite)|none of (?:these|those|them)|(?:the )?wrong (?:one|book|series|genre)|wrong(?: (?:again|still))?\s*(?=[,.!?…]|$)|(?:i )?(?:don'?t|didn'?t|do not) (?:like|want) (?:this|that|these|those|it|them|any)\b)/i

/** "Read it": not when the sentence goes on to say they loved it, or asks about it. */
export const READ = /(?:เคย\s*(?:อ่าน|read)(?:\s*(?:ไป|หมด|จบ|มา|แล้ว|ทั้งหมด|เล่มนั้น|เล่มนี้|เรื่องนี้|เรื่องนั้น|อัน(?:นี้|นั้น)|พวกนี้|ทุก(?:เรื่อง|เล่ม)|แล้ว))*|(?:already\s*)?อ่าน(?:ไป|หมด|จบ|ครบ)*แล้ว|(?:i(?:'ve| have)? )?already (?:read|own|have|know|finished)(?: (?:it|this|that|these|those|them|all|both|one|ones|of|book|books|series))*|(?:i(?:'ve| have)) read (?:it|this|that|these|those|them|all)(?: (?:already|before|one|ones|book|books|all|of|them|these))*)/i
const ENJOYED = /ชอบมาก|ชอบ(?!แนวอื่น)|สนุก|ติดใจ|ประทับใจ|รักเลย|loved?\b|liked\b|enjoy|great|amazing/i

const OTHERS_TH = /(?:เอา|ขอ|หา|ดู|ลอง|เปลี่ยน(?:เป็น)?|แนะนำ)\s*(?:เป็น)?(?:หนังสือ|นิยาย|มังงะ|ไลท์โนเวล|การ์ตูน)?[ก-๙]{0,12}?(?:เรื่อง|เล่ม|อัน|แนว|แบบ|ตัว)อื่น/
const OTHERS_EN = /(?:ขอ|เอา|หา|อยากได้)\s*(?:something|anything) else|(?:^|\b(?:give|show|find|recommend|suggest|want|try|get|look(?:ing)? for|ขอ|เอา)\b[^.?!]{0,24})\b(?:something|anything|someone) else\b|(?:^|\b(?:give|show|find|recommend|suggest|want|try|look(?:ing)? for)\b[^.?!]{0,24})\b(?:another|(?:a )?different|other)\b(?: \w+){0,2} ?(?:one|ones|book|books|series|manga|novel|novels|title|titles|genre)?/i
/** Asks for more of the same without saying no. */
const MORE = /^(?:(?:แล้ว)?(?:ยัง)?มี(?:เรื่อง|เล่ม|อัน|แบบ|แนว)?(?:อื่น)?(?:ๆ)?\s*(?:อีก|อื่น)(?:ไหม|มั้ย|มัย|บ้าง|หรือเปล่า|รึเปล่า|หรือไม่|\s)*|ขออีก[ก-๙\s]{0,14}|(?:any|got any|anything|what) (?:more|others?|else)(?: ones?| books?)?|more(?: please| like (?:this|these|that))?)[\s?!.]*$/i

/** "Any from other publishers?": more of the same, from somewhere else. Nothing is turned down. */
export const OTHER_HOUSE = /(?:สำนักพิมพ์|สนพ\.?|ค่าย)\s*อื่น|\b(?:other|another|(?:a )?different) publishers?\b/i

/** Sentences that only open like a no: "ไม่เอาสปอยล์นะ เรื่องแรก...", "ไม่ใช่เรื่องด่วนนะ แต่...". What follows is the message. */
const ASIDE = /^(?:ไม่เอา(?:แบบ)?\s*สปอย(?:ล์|เลอร์)?|ไม่ใช่เรื่อง(?:ด่วน|รีบ|ใหญ่|สำคัญ)(?:อะไร)?|no (?:spoilers?|rush|hurry)\b)(?:\s*(?:นะ|ครับ|ค่ะ|คะ|please))*[\s,.!]*(?:แต่(?:ว่า)?|but\b)?\s*/i
/**
 * After a "no", a question that wants an answer and not another list: "ไม่ใช่นิยายนะ ... มีกี่เล่ม", "no, tell me more
 * about the first one", "ไม่ชอบอ่านอีบุ๊ก มีเล่มกระดาษไหม". Narrower than ASKS_FACT: "not this, the one where..." is a clue.
 */
const THEN_ASKS =
  /เมื่อไหร่|เมื่อไร|กี่เล่ม|กี่บาท|ราคาเท่า|ออก(?:หรือ)?ยัง|เล่มล่าสุด|(?:ทำ|ใช้|เพิ่ม|กด|ดู)ยังไง|เกี่ยวกับอะไร|เล่าให้ฟัง|เล่าเรื่อง|\bwhen (?:is|does|will|did|was)\b|\bhow (?:do|to|many|much)\b|\bwhere (?:can|do|is)\b|\blatest volume\b|\btell me (?:more|about)\b|\bwhat(?:'s| is| are| was)\b[^.?!]{0,50}\babout\b/i
const THEN_HAVE = /มี.{0,40}(?:ไหม|มั้ย|หรือเปล่า|รึเปล่า)/
/** "Is there ..." that asks for other books, or adds to what is looked for. */
const HAVE_BOOKS = /อื่น|อีก|แนว|แบบ|ปก|(?:เล่ม|เรื่อง)ที่|นิยาย|มังงะ|ไลท์|โนเวล|การ์ตูน|\b(?:other|else|another|manga|novel)/i

/** Questions about one book or the site: "already read volume 3, when is 4 out?" is not a refusal. */
export const ASKS_FACT = /เมื่อไหร่|เมื่อไร|กี่เล่ม|กี่บาท|ราคา|ออก(?:หรือ)?ยัง|เล่มล่าสุด|เล่ม\s*\d+\s*(?:ออก|มี)|ยังไง|อย่างไร|วิธี|(?:ใช่|หรือ)(?:หรือ|รึ)?(?:ไหม|มั้ย|ไม่ใช่|เปล่า)|เหรอ|\bwhen\b|\bhow (?:do|to|many|much)\b|\bwhere\b|\bwhich volume\b|\blatest volume\b|\bvolume \d+ (?:out|available)/i
/** "Another book by this author" names something to look up. */
export const BY_SOMEONE = /ผู้แต่ง|นักเขียน|คนเขียน|คนแต่ง|นักวาด|คนวาด|สำนักพิมพ์|ของค่าย|\bby (?:the|this|that|same|him|her)\b|\b(?:author|artist|publisher)\b/i
const WRONG_INFO = /ข้อมูล[ก-๙\s]{0,18}(?:ผิด|ไม่ถูก|ไม่ตรง)|(?:ตอบ|บอก)ผิด|ช่วยเช็กใหม่|เช็[กค]ใหม่|(?:something|that|the) ?(?:in )?(?:that |the )?(?:answer|info|information)? ?(?:is|was) (?:wrong|incorrect|not (?:right|correct))|check again|wrong info/i

/**
 * Whether a message turns down the last answer. In code, before any model: a small model reads "ไม่ใช่" on its own as
 * a riddle. Sentences that only contain the words ("ไม่ใช่แค่...", "ใช่หรือไม่ใช่", "อ่านแล้วชอบมาก") are left alone.
 */
export function readRefusal(text: string): Refusal | null {
  const t = text.normalize('NFC').trim().replace(OPENERS, '').replace(ASIDE, '').trim()
  if (!t) return null
  if (WRONG_INFO.test(t)) return { reason: 'wrong_info', recheck: true, more: false }

  const rest = t.replace(POINTED, '')
  const no = [t, rest].some((x) => NOT_IT.test(x) || TURNED.test(x) || TURNED_EN.test(x))
  // "ไม่ใช่มังงะใช่ไหม" asks; "ไม่ใช่ใช่ไหม" does not exist. Only a question that is not also a plain no is one.
  if (no && /(?:ใช่|หรือ)(?:หรือ|รึ)?(?:ไหม|มั้ย|ไม่ใช่|เปล่า)|เหรอ/.test(t)) return null
  if (no && !OTHERS_TH.test(t) && !OTHERS_EN.test(t) && !/จำ.{0,20}ไม่ได้/.test(t) && (THEN_ASKS.test(t) || (THEN_HAVE.test(t) && !HAVE_BOOKS.test(t)))) return null
  if (!no) {
    if (MORE.test(t) && !BY_SOMEONE.test(t)) return { recheck: false, more: true }
    if (OTHER_HOUSE.test(t) && t.length <= 60 && !ASKS_FACT.test(t)) return { recheck: false, more: true }
    if (ASKS_FACT.test(t) || BY_SOMEONE.test(t)) return null
    // A new description, even one that says "I read it years ago", is a new question.
    if (looksLikeDescription(t)) return null
    const read = READ.test(t) && !ENJOYED.test(t) && !/จำได้|เมื่อก่อน|สมัย|นานมาแล้ว|years ago|long ago/i.test(t)
    // "Read it" has to be what the message is about, not a remark inside a longer one.
    const readFirst = read && (READ.exec(rest)?.index ?? 99) <= 12
    if (!readFirst && !OTHERS_TH.test(t) && !OTHERS_EN.test(t)) return null
  }

  const reason: ChatRejectReason | undefined =
    READ.test(t) && !ENJOYED.test(t)
      ? 'already_read'
      : /(?:คนละ|ผิด|ไม่ใช่|ไม่ชอบ|ไม่เอา|ไม่ตรง)แนว|แบบที่ชอบ|wrong genre|not my (?:taste|thing)/i.test(t)
        ? 'wrong_genre'
        : /ไม่ใช่(?:เล่ม|เรื่อง|อัน)|not?\s+(?:this|that|the)\s+(?:one|book)/i.test(t)
          ? 'not_the_one'
          : undefined
  return { ...(reason ? { reason } : {}), recheck: false, more: false }
}
