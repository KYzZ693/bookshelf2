// Measurement, not a test: runs `recommend` for four asks against the hosted catalog (signed out, reads
// only, through the publishable key in .env) and prints the picks with their relevance, quality and reason
// as markdown. Used for prompts/chatbot.recommend-before-after.md.
//
//   node supabase/tests/chat-recommend-compare.mjs [--before=<json>] [--out=<markdown file>] [--save=<json>]
//
// --before: picks saved by an earlier run (--save) of the code before a change; they are scored with the
// current functions so both lists can be read side by side.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createClient } from '@supabase/supabase-js'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { runTool } = await core('tools.ts')
const { supabaseDb } = await core('supabaseDb.ts')
const { quality, isActive } = await core('recommendScore.ts')
const { bangkokToday } = await core('util.ts')

const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null
const env = Object.fromEntries(
  fs
    .readFileSync(path.join(ROOT, '.env'), 'utf8')
    .split(/\r?\n/)
    .filter((l) => /^[A-Z_]+=/.test(l))
    .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
)
const client = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
const today = bangkokToday(new Date())

const rec = (over = {}) => ({ like: [], genres: [], item_type: null, completed_only: false, max_volumes: null, publisher: null, ...over })
// The visitor's words, and the tool call a model makes from them.
const ASKS = [
  ['แนะนำนิยายรักโรแมนติกหน่อย', rec({ genres: ['Romance'], item_type: 'novel' })],
  ['แนะนำมังงะแฟนตาซี', rec({ genres: ['Fantasy'], item_type: 'manga' })],
  ['แนะนำอะไรก็ได้', rec()],
  ['อยากอ่านแนวคล้าย Frieren', rec({ like: ['Frieren'] })],
]

const before = arg('before') ? JSON.parse(fs.readFileSync(arg('before'), 'utf8')) : null
const cell = (v) => String(v ?? '').replace(/\|/g, '/').replace(/\s+/g, ' ').trim()
const lines = []
const saved = []

for (const [ask, input] of ASKS) {
  const db = supabaseDb(client, null)
  const started = Date.now()
  const r = await runTool('recommend', input, { db, userId: null, today, lang: 'th' })
  const ms = Date.now() - started
  saved.push({ ask, input, ms, result: r.result })
  const wanted = new Set(r.result.based_on?.genres ?? [])

  lines.push(`## "${ask}"`, '', `Tool call: \`recommend(${JSON.stringify(Object.fromEntries(Object.entries(input).filter(([, v]) => v !== null && v !== false && !(Array.isArray(v) && !v.length))))})\`${wanted.size ? `, genres used: ${[...wanted].join(', ')}` : ''}`, '')

  const old = before?.find((b) => b.ask === ask)
  if (old) {
    // The old picks, scored with today's functions: relevance = asked genres the series carries.
    const signals = new Map((await db.seriesSignals((old.result.items ?? []).map((x) => x.id))).map((s) => [s.id, s]))
    lines.push(`**Before** (${old.ms} ms)`, '', '| # | Series | Publisher | Vol. | Relevance | Quality | Reason given |', '| --- | --- | --- | --- | --- | --- | --- |')
    ;(old.result.items ?? []).forEach((x, i) => {
      const s = signals.get(x.id)
      const q = s ? quality({ specials: s.special_volume_count, merch: s.merchandise_count, volumes: s.regular_volume_count, active: isActive(s.latest_publication_date, today), readers: null }) : null
      const relevance = s ? s.genre_names.filter((g) => wanted.has(g)).length : null
      lines.push(`| ${i + 1} | ${cell(x.title)} | ${cell(x.publisher)} | ${x.regular_volumes} | ${relevance ?? '?'} | ${q === null ? '?' : q.toFixed(2)} | ${cell(x.why) || '(none)'} |`)
    })
    lines.push('')
  }

  const signals = new Map((await db.seriesSignals(r.result.items.map((x) => x.id))).map((s) => [s.id, s]))
  lines.push(`**After** (${ms} ms)`, '', '| # | Series | Publisher | Vol. | Relevance | Quality | Reason on the card | Signals |', '| --- | --- | --- | --- | --- | --- | --- | --- |')
  r.result.items.forEach((x, i) => {
    const score = r.scores.find((s) => s.id === x.id)
    const s = signals.get(x.id)
    const raw = s ? `${s.special_volume_count} special, ${s.merchandise_count} merch, latest ${s.latest_publication_date ?? 'undated'}` : ''
    lines.push(`| ${i + 1} | ${cell(x.title)} | ${cell(x.publisher)} | ${x.regular_volumes} | ${score.relevance} | ${score.quality.toFixed(2)} | ${cell(r.cards[i]?.subtitle) || '(none)'} | ${raw} |`)
  })
  if (r.result.note) lines.push('', `Note to the model: ${r.result.note}`)
  lines.push('')
  console.log(`${ask}: ${ms} ms, ${r.result.items.length} picks`)
}

const out = lines.join('\n')
if (arg('save')) fs.writeFileSync(arg('save'), JSON.stringify(saved, null, 1))
if (arg('out')) fs.writeFileSync(arg('out'), out + '\n')
else console.log('\n' + out)
