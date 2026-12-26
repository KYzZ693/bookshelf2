// Optional live smoke for the Librarian: three real questions through the core with a real Anthropic
// client and the hosted catalog, read through the publishable key in .env (signed out, read-only).
// Runs only from chat.mjs when ANTHROPIC_API_KEY is set; costs a few cents. The event streams are
// printed and appended to prompts/chatbot.live-smoke.log (git-ignored by *.log) for the progress file.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const QUESTIONS = [
  'อยากได้มังงะแนวแฟนตาซี ไม่เกิน 10 เล่ม ช่วยแนะนำหน่อย',
  'Witch Watch เล่ม 16 ออกหรือยัง',
  'เพิ่มหนังสือเข้า wishlist ยังไง',
]

function readEnv() {
  const file = path.join(ROOT, '.env')
  if (!fs.existsSync(file)) return {}
  return Object.fromEntries(
    fs
      .readFileSync(file, 'utf8')
      .split(/\r?\n/)
      .filter((l) => /^[A-Z_]+=/.test(l))
      .map((l) => [l.slice(0, l.indexOf('=')), l.slice(l.indexOf('=') + 1).trim()]),
  )
}

export async function liveSmoke() {
  const env = readEnv()
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_PUBLISHABLE_KEY) {
    console.log('  .env has no VITE_SUPABASE_URL / VITE_SUPABASE_PUBLISHABLE_KEY: cannot read the hosted catalog')
    return false
  }
  const { default: Anthropic } = await import('@anthropic-ai/sdk')
  const { createClient } = await import('@supabase/supabase-js')
  const { runChat } = await import(new URL('../functions/chat/core/loop.ts', import.meta.url).href)
  const { supabaseDb } = await import(new URL('../functions/chat/core/supabaseDb.ts', import.meta.url).href)

  const anthropic = new Anthropic({ maxRetries: 1, timeout: 90_000 })
  const supabase = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  const out = []
  let ok = true

  for (const text of QUESTIONS) {
    const lines = [`Q: ${text}`]
    const events = []
    let reply = ''
    const started = Date.now()
    await runChat(
      { turns: [{ role: 'user', text }], page: { path: '/' }, locale: 'th-TH' },
      {
        anthropic,
        db: supabaseDb(supabase, null),
        userId: null,
        now: () => new Date(),
        model: process.env.CHAT_MODEL || 'claude-haiku-5-5',
        log: (e) => lines.push(`  log ${JSON.stringify(e)}`),
        isApiError: (e) => e instanceof Anthropic.APIError,
      },
      (e) => {
        events.push(e)
        if (e.type === 'delta') reply += e.text
        else if (e.type === 'cards') lines.push(`  cards ${e.cards.map((c) => `${c.kind}:${c.title}${c.volume != null ? ' #' + c.volume : ''}`).join(' | ')}`)
        else lines.push(`  ${e.type} ${JSON.stringify(e)}`)
      },
    )
    lines.push(`  reply (${Date.now() - started} ms): ${reply}`)
    const types = events.map((e) => e.type)
    if (types.at(-1) !== 'done') ok = false
    console.log(lines.join('\n'))
    out.push(lines.join('\n'))
  }
  fs.writeFileSync(path.join(ROOT, 'prompts', 'chatbot.live-smoke.log'), out.join('\n\n') + '\n')
  return ok
}

/**
 * Every tool against the hosted catalog, signed out, reads only (CHAT_TEST_CATALOG=1). No model involved:
 * this checks that supabaseDb.ts asks PostgREST for things that exist, and how long each tool takes.
 * Returns [name, ok, evidence] rows for chat.mjs.
 */
export async function catalogSmoke() {
  const env = readEnv()
  if (!env.VITE_SUPABASE_URL || !env.VITE_SUPABASE_PUBLISHABLE_KEY) return [['.env has the Supabase URL and publishable key', false]]
  const { createClient } = await import('@supabase/supabase-js')
  const { supabaseDb } = await import(new URL('../functions/chat/core/supabaseDb.ts', import.meta.url).href)
  const { runTool } = await import(new URL('../functions/chat/core/tools.ts', import.meta.url).href)
  const { validateAppPath } = await import(new URL('../functions/chat/core/routes.ts', import.meta.url).href)
  const { bangkokToday } = await import(new URL('../functions/chat/core/util.ts', import.meta.url).href)
  const supabase = createClient(env.VITE_SUPABASE_URL, env.VITE_SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false, autoRefreshToken: false } })
  const ctx = () => ({ db: supabaseDb(supabase, null), userId: null, today: bangkokToday(new Date()), lang: 'th' })
  const rows = []
  const verbose = process.env.CHAT_TEST_VERBOSE === '1'

  const call = async (label, name, input, expect) => {
    const t = Date.now()
    let r
    try {
      r = await runTool(name, input, ctx())
    } catch (e) {
      rows.push([`${label}`, false, `${e.name} ${e.code ?? ''} ${e.message}`])
      return null
    }
    const ms = Date.now() - t
    const size = JSON.stringify(r.result).length
    const paths = (r.cards ?? []).every((c) => validateAppPath(c.path).ok)
    let ok = false
    try {
      ok = expect(r) && paths && size < 8000
    } catch {
      ok = false
    }
    console.log(`  .. ${label}: ${ms} ms, ${size} chars, ${(r.cards ?? []).length} cards${r.isError ? ', ERROR ' + JSON.stringify(r.result).slice(0, 200) : ''}`)
    if (verbose) console.log(JSON.stringify(r.result, null, 1))
    rows.push([label, ok, JSON.stringify(r.result).slice(0, 280)])
    return r
  }
  const none = { publisher: null, item_type: null, genre: null, status: null }

  const s = await call('search_catalog "witch watch 3"', 'search_catalog', { query: 'witch watch 3', ...none }, (r) => r.result.match === 'good' && r.cards[0].kind === 'book' && r.cards[0].volume === 3)
  await call('search_catalog Thai title', 'search_catalog', { query: 'แม่มด', ...none }, (r) => r.result.series.length > 0)
  await call('search_catalog nonsense', 'search_catalog', { query: 'zzqqxxyy plorb', ...none }, (r) => r.result.match === 'none')
  await call('search_catalog with publisher + type', 'search_catalog', { query: '', publisher: 'phoenix', item_type: 'light_novel', genre: null, status: null }, (r) => !r.isError && r.result.series.every((x) => x.publisher === 'Phoenix Next'))
  const seriesId = s?.result.series?.[0]?.id
  const bookId = s?.cards?.[0]?.id
  if (seriesId) {
    await call('get_series', 'get_series', { series_id: seriesId, focus: 'special_editions' }, (r) => r.result.found && r.result.regular_volumes.count > 0 && r.result.my_shelf.signed_in === false)
    await call('check_availability by id, volume 3', 'check_availability', { title: null, series_id: seriesId, volume: 3 }, (r) => r.result.in_catalog && r.result.asked_volume.in_catalog && r.result.latest_volume.volume >= 3)
  }
  if (bookId) await call('get_book', 'get_book', { book_id: bookId }, (r) => r.result.found && r.result.volume === 3 && !!r.result.publisher)
  await call('check_availability by title, volume 999', 'check_availability', { title: 'witch watch', series_id: null, volume: 999 }, (r) => r.result.in_catalog && r.result.asked_volume.in_catalog === false)
  await call('check_availability unknown title', 'check_availability', { title: 'zzqqxxyy plorb', series_id: null, volume: null }, (r) => r.result.in_catalog === false)
  await call('recommend fantasy manga <= 10 volumes', 'recommend', { like: [], genres: ['Fantasy'], item_type: 'manga', completed_only: false, max_volumes: 10, publisher: null }, (r) => r.result.items.length > 0 && r.result.items.every((x) => x.type === 'manga' && x.regular_volumes <= 10))
  await call('recommend like "witch watch"', 'recommend', { like: ['witch watch'], genres: [], item_type: null, completed_only: false, max_volumes: null, publisher: null }, (r) => r.result.items.length > 0 && !r.result.items.some((x) => x.id === seriesId))
  await call('recommend completed only (catalog has none marked)', 'recommend', { like: [], genres: ['Romance'], item_type: null, completed_only: true, max_volumes: null, publisher: null }, (r) => !r.isError)
  await call('new_releases this week', 'new_releases', { week: null, publisher: null }, (r) => !r.isError && validateAppPath(r.result.page).ok)
  await call('new_releases one publisher', 'new_releases', { week: null, publisher: 'luckpim' }, (r) => !r.isError && r.result.items.every((x) => x.publisher === 'Luckpim'))
  await call('list_publishers', 'list_publishers', { name: null }, (r) => r.result.total_publishers > 20 && r.result.publishers.length === 8)
  await call('my_shelf signed out', 'my_shelf', { list: null }, (r) => r.result.signed_in === false)
  return rows
}
