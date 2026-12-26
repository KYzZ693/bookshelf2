// Cleans a small local model's reply while it streams: takes out the gendered polite particles (ครับ, ค่ะ, นะคะ…) and
// the Chinese words it drops into Thai ("กำลัง连载อยู่"). The prompt already forbids both; it writes them anyway. Used
// only for providers that ask for it.
import type { Lang } from './util.ts'

const PARTICLE = /ครับ|ค่ะ|นะคะ|ไหมคะ/
export const hasParticle = (text: string) => PARTICLE.test(text)

type Rule = [RegExp, string | ((match: string) => string)]
// "นะคะ" keeps its "นะ" and "ไหมคะ" its "ไหม". A space in front of a dropped particle goes with it.
const PARTICLES: Rule[] = [
  [/นะ(?:ครับผม|ครับ|ค่ะ|คะ)(?![ก-๎])/g, 'นะ'],
  [/ไหม(?:ครับ|ค่ะ|คะ)(?![ก-๎])/g, 'ไหม'],
  [/ ?(?:ครับผม|ครับ|ค่ะ)/g, ''],
]
const HAN = /[㐀-鿿豈-﫿]+/g
/** "Being serialised", the one Chinese word it uses again and again, in place of the status "ongoing". */
const SERIAL = /^[连連][载載]中?$/
/** The longest text that could still grow into a particle when the next piece arrives. */
const HOLD = 8

/** `final` false = more text may follow: a match is left alone until two characters after it have arrived ("ครับ" may become "ครับผม"). */
function clean(text: string, rules: Rule[], final: boolean): string {
  let out = text
  for (const [re, to] of rules) {
    out = out.replace(re, (m: string, ...rest: unknown[]) => {
      const whole = rest[rest.length - 1] as string
      const offset = rest[rest.length - 2] as number
      return final || offset + m.length <= whole.length - 2 ? (typeof to === 'string' ? to : to(m)) : m
    })
  }
  return out
}
export const tidyThai = (text: string, final = true): string => clean(text, PARTICLES, final)

export class ThaiTidy {
  private pending = ''
  private particles = true
  private han = new Set<string>()
  private hanRule: Rule

  constructor(lang: Lang = 'th') {
    // A run is judged whole: a title in a tool result keeps its characters, a word the model made up does not.
    this.hanRule = [HAN, (run) => ([...run].every((c) => this.han.has(c)) ? run : SERIAL.test(run) ? (lang === 'th' ? 'ตีพิมพ์' : 'running') : '')]
  }

  /** A title in this reply contains a particle: leave them in from here on. */
  keepParticles(): void {
    this.particles = false
  }

  /** Text the reply may quote: its Chinese characters are left alone. */
  allowHan(source: string): void {
    for (const run of source.match(HAN) ?? []) for (const c of run) this.han.add(c)
  }

  /** Takes a piece of the reply and returns what can be shown now. */
  push(delta: string): string {
    this.pending += delta
    if (!/[฀-๿㐀-鿿豈-﫿]/.test(this.pending)) return this.take(this.pending.length)
    // Only text in front of the held-back tail is shown: nothing is judged before its last character and the one after it have arrived.
    if (this.pending.length <= HOLD) return ''
    const cleaned = clean(this.pending, this.rules(), false)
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
    const rest = clean(this.pending, this.rules(), true)
    this.pending = ''
    return rest
  }

  private rules(): Rule[] {
    return this.particles ? [...PARTICLES, this.hanRule] : [this.hanRule]
  }

  private take(n: number): string {
    const out = this.pending.slice(0, n)
    this.pending = this.pending.slice(n)
    return out
  }
}
