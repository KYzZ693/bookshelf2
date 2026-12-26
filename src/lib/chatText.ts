import type { ChatMatchKey, ChatRejectReason } from '@/types/chat'

/** The words around scores and feedback, in Thai when the conversation is in Thai and in English otherwise. Part of the lazy chat chunk. */
const THAI = /[฀-๿]/
export const isThai = (text: string) => THAI.test(text)

/** The conversation's language: Thai as soon as the visitor has written any Thai. */
export const thaiConversation = (msgs: { role: string; text: string }[]) => msgs.some((m) => m.role === 'user' && isThai(m.text))

export interface ChatWords {
  /** Set as the lang attribute, so a screen reader switches voice inside the English interface. */
  lang: 'th' | 'en'
  match: (score: number) => string
  matchParts: Record<ChatMatchKey, string>
  matchFoot: string
  up: string
  down: string
  ask: string
  thanks: string
  why: string
  reasons: Record<Exclude<ChatRejectReason, 'other'>, string>
  note: string
  included: string
  again: string
  done: string
  notThis: string
  isOut: string
  change: string
  undo: string
}

const TH: ChatWords = {
  lang: 'th',
  match: (n) => `ตรง ${n}%`,
  matchParts: { request: 'ตรงกับที่ขอ', taste: 'ตรงรสนิยม', catalog: 'ข้อมูลในแคตตาล็อก', fresh: 'ยังไม่เคยแนะนำ' },
  matchFoot: 'บอกว่าตรงกับที่ขอแค่ไหน ไม่ใช่เรตติ้งของหนังสือ',
  up: 'ตรง',
  down: 'ไม่ตรง',
  ask: 'คำตอบนี้ตรงไหม',
  thanks: 'จำไว้แล้ว คำถามและคำตอบนี้จะถูกส่งไปด้วย',
  why: 'ไม่ตรงยังไง (ไม่ตอบก็ได้)',
  reasons: { already_read: 'เคยอ่านแล้ว', wrong_genre: 'คนละแนว', not_the_one: 'ไม่ใช่เล่มที่หา', wrong_info: 'ข้อมูลผิด' },
  note: 'เล่าเพิ่ม (ไม่ใส่ก็ได้)',
  included: 'คำถามและคำตอบนี้จะถูกส่งไปด้วย เพื่อปรับปรุง Booky',
  again: 'หาใหม่ให้',
  done: 'เสร็จแล้ว',
  notThis: 'ไม่ใช่เล่มนี้',
  isOut: 'ตัดเล่มนี้ออกแล้ว',
  change: 'บอกเหตุผล',
  undo: 'เลิกทำ',
}

const EN: ChatWords = {
  lang: 'en',
  match: (n) => `Fits ${n}%`,
  matchParts: { request: 'Fits your request', taste: 'Fits your taste', catalog: 'Catalog details', fresh: 'Not suggested before' },
  matchFoot: 'How well it fits what you asked, not a rating of the book.',
  up: 'Fits',
  down: "Doesn't fit",
  ask: 'Does this answer fit?',
  thanks: 'Noted. Your question and this answer are sent with it.',
  why: "What's off? (optional)",
  reasons: { already_read: 'Already read it', wrong_genre: 'Wrong genre', not_the_one: 'Not the one I want', wrong_info: 'Wrong information' },
  note: 'Tell us more (optional)',
  included: 'Your question and this answer are sent with it, to improve Booky.',
  again: 'Find others',
  done: 'Done',
  notThis: 'Not this one',
  isOut: 'Left out from now on',
  change: 'Say why',
  undo: 'Undo',
}

export const wordsFor = (thai: boolean) => (thai ? TH : EN)

/** The message "Find others" sends: a plain sentence the visitor could have typed, with their own words after it. */
export function followUp(thai: boolean, reason: ChatRejectReason | undefined, note: string | undefined): string {
  const th: Record<ChatRejectReason, string> = {
    already_read: 'เคยอ่านแล้ว ขอเรื่องอื่น',
    wrong_genre: 'ไม่ใช่ คนละแนวกับที่ขอ หาเรื่องอื่นให้หน่อย',
    not_the_one: 'ไม่ใช่เล่มที่หา ลองหาเล่มอื่นให้หน่อย',
    wrong_info: 'ข้อมูลในคำตอบไม่ถูก ช่วยเช็กใหม่หน่อย',
    other: 'ไม่ใช่ ขอเรื่องอื่น',
  }
  const en: Record<ChatRejectReason, string> = {
    already_read: "I've already read that. Something else, please.",
    wrong_genre: "Not that, it's the wrong genre. Please find something else.",
    not_the_one: 'Not the one I want. Please look for another.',
    wrong_info: 'Something in that answer is wrong. Please check again.',
    other: 'Not that. Something else, please.',
  }
  const base = (thai ? th : en)[reason ?? 'other']
  const own = note?.replace(/\s+/g, ' ').trim()
  return own ? `${base} ${own}` : base
}
