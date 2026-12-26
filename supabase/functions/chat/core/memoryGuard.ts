// Whether a reply given without looking anything up says things only the catalog can know. A small model asked "who
// wrote BLEACH" or for "a Japanese detective novel" now and then skips the tools and makes up a name, a book and
// even its link. Its first text is held back until this has read it (loop.ts); a reply that fails is never shown.
import { readClues } from './intent.ts'
import { fold } from './util.ts'

/** Asks for a fact about books: an answer without a tool is a guess, however it reads. */
const FACT =
  /ใคร(?:เป็น)?(?:คน)?(?:เขียน|แต่ง|วาด|แปล)|(?:ผู้แต่ง|คนเขียน|คนแต่ง|นักเขียน|นักวาด|คนวาด|ผู้แปล)[^\n]{0,80}ใคร|(?:เล่ม|เรื่อง)[^\n]{0,20}กว่า|กี่เล่ม|เล่มไหนแล้ว|ถึงเล่ม|เล่มล่าสุด|(?:ออก|วางขาย|วางแผง)(?:เมื่อ|วัน|ตอน|หรือยัง|รึยัง|ยัง)|ราคา|กี่บาท|สำนักพิมพ์(?:ไหน|อะไร)|จบ(?:หรือ|รึ)?ยัง|\bwho (?:wrote|writes|draws|drew|is the (?:author|artist|writer))\b|\bhow many volumes\b|\blatest volume\b|\bwhen (?:did|does|is|was|will)\b[^?]*\b(?:out|release|released|publish|published)\b|\bhow much (?:is|does)\b|\bwhich publisher\b/i
/** How the site works is answered from the guide in the prompt. */
const SITE = /วิธี|ยังไง|อย่างไร|เว็บ|บัญชี|ล็อกอิน|เข้าสู่ระบบ|\bhow (?:do|can|to)\b|\bwebsite\b|\baccount\b/i
/** Speaks for the catalog. */
const NOT_THERE = /(?:ไม่|ยังไม่)(?:มี|พบ|เจอ)[^\n]{0,60}(?:ใน)?แคตตาล็อก|แคตตาล็อก[^\n]{0,30}ไม่(?:มี|พบ)|\bnot (?:yet )?(?:in|part of) (?:the|our) catalog\b/i
const NAMED = /\*\*([^*\n]{3,120})\*\*|["“«]([^"”»\n]{3,120})["”»]|\[([^\]\n]{3,120})\]\(/g
const LINK = /\/(?:series|book|merch)\/([^\s)"'\]]+)/gi

/** `asked`: the newest message. `known`: everything this reply could have read a name in: prompt, page, conversation. */
export function fromMemory(reply: string, asked: string, known: string): boolean {
  if (!reply.trim()) return false
  const site = SITE.test(asked)
  if (!site && FACT.test(asked)) return true
  const have = fold(known)
  for (const m of reply.matchAll(LINK)) if (!have.includes(fold(m[1]))) return true
  if (!site && NOT_THERE.test(reply)) return true
  for (const m of reply.matchAll(NAMED)) {
    const name = (m[1] ?? m[2] ?? m[3]).replace(/[*:]+/g, '').trim()
    // "**แฟนตาซี**", "**Light novel**": a kind of book, not a book.
    if (name.length >= 3 && !have.includes(fold(name)) && readClues(name).rest.replace(/[^\p{L}\p{N}]/gu, '').length > 2) return true
  }
  return false
}

export const LOOK_IT_UP =
  'The visitor did not see your last message: it stated things about books that you did not look up. Call a tool now (check_availability for a title: its volumes, dates, publisher; search_catalog for creators and everything else; recommend for something to read) and answer only from its result. No book, person, number or link from memory.'
