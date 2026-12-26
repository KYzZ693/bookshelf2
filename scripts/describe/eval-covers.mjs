#!/usr/bin/env node
// Compares ways of reading a cover (prompt, picture size, output format) with the vision model against
// gold/covers.json: covers a person-like reader looked at one by one, with what is really on them.
//
//   node scripts/describe/eval-covers.mjs run --variants=lines-448,json-448 [--only=0,5]   reads the gold covers (GPU)
//   node scripts/describe/eval-covers.mjs score [--split=dev|test] [--misses]              precision and recall per field
//   node scripts/describe/eval-covers.mjs unlisted                                         words nobody has judged yet
//
// Everything is scored on the tokens the search uses (coverTokens), so a variant only gains by words
// that can be found. Words outside the gold lists are judged once per cover, by looking at the cover:
// "also" = really there, "wrong" = not there. Unjudged words are reported, never silently counted.
// Answers are kept in .describe/eval/, pictures in .describe/eval/img/ (both git-ignored).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { coverTokens } from '../../supabase/functions/chat/core/describe.ts'
import { DATA_DIR, VISION_MODEL, appendJsonl, loadEnv, parseArgs, readJsonl } from './lib/common.mjs'
import { VARIANTS, askVision, fetchCover, linesFromJson } from './lib/vision.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const GOLD = path.join(HERE, 'gold', 'covers.json')
const OUT = path.join(DATA_DIR, 'eval')
const { flags, rest } = parseArgs(process.argv.slice(2))
const gold = JSON.parse(fs.readFileSync(GOLD, 'utf8'))
const answersFile = (name) => path.join(OUT, `${name}.jsonl`)

async function picture(url, n, size, trim) {
  const file = path.join(OUT, 'img', `${n}.${size}${trim ? 't' : ''}.jpg`)
  if (fs.existsSync(file)) return fs.readFileSync(file)
  const { jpeg } = await fetchCover(url, { size, trim })
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, jpeg)
  return jpeg
}

async function run() {
  const ollamaUrl = (loadEnv()('OLLAMA_URL') || 'http://127.0.0.1:11434').replace(/\/+$/, '')
  const only = flags.only ? new Set(String(flags.only).split(',').map(Number)) : null
  for (const name of String(flags.variants ?? '').split(',').filter(Boolean)) {
    const variant = VARIANTS[name]
    if (!variant) throw new Error(`No variant "${name}". One of: ${Object.keys(VARIANTS).join(', ')}`)
    const have = new Set(readJsonl(answersFile(name)).map((r) => r.n))
    let ms = 0
    let done = 0
    let failed = 0
    for (const g of gold) {
      if (have.has(g.n) || (only && !only.has(g.n))) continue
      const jpeg = await picture(g.url, g.n, variant.size, variant.trim)
      const t0 = Date.now()
      try {
        const out = await askVision(jpeg, { variant, model: String(flags.model || VISION_MODEL), ollamaUrl })
        // The first answer includes loading the model: its time is not kept.
        appendJsonl(answersFile(name), { n: g.n, description: out.description, raw: out.raw, ms: done || have.size ? out.ms : null, tokens: out.tokens, promptTokens: out.promptTokens })
        if (done) ms += out.ms
        done++
      } catch (e) {
        failed++
        appendJsonl(answersFile(name), { n: g.n, description: null, error: String(e?.message ?? e).slice(0, 200), ms: Date.now() - t0 })
      }
    }
    console.log(`${name}: ${done} read, ${failed} failed${done > 1 ? `, ${(ms / (done - 1) / 1000).toFixed(2)} s per cover` : ''}`)
  }
}

/** The lines to score. JSON answers are written out again, with the eye colours the index leaves out. */
const linesFor = (a) => (a.description && a.raw?.trim().startsWith('{') ? linesFromJson(a.raw, { eyes: true }) : a.description)

// ---------------------------------------------------------------------------
// Scoring
// ---------------------------------------------------------------------------
/** Tokens that say nothing about what is on the cover: never counted, for or against. */
const NEUTRAL = new Set(
  '1 2 3 4 5 girl boy person hair eye long short hand camera viewer neutral expression face arm body head front center left right top bottom side view close dark light bright white black red pink orange yellow green blue purple brown grey silver blonde gold colorful colour abstract simple plain solid pattern design unclear unknown illustration photo style stand sit lie smile hold wall floor something object one another pose posing facing toward outfit clothe cloth reading hug touching touch leaning lean serious surprised happy calm confident title logo letter word thai japanese english cute beautiful scene detail element spine gradient indoor outdoor visible slightly open closed mouth resting raised wide surface specific specified unspecified titled published comic hip thigh chest neck shoulder elbow knee leg cheek seriou seductive thoughtful thinking focused focuse determined fierce playful confused dynamic romantic intimate private magical mystical ethereal traditional fantasy animated whimsical vibrant pastel soft neon tall wooden variou similar possibly including indicating include suggesting likely prominently featured mentioned item accessory accessorie accent effect sparkling decoration geometric shape held worn holding material place furniture room atmosphere cozy moody weather serene lush clear casual varied clearly specific serie author kneeling bent pointing gesture away behind surrounded filled adorned revealing sleeved high striped texture textured'.split(' '),
)
const tokensOf = (text) => new Set(coverTokens(text))
/** The tokens an "a|b" alternative of the gold list matches. */
const altTokens = (alt) => alt.split('|').flatMap((a) => [...tokensOf(a), a.toLowerCase()])

const linesOf = (d) => Object.fromEntries(d.split('\n').map((l) => [l.slice(0, l.indexOf(':')).toLowerCase(), l.slice(l.indexOf(':') + 1).trim()]))
const latin = (s) => (s ?? '').toLowerCase().match(/[a-z]{3,}/g) ?? []

function scoreOne(g, description) {
  const lines = linesOf(description)
  const picture = [...tokensOf(['people', 'setting'].map((k) => lines[k] ?? '').join('\n'))]
  const has = new Set(picture)
  const r = {}
  // People: which sexes, and how many people.
  const sexes = new Set(g.people.map((p) => p.sex).filter((s) => s !== 'person'))
  const saidSexes = ['girl', 'boy'].filter((s) => has.has(s))
  const anySex = g.people.some((p) => p.sex === 'person')
  r.sex = { hit: [...sexes].filter((s) => has.has(s)).length, gold: sexes.size, right: saidSexes.filter((s) => sexes.has(s) || anySex).length, said: saidSexes.length }
  const lead = /^\s*(\d+)/.exec(lines.people ?? '')?.[1]
  const count = /^(none|no people|0)\b/i.test(lines.people ?? '') || !lines.people ? 0 : lead ? Number(lead) : Math.max(1, (lines.people.match(/\b(girl|boy|woman|man)\b/gi) ?? []).length)
  r.count = { hit: count === g.people.length ? 1 : 0, gold: 1, right: count === g.people.length ? 1 : 0, said: 1 }
  const field = (name, key) => {
    const said = picture.filter((t) => t.startsWith(`${name}:`)).map((t) => t.slice(name.length + 1)).filter((v) => !['long', 'short', 'twintails', 'ponytail', 'braid'].includes(v))
    const wanted = g.people.map((p) => p[key]).filter(Boolean)
    return { hit: wanted.filter((alts) => alts.some((a) => said.includes(a))).length, gold: wanted.length, right: said.filter((v) => wanted.some((alts) => alts.includes(v))).length, said: said.length }
  }
  r.hair = field('hair', 'hair')
  r.eyes = field('eye', 'eyes')
  // A length is only judged when it is claimed.
  const lengths = g.people.flatMap((p) => p.length.split('|'))
  const saidLengths = picture.filter((t) => /^hair:(long|short|twintails|ponytail|braid)$/.test(t)).map((t) => t.slice(5))
  r.length = { hit: g.people.filter((p) => p.length.split('|').some((l) => saidLengths.includes(l))).length, gold: g.people.length, right: saidLengths.filter((l) => lengths.includes(l) || (l === 'long' && lengths.some((x) => ['twintails', 'ponytail', 'braid'].includes(x)))).length, said: saidLengths.length }
  // Things: clothing, objects and place, recall per kind, precision together.
  const known = new Set(g.also)
  for (const kind of ['clothing', 'objects', 'setting']) {
    const hit = g[kind].filter((alt) => altTokens(alt).some((t) => has.has(t)))
    r[kind] = { hit: hit.length, gold: g[kind].length }
    for (const alt of g[kind]) for (const t of altTokens(alt)) known.add(t)
  }
  const said = picture.filter((t) => !t.includes(':') && !NEUTRAL.has(t))
  const wrong = new Set(g.wrong)
  const right = said.filter((t) => known.has(t))
  const unlisted = said.filter((t) => !known.has(t) && !wrong.has(t))
  r.things = { hit: r.clothing.hit + r.objects.hit + r.setting.hit, gold: r.clothing.gold + r.objects.gold + r.setting.gold, right: right.length, said: said.length - unlisted.length }
  // Printed text: Latin words of three letters or more.
  const goldText = new Set(latin(g.text))
  const saidText = new Set(/^none$/i.test(lines.text ?? 'none') ? [] : latin(lines.text))
  r.text = { hit: [...goldText].filter((w) => saidText.has(w)).length, gold: goldText.size, right: [...saidText].filter((w) => goldText.has(w)).length, said: saidText.size }
  return { r, unlisted, wrongSaid: said.filter((t) => wrong.has(t)), missed: ['clothing', 'objects', 'setting'].flatMap((k) => g[k].filter((alt) => !altTokens(alt).some((t) => has.has(t)))) }
}

const FIELDS = ['count', 'sex', 'hair', 'length', 'eyes', 'things', 'clothing', 'objects', 'setting', 'text']
function score() {
  const names = flags.variants ? String(flags.variants).split(',') : fs.readdirSync(OUT).filter((f) => f.endsWith('.jsonl')).map((f) => f.slice(0, -6))
  const pct = (a, b) => (b ? `${Math.round((100 * a) / b)}` : '-').padStart(3)
  console.log(`precision/recall in %, ${flags.split ?? 'all'} covers\n${'variant'.padEnd(18)}${FIELDS.map((x) => x.padStart(9)).join('')}   s/cover failed unjudged`)
  for (const name of names) {
    const answers = new Map(readJsonl(answersFile(name)).map((a) => [a.n, a]))
    const sum = Object.fromEntries(FIELDS.map((x) => [x, { hit: 0, gold: 0, right: 0, said: 0 }]))
    let failed = 0
    let unjudged = 0
    const times = []
    for (const g of gold) {
      if (flags.split && g.split !== flags.split) continue
      const a = answers.get(g.n)
      if (!a) continue
      if (!a.description) failed++
      else if (a.ms) times.push(a.ms)
      // A cover that could not be read counts as nothing found.
      const { r, unlisted, wrongSaid, missed } = scoreOne(g, linesFor(a) ?? 'People: none')
      unjudged += unlisted.length
      for (const x of FIELDS) for (const k of Object.keys(r[x])) sum[x][k] += r[x][k]
      if (flags.misses) console.log(`  #${g.n} ${g.title.slice(0, 40)} | wrong: ${wrongSaid.join(' ')} | missed: ${missed.join(' ')}`)
    }
    const cell = (x) => (['clothing', 'objects', 'setting'].includes(x) ? `  -/${pct(sum[x].hit, sum[x].gold)}` : `${pct(sum[x].right, sum[x].said)}/${pct(sum[x].hit, sum[x].gold)}`).padStart(9)
    times.sort((a, b) => a - b)
    console.log(`${name.padEnd(18)}${FIELDS.map(cell).join('')}   ${(times.reduce((a, b) => a + b, 0) / Math.max(1, times.length) / 1000).toFixed(2).padStart(7)} ${String(failed).padStart(6)} ${String(unjudged).padStart(8)}`)
  }
}

function unlisted() {
  for (const g of gold) {
    const words = new Map()
    for (const file of fs.readdirSync(OUT).filter((f) => f.endsWith('.jsonl'))) {
      for (const a of readJsonl(path.join(OUT, file))) if (a.n === g.n && a.description) for (const w of scoreOne(g, linesFor(a)).unlisted) words.set(w, (words.get(w) ?? 0) + 1)
    }
    if (words.size) console.log(`${g.n}: ${[...words.keys()].join(' ')}`)
  }
}

const COMMANDS = { run, score, unlisted }
if (!COMMANDS[rest[0]]) {
  console.error(`One of: ${Object.keys(COMMANDS).join(', ')}.`)
  process.exit(1)
}
try {
  await COMMANDS[rest[0]]()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
