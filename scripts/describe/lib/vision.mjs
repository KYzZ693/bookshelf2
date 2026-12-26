// Cover descriptions: fetch a cover at a small size, and ask a local vision model (Ollama) to describe
// it in a fixed shape. One image at a time, short context.
import sharp from 'sharp'
import { isEchoedPrompt } from './common.mjs'

/** The longest side a cover is shrunk to before the model sees it. */
export const DEFAULT_SIZE = 672
export const DEFAULT_TRIM = true

/**
 * The way of reading that made a row of covers.jsonl (`v`). Rows of the first way have no `v`: they stay
 * usable and are read again at the end of a full run. Raise it when the default variant changes.
 */
export const COVER_VERSION = 2

// The first way of asking (version 1), kept for comparison. Its "Text" line cannot be trusted: a Thai title
// came back as words that are not there (an Oshi no Ko cover as "Berserk"), so printed text is no longer
// asked for; the catalog knows the title.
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
 * Cuts an even border off a picture (many shops pad a cover to a white square), so that the cover itself
 * fills the pixels the model gets. Returns the input when there is nothing to cut, or when the cut would
 * leave less than a quarter of the picture: then it was not a border.
 */
export async function trimBorder(input) {
  try {
    const { width = 0, height = 0 } = await sharp(input, { failOn: 'none' }).metadata()
    const { data, info } = await sharp(input, { failOn: 'none' }).rotate().flatten({ background: '#ffffff' }).trim({ threshold: 12 }).jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true })
    return info.width * info.height < width * height * 0.25 ? input : data
  } catch {
    return input
  }
}

/**
 * Downloads a cover and returns it as a JPEG of `size` pixels on its longest side. Small pictures are
 * enlarged: the model reads a 200 px cover far better at 448 (it missed the people on small ones).
 */
export async function fetchCover(url, { size = DEFAULT_SIZE, trim = DEFAULT_TRIM, doFetch = fetch, timeoutMs = 20_000 } = {}) {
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
      const { data, info } = await sharp(trim ? await trimBorder(input) : input, { failOn: 'none' })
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

// ---------------------------------------------------------------------------
// JSON answers: the schema is enforced while the model writes (Ollama's `format`), so a colour is always
// one of ours, a list cannot run away, and there is no shape to repair.
// ---------------------------------------------------------------------------
const HAIR = ['black', 'brown', 'blonde', 'red', 'orange', 'pink', 'purple', 'blue', 'green', 'silver', 'white']
const EYES = ['black', 'brown', 'blue', 'green', 'red', 'purple', 'pink', 'yellow', 'orange', 'grey', 'closed']
const COLOURS = ['black', 'white', 'red', 'pink', 'orange', 'yellow', 'green', 'blue', 'purple', 'brown', 'grey', 'gold']
const list = (max, items = { type: 'string', maxLength: 40 }) => ({ type: 'array', maxItems: max, items })
const obj = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false })
// No "unclear" among the values: offered a way out, this model takes it for every person.
const PERSON = {
  sex: { type: 'string', enum: ['girl', 'boy'] },
  hair_colour: { type: 'string', enum: HAIR },
  hair_length: { type: 'string', enum: ['short', 'long', 'ponytail', 'twintails', 'braid'] },
  eye_colour: { type: 'string', enum: EYES },
  clothing: list(4),
  pose: { type: 'string', maxLength: 60 },
}
const REST = { objects: list(8), place: { type: 'string', maxLength: 60 }, colours: list(3, { type: 'string', enum: COLOURS }) }
const JSON_SCHEMA = obj({ people: list(4, obj(PERSON)), ...REST })
// Looking first, sorting into fields second: one free sentence before the fields.
const SCENE_SCHEMA = obj({ scene: { type: 'string', maxLength: 260 }, people: list(4, obj(PERSON)), ...REST })

// What the cover shows, decided before anyone is described: without this first step the model invents a
// person for covers that have none.
const SHOWS = ['people', 'animal', 'object', 'landscape']
const SHOWS_SCHEMA = obj({ shows: { type: 'string', enum: SHOWS }, people: list(4, obj(PERSON)), ...REST })

const FIELDS = `people: each person on the cover, the main one first: hair, eyes, what they wear with its colour, and what they are doing.
objects: the things and animals in the picture, such as what someone holds and what is around them.
place: where the scene is, or the background.
colours: the main colours of the picture.

Do not write down printed words.`
const JSON_PROMPT = `Describe the picture on this book cover, as JSON.

${FIELDS}`
const SCENE_PROMPT = `Describe the picture on this book cover, as JSON.

scene: one or two sentences saying who and what the picture shows.
${FIELDS}`
const SHOWS_PROMPT = `Describe the picture on this book cover, as JSON.

shows: what the picture is mainly of. Some covers show only an object or a landscape, with no person.
${FIELDS}
When there is no person in the picture, people is an empty list.`

const said = (v) => v && !/^(unclear|unknown|none|n\/a|nothing)$/i.test(String(v).trim())
const flat = (v) => String(v ?? '').replace(/[\s:;,]+/g, ' ').replace(/[<>]/g, '').trim()
const ONLY_COLOUR = new RegExp(`^(?:${[...COLOURS, ...HAIR].join('|')})$`, 'i')
/** The print on the cover, not the picture. */
const PRINTED = /\b(?:text|title|logo|speech bubble|barcode|banner|thai|japanese)\b/i

/** Objects worth keeping: no print, no repeats, and no runaway list ("black cat, black dog, black wolf..."). */
function objectsOf(list) {
  const seen = new Set()
  const sameStart = new Map()
  const out = []
  const all = (list ?? []).filter(said).map(flat).filter((o) => o && !PRINTED.test(o))
  for (const o of all) sameStart.set(o.split(' ')[0].toLowerCase(), (sameStart.get(o.split(' ')[0].toLowerCase()) ?? 0) + 1)
  for (const o of all) {
    const key = o.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    const start = key.split(' ')[0]
    if (key !== start && !/^an?$/.test(start) && sameStart.get(start) >= 5) continue
    out.push(o)
  }
  return out
}

/**
 * A JSON answer as the lines the first index used, so old and new rows are read, searched and embedded
 * alike. One clause per person: a colour must not wander to the next person's hair.
 * Eye colours are left out unless asked for: against the gold covers only about two in three were right
 * (the model says "brown" when it cannot see). The whole answer is kept in the row (`data`).
 */
export function linesFromJson(answer, { eyes = false } = {}) {
  const a = typeof answer === 'string' ? JSON.parse(answer) : answer
  if (!a || !Array.isArray(a.people)) return null
  const people = a.people.map((p) => {
    const hair = [said(p.hair_length) && p.hair_length, said(p.hair_colour) && p.hair_colour].filter(Boolean)
    return [
      said(p.sex) ? p.sex : 'person',
      hair.length && `${hair.join(' ')} hair`,
      eyes && said(p.eye_colour) && `${p.eye_colour} eyes`,
      ...[...new Set((p.clothing ?? []).filter(said).map(flat))].filter((c) => c && !ONLY_COLOUR.test(c)),
      said(p.pose) && flat(p.pose),
    ].filter(Boolean).join(', ')
  })
  const things = objectsOf(a.objects)
  if (said(a.place)) things.push(flat(a.place))
  if (said(a.scene)) things.push(flat(a.scene))
  return [
    `People: ${people.length ? `${people.length}: ${people.join('; ')}` : 'none'}`,
    `Setting: ${things.join(', ') || 'none'}`,
    `Colors: ${[...new Set(a.colours ?? [])].join(', ') || 'unknown'}`,
  ].join('\n')
}

/** Ways of reading a cover, compared by ../eval-covers.mjs. */
export const VARIANTS = {
  'lines-448': { size: 448, prompt: VISION_PROMPT },
  'lines-448t': { size: 448, trim: true, prompt: VISION_PROMPT },
  'lines-672t': { size: 672, trim: true, prompt: VISION_PROMPT },
  'json2-448t': { size: 448, trim: true, prompt: JSON_PROMPT, schema: JSON_SCHEMA },
  'json2-672t': { size: 672, trim: true, prompt: JSON_PROMPT, schema: JSON_SCHEMA },
  'shows-672t': { size: 672, trim: true, prompt: SHOWS_PROMPT, schema: SHOWS_SCHEMA },
  'shows-896t': { size: 896, trim: true, prompt: SHOWS_PROMPT, schema: SHOWS_SCHEMA },
  'scene2-672t': { size: 672, trim: true, prompt: SCENE_PROMPT, schema: SCENE_SCHEMA },
}

/** One question to the vision model in the way `variant` says. Returns { description, raw, ms, tokens, promptTokens }. */
export async function askVision(jpeg, { variant, model, ollamaUrl, doFetch = fetch, keepAlive = '5m', timeoutMs = 120_000, temperature = 0 }) {
  const t0 = Date.now()
  const r = await doFetch(`${ollamaUrl}/api/chat`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    signal: AbortSignal.timeout(timeoutMs),
    body: JSON.stringify({
      model,
      stream: false,
      keep_alive: keepAlive,
      options: { num_ctx: 2048, temperature, num_predict: variant.schema ? 420 : 260 },
      ...(variant.schema ? { format: variant.schema } : {}),
      messages: [{ role: 'user', content: variant.prompt, images: [jpeg.toString('base64')] }],
    }),
  })
  if (!r.ok) throw new Error(`Ollama answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`)
  const body = await r.json()
  const raw = String(body.message?.content ?? '')
  let description = null
  try {
    description = variant.schema ? linesFromJson(raw) : tidyDescription(raw)
  } catch {
    // JSON cut off at num_predict
  }
  if (!description) throw new Error(variant.schema ? 'the answer is not complete JSON' : 'the model did not write the five lines')
  return { description, raw, ms: Date.now() - t0, tokens: body.eval_count ?? null, promptTokens: body.prompt_eval_count ?? null }
}

/**
 * The variant the index is built with. Precision / recall over the 42 gold covers (run
 * `node scripts/describe/eval-covers.mjs score`), hair colour, then clothing + objects + place:
 *   lines-448 (the first way)  93/87  70/42  2.4 s      json2-672t  88/93  73/68  3.5 s
 *   shows-672t                 93/93  78/64  3.7 s      shows-896t  91/90  74/66  4.9 s
 * A third more time per cover for 896 px buys nothing that 42 covers can tell apart from chance.
 */
export const DEFAULT_VARIANT = 'shows-672t'

/** Describes one cover for the index. Returns { description, data, ms, tokens }. */
export async function describeCover(jpeg, options) {
  const variant = VARIANTS[DEFAULT_VARIANT]
  let out
  try {
    out = await askVision(jpeg, { ...options, variant })
  } catch (e) {
    if (!/not complete JSON/.test(String(e?.message))) throw e
    // A runaway answer: the same question at temperature 0 would run away again.
    out = await askVision(jpeg, { ...options, variant, temperature: 0.4 })
  }
  return { description: out.description, data: JSON.parse(out.raw), ms: out.ms, tokens: out.tokens }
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
