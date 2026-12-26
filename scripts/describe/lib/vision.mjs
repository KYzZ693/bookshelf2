// Cover descriptions: fetch a cover at a small size, and ask a local vision model (Ollama) to describe
// it in a fixed shape. One image at a time, short context.
import sharp from 'sharp'
import { isEchoedPrompt } from './common.mjs'

/** The longest side a cover is shrunk to before the model sees it. */
export const DEFAULT_SIZE = 448

// Worded by trial on qwen2.5vl:3b: an example description gets copied into the answers, and offering
// "none" for the people makes it answer "none" for most covers, so neither is here.
export const VISION_PROMPT = `Describe this book cover for a search index. Write exactly these five lines, in English, and nothing else:

People: the number of people, then each person: girl, boy, woman or man; hair (for example "long blonde hair"); eye colour; clothing; what they are doing and what they sit or lie on; expression.
Setting: the objects and the place (for example sofa, classroom, sea, sword, flowers).
Colors: the two or three dominant colours.
Style: illustration or photo.
Text: the large text in English letters, if there is any.

Describe only what is visible. Short phrases. Do not guess the title of the book. Do not name any character.`

/**
 * A smaller copy of the same picture where the host is known to serve one (the same rules as
 * src/lib/images.ts); the stored URL otherwise. The first entry is tried first.
 */
export function coverSources(url) {
  const out = []
  let m
  if ((m = /^(https:\/\/(\w+)\.lnwfile\.com\/_\/\2\/)_raw\/(.+\.(?:jpe?g|png|webp))$/i.exec(url))) out.push(`${m[1]}_max/600/800/${m[3]}`)
  else if ((m = /^(https:\/\/\w+\.lnwfile\.com\/)([^/?#]+\.(?:jpe?g|png|webp))$/i.exec(url))) out.push(`${m[1]}_max/600/800/${m[2]}`)
  else if ((m = /^(https:\/\/www\.luckpim\.com\/stocks\/product\/)d\d+x\d+(\/.+)$/.exec(url))) out.push(`${m[1]}d426x600${m[2]}`)
  else if ((m = /^(https:\/\/www\.bongkoch\.com\/.+)-850x850(\.\w+)$/.exec(url))) out.push(`${m[1]}-400x400${m[2]}`)
  out.push(url)
  return out
}

/**
 * Downloads a cover and returns it as a JPEG of `size` pixels on its longest side. Small pictures are
 * enlarged: the model reads a 200 px cover far better at 448 (it missed the people on small ones).
 */
export async function fetchCover(url, { size = DEFAULT_SIZE, doFetch = fetch, timeoutMs = 20_000 } = {}) {
  let lastError = null
  for (const source of coverSources(url)) {
    try {
      const r = await doFetch(source, { signal: AbortSignal.timeout(timeoutMs), headers: { accept: 'image/*' }, redirect: 'follow' })
      if (!r.ok) {
        lastError = new Error(`HTTP ${r.status}`)
        continue
      }
      const input = Buffer.from(await r.arrayBuffer())
      if (input.length < 200) {
        lastError = new Error('empty image')
        continue
      }
      const { data, info } = await sharp(input, { failOn: 'none' })
        .rotate()
        .resize(size, size, { fit: 'inside' })
        .flatten({ background: '#ffffff' })
        .jpeg({ quality: 85 })
        .toBuffer({ resolveWithObject: true })
      return { jpeg: data, width: info.width, height: info.height }
    } catch (e) {
      lastError = e
    }
  }
  throw lastError ?? new Error('no source')
}

const LINES = ['People', 'Setting', 'Colors', 'Style', 'Text']

/** Keeps the five lines in order and drops anything else the model added. null when the shape is missing. */
export function tidyDescription(text) {
  const found = {}
  // Some answers put all five on one line: break before each label.
  const lines = String(text ?? '').replace(/\*\*/g, '').replace(/([.;,])\s+(Setting|Colors|Colours|Style|Text)\s*:/g, '$1\n$2:')
  for (const raw of lines.split(/\r?\n/)) {
    const m = /^\s*[-*]?\s*(People|Setting|Colors|Colours|Style|Text)\s*:\s*(.*)$/i.exec(raw)
    if (!m) continue
    const key = LINES.find((l) => l.toLowerCase() === m[1].toLowerCase().replace('colours', 'colors'))
    let value = m[2].replace(/\s+/g, ' ').replace(/[<>]/g, '').trim().slice(0, key === 'People' ? 420 : 200)
    // A small model sometimes echoes the instruction.
    if (key === 'Text') value = value.replace(/\s*in English letters\.?$/i, '').replace(/^["“](.*)["”]\.?$/, '$1')
    if (key === 'Text' && /large text|if there is any|not specified|^no(ne)?\b/i.test(value)) value = 'none'
    if (key && value && !(key in found)) found[key] = value
  }
  if (!found.People && !found.Setting) return null
  if (isEchoedPrompt(found.People) || isEchoedPrompt(found.Setting)) return null
  return LINES.filter((l) => found[l]).map((l) => `${l}: ${found[l]}`).join('\n')
}

/** Asks the vision model for one description. Returns { description, ms, tokens }. */
export async function describeCover(jpeg, { model, ollamaUrl, doFetch = fetch, keepAlive = '5m', timeoutMs = 120_000, prompt = VISION_PROMPT }) {
  const t0 = Date.now()
  const r = await doFetch(`${ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: keepAlive,
      options: { num_ctx: 2048, temperature: 0, num_predict: 260 },
      messages: [{ role: 'user', content: prompt, images: [jpeg.toString('base64')] }],
    }),
  })
  if (!r.ok) throw new Error(`Ollama answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`)
  const body = await r.json()
  const description = tidyDescription(body.message?.content)
  if (!description) throw new Error('the model did not write the five lines')
  return { description, ms: Date.now() - t0, tokens: body.eval_count ?? null, promptTokens: body.prompt_eval_count ?? null }
}

/**
 * A stand-in for the vision model, for building and testing without it: real dominant colours from the
 * pixels, nothing about people or objects. Its rows are marked model "stub" and are replaced by the
 * real model on the next run (see `covers` in ../index.mjs).
 */
export async function stubDescribe(jpeg) {
  const { dominant } = await sharp(jpeg).stats()
  const { r, g, b } = dominant
  const max = Math.max(r, g, b)
  const min = Math.min(r, g, b)
  let name = 'grey'
  if (max < 60) name = 'black'
  else if (min > 200) name = 'white'
  else if (max - min > 40) name = r === max ? (g > 150 ? 'yellow' : b > 150 ? 'pink' : 'red') : g === max ? 'green' : r > 150 ? 'purple' : 'blue'
  return { description: `People: unknown\nSetting: unknown\nColors: ${name}\nStyle: unknown\nText: none`, ms: 0, tokens: null }
}
