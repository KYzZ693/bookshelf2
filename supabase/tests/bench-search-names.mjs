// Speed of search before and after the hidden search names (migration 20261210000100), measured on
// production WITHOUT applying anything: read-only EXPLAIN ANALYZE only, no DDL, no writes.
//
// The migration is not applied, so the new functions cannot be called. Instead the statements inside
// search_series() / search_books() are taken from the migration files, their PL/pgSQL variables are
// replaced by the values the function would compute, and they run as plain SELECTs:
//   before = the bodies production runs today (20261205000100, 20261206000100)
//   after  = the bodies in 20261210000100, with series_search_names replaced by a stand-in CTE of
//            ~18,700 filler names (two per series) plus real names for three series. The stand-in is
//            built again by every statement and has no index (the real table is just read, through a
//            trigram index), so "after" is a pessimistic number.
// Timed per query: the "is this a typo?" count + the series query + the books query = what one search costs.
//
// After the migration is applied (and the names are loaded), run it with --applied: "after" then reads the
// real table through its index, and that is the number to hold against the 20 % limit.
//
// --proxy=books measures the index path before that: books.search_text (37,700 rows, trigram index) plays the
// names table. It finds no Japanese names (there are none in it), so it is for timing only.
//
//   node supabase/tests/bench-search-names.mjs [--applied | --proxy=books] [--runs=3] [--workdir=<linked supabase checkout>] [--out=<file.json>]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const MIG = path.join(ROOT, 'supabase', 'migrations')
const arg = (name) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3)
const RUNS = Number(arg('runs') ?? 3)
const WORKDIR = path.resolve(arg('workdir') ?? ROOT)
const OUT = arg('out')
// --applied: the migration is in the database, so 'after' reads the real series_search_names (the true number)
const APPLIED = process.argv.includes('--applied')
const PROXY = arg('proxy') === 'books'
const ONLY = arg('only') // one of the queries below, to try a single one

const QUERIES = [
  ['Thai, broad', 'รัก'],
  ['Thai', 'เกิดใหม่'],
  ['Thai + volume', 'สไลม์ เล่ม 5'],
  ['English title', 'witch watch'],
  ['English + volume', 'witch watch 3'],
  ['romaji (hidden name)', 'kusuriya no hitorigoto'],
  ['romaji + volume', 'kusuriya 3'],
  ['kana', 'ひとりごと'],
  ['kanji, 2 chars', '薬屋'],
  ['typo', 'wich wach'],
  ['loose romaji (words)', 'otonari tenshi sama'],
]

// Stand-in for public.series_search_names (never created here).
const STANDIN = `names_standin (series_id, name, name_norm) as materialized (
    select f.id, f.name, f.name
      from (select s.id from public.series s order by s.id) i
      cross join lateral (values (i.id, 'zq' || md5(i.id::text)), (i.id, 'ゼク' || md5(i.id::text || 'x'))) as f (id, name)
    union all
    select s.id, v.name, btrim(regexp_replace(translate(lower(normalize(v.name, NFKC)), 'āâīîūûēêōô', 'aaiiuueeoo'), '[-\\s!-/:-@\\[-\`{-~]+', ' ', 'g'))
      from (values
        ('ตำรับปริศนา หมอยาแห่งวังหลัง', '薬屋のひとりごと'),
        ('ตำรับปริศนา หมอยาแห่งวังหลัง', 'Kusuriya no Hitorigoto'),
        ('ตำรับปริศนา หมอยาแห่งวังหลัง', 'The Apothecary Diaries'),
        ('WITCH WATCH', 'ウィッチウォッチ'),
        -- not its name: only a place to hang the owner's example, so the word-by-word match has something to find
        ('WITCH WATCH', 'Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken'),
        ('เกิดใหม่ทั้งทีก็เป็นสไลม์ไปซะแล้ว', '転生したらスライムだった件'),
        ('เกิดใหม่ทั้งทีก็เป็นสไลม์ไปซะแล้ว', 'Tensei Shitara Slime Datta Ken'),
        ('เกิดใหม่ทั้งทีก็เป็นสไลม์ไปซะแล้ว', 'That Time I Got Reincarnated as a Slime')
      ) as v (title, name)
      join public.series s on s.title = v.title
  )`

const read = (f) => fs.readFileSync(path.join(MIG, f), 'utf8').replace(/\r\n/g, '\n')
function statements(sql, name) {
  const start = sql.indexOf(`create or replace function public.${name}(`)
  const body = sql.slice(sql.indexOf('as $$', start) + 5, sql.indexOf('$$;', start))
  const h0 = body.indexOf('    select (select count(*) from (select 1 from public.books b where b.search_text like')
  const h1 = body.indexOf('      into v_hits;', h0)
  const m0 = body.lastIndexOf('  return query\n  with\n')
  const m1 = body.lastIndexOf('end;')
  if (h0 < 0 || h1 < 0 || m0 < 0) throw new Error(`cannot slice ${name}`)
  return { hits: body.slice(h0, h1), main: body.slice(m0 + '  return query\n'.length, m1).trim().replace(/;$/, '') }
}
const OLD = {
  series: statements(read('20261205000100_search_series_browse_fast_path.sql'), 'search_series'),
  books: statements(read('20261206000100_fast_shelves_and_search_scoring.sql'), 'search_books'),
}
const NEW_SQL = read('20261210000100_series_search_names.sql')
const NEW = { series: statements(NEW_SQL, 'search_series'), books: statements(NEW_SQL, 'search_books') }

const lit = (s) => `'${s.replaceAll("'", "''")}'`
const FOLD = { ā: 'a', â: 'a', ī: 'i', î: 'i', ū: 'u', û: 'u', ē: 'e', ê: 'e', ō: 'o', ô: 'o' }
const searchNorm = (s) => s.normalize('NFKC').toLowerCase().replace(/[āâīîūûēêōô]/g, (c) => FOLD[c]).replace(/[\s!-/:-@[-`{-~‐-―‘’‚“”„‥…・･、。「」『』〜]+/g, ' ').trim()
const PARTICLES = ['no', 'ni', 'wa', 'ga', 'wo', 'to', 'de', 'ka', 'mo']
// search_words_match() is not in production yet: its body, written out (--applied calls the real one)
const WORDS_MATCH = `(cardinality(v_toks) > 0 and not exists (select 1 from unnest(v_toks) as q (word) where not exists (select 1 from unnest(string_to_array(n.name_norm, ' ')) as nw (word) where starts_with(nw.word, q.word))))`
const likePat = (s) => `%${s.replaceAll('\\', '\\\\').replaceAll('%', '\\%').replaceAll('_', '\\_')}%`

/** The function's own variables for one query (same rules as its declare / begin block). */
function vars(query, fuzzy, kind) {
  const q = query.trim().toLowerCase().slice(0, 100)
  let core = q
  let vol = null
  if (!/^[0-9x-]{10,17}$/.test(q)) {
    const m = /^(.*?)\s*(?:(?:เล่มที่|เล่ม|volume|vol\.?|v\.?|no\.?|#)\s*)?(\d{1,3}(?:\.\d)?)\s*$/.exec(q)
    if (m && m[1].trim().length >= 2) {
      core = m[1].trim()
      vol = m[2]
    }
  }
  const ncore = searchNorm(core)
  let toks = ncore.split(' ').filter((w) => [...w].length >= 2 && !PARTICLES.includes(w)).slice(0, 8)
  if (toks.length < 2) toks = []
  const arr = (a) => (a.length ? `array[${a.map(lit).join(', ')}]::text[]` : `'{}'::text[]`)
  const longest = [...toks].sort((a, b) => b.length - a.length)[0]
  return {
    v_q: `${lit(q)}::text`,
    v_core: `${lit(core)}::text`,
    v_vol: vol === null ? 'null::numeric' : `${vol}::numeric`,
    v_pat: `${lit(likePat(q))}::text`,
    v_core_pat: `${lit(likePat(core))}::text`,
    v_ncore: `${lit(ncore)}::text`,
    v_ncore_pat: `${lit(likePat(ncore))}::text`,
    v_name_q: String(ncore.length >= 2),
    v_toks: arr(toks),
    v_tok_pats: arr(toks.map((w) => `%${w}%`)),
    v_tok_long: longest ? `${lit(`%${longest}%`)}::text` : 'null::text',
    v_has_q: 'true',
    v_fuzzy: String(fuzzy),
    v_uid: 'null::uuid',
    v_limit: kind === 'series' ? '5' : '3', // what the navbar dropdown asks for; the page asks 24 / 24
    v_offset: '0',
    v_types_set: 'false',
    v_formats: `'{}'::public.book_format[]`,
    v_want_special: 'false',
    v_want_merch: 'true',
    v_people_set: 'false',
    v_min_score: '0.3::real',
    p_publisher_ids: 'null::uuid[]',
    p_genre_ids: 'null::uuid[]',
    p_statuses: 'null::public.completion_status[]',
    p_collection: 'null::public.collection_status[]',
    p_author_ids: 'null::uuid[]',
    p_illustrator_ids: 'null::uuid[]',
    p_translator_ids: 'null::uuid[]',
  }
}
function inline(sql, v, standin) {
  let out = sql.replace(/--.*$/gm, '')
  if (standin) out = out.replaceAll('public.search_words_match(n.name_norm, v_toks)', WORDS_MATCH)
  out = out.replace(/\b(v_[a-z_]+|p_[a-z_]+)\b/g, (name) => {
    if (!(name in v)) throw new Error(`no value for ${name}`)
    return v[name]
  })
  if (standin && PROXY) {
    // --proxy=books: an existing table of the same kind stands in, with a real trigram index: every volume's
    // search text (37,700 rows, more than the names table will hold) read as if it were a hidden name.
    return out.replaceAll('public.series_search_names n', '(select b.series_id, b.search_text as name_norm from public.books b) n')
  }
  if (standin) {
    out = out.replaceAll('public.series_search_names n', 'names_standin n')
    out = /^\s*with\b/.test(out) ? out.replace(/^\s*with\b/, `with ${STANDIN},`) : `with ${STANDIN}\n${out}`
  }
  if (standin && (out.includes('series_search_names') || out.includes('search_norm'))) throw new Error('the real table is still referenced')
  return out
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bench-names-'))
let calls = 0
function run(sql) {
  const file = path.join(tmp, `q${++calls}.sql`)
  // The functions set these two for the transaction; set_config(..., true) is transaction-local and allowed read-only.
  fs.writeFileSync(file, `select set_config('pg_trgm.word_similarity_threshold', '0.3', true), set_config('pg_trgm.similarity_threshold', '0.3', true), set_config('search_path', 'public, extensions', true);\n${sql}\n`)
  const out = execSync(`npx supabase db query --remote --read-only -f "${file}"`, { cwd: WORKDIR, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'ignore'] })
  return JSON.parse(out.slice(out.indexOf('{'))).rows
}
/** Execution time of one statement, and how much of it went into building the stand-in CTE (0 for "before"). */
function explainMs(sql) {
  const plan = run(`explain (analyze, timing on, format json) ${sql}`)[0]['QUERY PLAN']
  const p = (typeof plan === 'string' ? JSON.parse(plan) : plan)[0]
  let build = 0
  const walk = (node) => {
    if (node['Subplan Name'] === 'CTE names_standin') build = node['Actual Total Time'] * (node['Actual Loops'] ?? 1)
    for (const child of node.Plans ?? []) walk(child)
  }
  walk(p.Plan)
  return { ms: p['Execution Time'], build }
}
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]
const p95 = (a) => {
  const s = [...a].sort((x, y) => x - y)
  return s[Math.min(s.length - 1, Math.ceil(0.95 * s.length) - 1)]
}
const r1 = (n) => +n.toFixed(1)

const VARIANTS = [
  ['before', OLD, false],
  ['after', NEW, !APPLIED],
]
const results = []
try {
  for (const [label, query] of QUERIES.filter((x) => !ONLY || x[1] === ONLY)) {
    const row = { label, query }
    const sql = {}
    for (const [variant, set, standin] of VARIANTS) {
      const hits = inline(set.series.hits, vars(query, false, 'series'), standin)
      const fuzzy = Number(Object.values(run(hits)[0])[0]) < 3
      sql[variant] = { hits, series: inline(set.series.main, vars(query, fuzzy, 'series'), standin), books: inline(set.books.main, vars(query, fuzzy, 'books'), standin) }
      row[variant] = { fuzzy, samples: [] }
    }
    if (process.argv.includes('--plan')) {
      // the text plans, to see where the time goes
      for (const [variant] of VARIANTS)
        for (const what of ['hits', 'series', 'books'])
          console.log([`--- ${variant} / ${what}`, ...run(`explain (analyze, timing on, costs off) ${sql[variant][what]}`).map((r) => r['QUERY PLAN'])].join('\n'))
      continue
    }
    // before and after take turns, so a busy minute on the server touches both
    for (let i = 0; i < RUNS; i++) {
      for (const [variant] of VARIANTS) {
        const h = explainMs(sql[variant].hits)
        const s = explainMs(sql[variant].series)
        const b = explainMs(sql[variant].books)
        // each function counts the hits itself, so one search pays for the count twice
        const total = 2 * h.ms + s.ms + b.ms
        row[variant].samples.push({ total: r1(total), net: r1(total - (2 * h.build + s.build + b.build)), hits: r1(h.ms), series: r1(s.ms), books: r1(b.ms) })
      }
    }
    for (const [variant] of VARIANTS) {
      const v = row[variant]
      v.median = median(v.samples.map((x) => x.total))
      v.medianNet = median(v.samples.map((x) => x.net))
      v.top = run(sql[variant].series)
        .filter((r) => r.g_title)
        .slice(0, 3)
        .map((r) => `${r.g_title}${r.bhit ? ` [vol ${Number(r.bvol)}]` : ''} (${Number(r.g_score).toFixed(2)})`)
    }
    results.push(row)
    const f = (v) => (v.fuzzy ? ' (typo path)' : '')
    console.log(`${label.padEnd(22)} ${query.padEnd(24)} before ${String(row.before.median).padStart(7)} ms${f(row.before)}   after ${String(row.after.median).padStart(7)} ms, without building the stand-in ${String(row.after.medianNet).padStart(7)} ms${f(row.after)}`)
    console.log(`    before: ${row.before.top.join(' | ') || '(nothing)'}`)
    console.log(`    after:  ${row.after.top.join(' | ') || '(nothing)'}`)
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true })
}
if (results.length) {
  const all = (variant, key) => results.flatMap((r) => r[variant].samples.map((x) => x[key]))
  const stat = (a) => ({ median: median(a), p95: p95(a) })
  const pct = (a, b) => r1(((a - b) / b) * 100)
  const summary = { runs: RUNS, samples: all('before', 'total').length, before: stat(all('before', 'total')), after: stat(all('after', 'total')), afterNet: stat(all('after', 'net')) }
  summary.p95ChangePct = pct(summary.after.p95, summary.before.p95)
  summary.p95ChangeNetPct = pct(summary.afterNet.p95, summary.before.p95)
  console.log(`\n${summary.samples} samples per side (${RUNS} runs x ${results.length} queries), one search = 2 x count + series + books`)
  console.log(`  before:                             median ${summary.before.median} ms, p95 ${summary.before.p95} ms`)
  console.log(`  after (stand-in built every time):  median ${summary.after.median} ms, p95 ${summary.after.p95} ms  -> p95 ${summary.p95ChangePct} %`)
  console.log(`  after, without building the stand-in: median ${summary.afterNet.median} ms, p95 ${summary.afterNet.p95} ms  -> p95 ${summary.p95ChangeNetPct} %`)
  if (OUT) fs.writeFileSync(path.resolve(OUT), JSON.stringify({ summary, results }, null, 2))
}
