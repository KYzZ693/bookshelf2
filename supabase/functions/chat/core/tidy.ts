// Takes the gendered polite particles (ครับ, ค่ะ, นะคะ…) out of a reply while it streams. The prompt
// already forbids them; a small local model adds them anyway. Used only for providers that ask for it.

const PARTICLE = /ครับ|ค่ะ|นะคะ|ไหมคะ/
export const hasParticle = (text: string) => PARTICLE.test(text)

// "นะคะ" keeps its "นะ" and "ไหมคะ" its "ไหม". A space in front of a dropped particle goes with it.
const REPLACE: [RegExp, string][] = [
  [/นะ(?:ครับผม|ครับ|ค่ะ|คะ)(?![ก-๎])/g, 'นะ'],
  [/ไหม(?:ครับ|ค่ะ|คะ)(?![ก-๎])/g, 'ไหม'],
  [/ ?(?:ครับผม|ครับ|ค่ะ)/g, ''],
]
/** The longest text that could still grow into a particle when the next piece arrives. */
const HOLD = 8

/** `final` false = more text may follow: a particle is left alone until two characters after it have arrived ("ครับ" may become "ครับผม"). */
export function tidyThai(text: string, final = true): string {
  let out = text
  for (const [re, to] of REPLACE) {
    out = out.replace(re, (m: string, offset: number, whole: string) => (final || offset + m.length <= whole.length - 2 ? to : m))
  }
  return out
}

export class ThaiTidy {
  private pending = ''
  private active = true

  /** Stop changing the text (a title in this reply contains a particle). What is held back is released by the next push or by end(). */
  off(): void {
    this.active = false
  }

  /** Takes a piece of the reply and returns what can be shown now. */
  push(delta: string): string {
    this.pending += delta
    if (!this.active) return this.take(this.pending.length)
    // Only text in front of the held-back tail is cleaned: a particle is never judged before its last character and the one after it have arrived.
    if (!/[฀-๿]/.test(this.pending)) return this.take(this.pending.length)
    const safe = this.pending.length - HOLD
    if (safe <= 0) return ''
    const cleaned = tidyThai(this.pending, false)
    // Cleaning only removes characters: keep the same tail length of the cleaned text.
    const keep = Math.min(HOLD, cleaned.length)
    this.pending = cleaned.slice(cleaned.length - keep)
    return cleaned.slice(0, cleaned.length - keep)
  }

  /** The turn failed and will be issued again: what was held back was never shown, so it is dropped. */
  reset(): void {
    this.pending = ''
  }

  /** The turn ended: everything left. */
  end(): string {
    const rest = this.active ? tidyThai(this.pending) : this.pending
    this.pending = ''
    return rest
  }

  private take(n: number): string {
    const out = this.pending.slice(0, n)
    this.pending = this.pending.slice(n)
    return out
  }
}
