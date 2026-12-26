// Rate limit: who is counted, how much they get, and what they are told when the hour is used up.
import type { Lang } from './util.ts'

export const SIGNED_IN_PER_HOUR = 60
export const SIGNED_OUT_PER_HOUR = 15
/** Tool rounds per reply; after the last one the model answers with what it has. */
export const MAX_TOOL_ROUNDS = 6

export interface RateSubject {
  subject: string
  limit: number
}

/**
 * Signed in: "user:<uid>", 60 an hour. Signed out: "ip:<sha256(first x-forwarded-for hop + salt)>", 15 an hour.
 * The address itself is never stored: only its salted hash reaches the database.
 */
export async function rateSubject(
  userId: string | null,
  forwardedFor: string | null,
  salt: string,
  sha256Hex: (text: string) => Promise<string>,
): Promise<RateSubject> {
  if (userId) return { subject: `user:${userId}`, limit: SIGNED_IN_PER_HOUR }
  const ip = (forwardedFor ?? '').split(',')[0].trim().toLowerCase() || 'unknown'
  return { subject: `ip:${await sha256Hex(`${ip}|${salt}`)}`, limit: SIGNED_OUT_PER_HOUR }
}

/** Whole minutes until the hour window (date_trunc('hour', now()) in chat_take) rolls over; at least 1. */
export function minutesUntilNextWindow(now: Date): number {
  const ms = 3_600_000 - (now.getTime() % 3_600_000)
  return Math.max(1, Math.ceil(ms / 60_000))
}

export function rateLimitedMessage(lang: Lang, now: Date, signedIn: boolean): string {
  const m = minutesUntilNextWindow(now)
  if (lang === 'th') {
    return `ตอนนี้ถามมาครบโควตาของชั่วโมงนี้แล้ว ลองใหม่ได้ในอีกประมาณ ${m} นาที${signedIn ? '' : ' (เข้าสู่ระบบแล้วจะถามได้มากขึ้น)'}`
  }
  return `You have reached this hour's message limit. Please try again in about ${m} minute${m === 1 ? '' : 's'}${signedIn ? '' : ' (signing in raises the limit)'}.`
}
