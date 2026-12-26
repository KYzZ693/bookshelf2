#!/usr/bin/env node
// The description index behind the Librarian's find_by_description tool (describe-to-find).
// It lives in .describe/ (git-ignored) and is read by the local chat server when it starts.
//
//   node scripts/describe/index.mjs catalog  [--types=light_novel,novel] [--manga]
//       reads the books (title, volume, synopsis, cover URL, genres) from the hosted catalog. Reads only.
//   node scripts/describe/index.mjs covers   [--sample=200] [--manga | --types=manga] [--limit=N] [--outdated] [--stub] [--retry-failed]
//       describes each cover with the vision model (qwen2.5vl:3b in Ollama). Manga: the first volume of each
//       series only. --outdated reads the covers of an older way of reading again. Resumable.
//   node scripts/describe/index.mjs embed    [--gpu] [--sample]
//       embeds synopses and cover descriptions with bge-m3 (on the CPU unless --gpu). Resumable.
//   node scripts/describe/index.mjs full     [--hours=9] [--fresh]
//       the whole night in one command: catalog, light novels and novels, first volumes of manga, covers read
//       the old way, vectors. Stop it at any time (Ctrl+C); the same command goes on where it stopped.
//   node scripts/describe/index.mjs status   what is there, what is left, and how long that takes
//   node scripts/describe/index.mjs search "ผู้หญิงผมบลอนด์นั่งบนโซฟา" [--cover="blonde girl sofa"] [--story=...] [--type=novel]
//
// npm run describe:full     the overnight run          npm run describe:sample   a small index to try things with
//
// The GPU belongs to the chat server while it answers: `covers` refuses to start when the chat server is
// busy and waits between covers whenever a visitor asks something. Loading the vision model pushes the
// chat model out of the 6 GB card; the chat server loads it back by itself on the next question
// (about 10 s), and this script warms it up again when it finishes.
import { createClient } from '@supabase/supabase-js'
import fs from 'node:fs'
import { buildDescribeIndex, coverReason } from '../../supabase/functions/chat/core/describe.ts'
import { detectLang } from '../../supabase/functions/chat/core/util.ts'
import { fetchBooks, fetchSeries } from './lib/catalog.mjs'
import { DATA_DIR, EMBED_MODEL, SAMPLE_SERIES, VISION_MODEL, chatHealth, duration, files, loadEnv, parseArgs, readJsonl, writeJsonl } from './lib/common.mjs'
import { catalogTypes, loadDescribeData, readCovers } from './lib/load.mjs'
import { coverQueue, coverRows, embedRows, ollamaEmbedder, runCovers, runEmbeddings } from './lib/pipeline.mjs'
import { COVER_VERSION, describeCover, fetchCover, stubDescribe } from './lib/vision.mjs'

const { flags, rest } = parseArgs(process.argv.slice(2))
const command = rest[0] ?? 'status'
const env = loadEnv()
const OLLAMA = (env('OLLAMA_URL') || 'http://127.0.0.1:11434').replace(/\/+$/, '')
const CHAT_HEALTH = `http://127.0.0.1:${env('CHAT_LOCAL_PORT') || 8787}/health`
const f = files(DATA_DIR)

const ALL_TYPES = ['light_novel', 'novel', 'manga']
const typesFlag = () => {
  const types = String(flags.types || 'light_novel,novel').split(',').map((t) => t.trim()).filter(Boolean)
  if (flags.manga && !types.includes('manga')) types.push('manga')
  return types
}

const stop = new AbortController()
process.on('SIGINT', () => {
  if (stop.signal.aborted) process.exit(130)
  console.log('\nStopping after the current item (everything so far is saved; run the same command to continue)...')
  stop.abort()
})

async function ollamaModels() {
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(3000) })
    return ((await r.json()).models ?? []).flatMap((m) => [m.name, m.model])
  } catch {
    return null
  }
}
const hasModel = (names, model) => names.includes(model) || names.includes(`${model}:latest`)

function catalogRows(types) {
  const rows = []
  for (const type of types) rows.push(...readJsonl(f.catalog(type)))
  return rows
}

async function catalog(types = typesFlag()) {
  const url = env('VITE_SUPABASE_URL').replace(/\/+$/, '')
  const key = env('VITE_SUPABASE_PUBLISHABLE_KEY')
  if (!url || !key) throw new Error('VITE_SUPABASE_URL and VITE_SUPABASE_PUBLISHABLE_KEY must be set in .env (the same two the site uses).')
  const client = createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
  for (const type of types) {
    const t0 = Date.now()
    const rows = await fetchBooks(client, type, { onProgress: (n) => process.stdout.write(`\r  ${type}: ${n} books`) })
    await writeJsonl(f.catalog(type), rows)
    console.log(`\r  ${type}: ${rows.length} books, ${rows.filter((r) => r.synopsis).length} with a synopsis, ${new Set(rows.map((r) => r.cover_url).filter(Boolean)).size} distinct covers (${duration(Date.now() - t0)})`)
  }
  const series = await fetchSeries(client)
  await writeJsonl(f.series, series)
  console.log(`  series titles: ${series.length}`)
}

async function covers({ types = typesFlag(), outdated = flags.outdated === true, handBack = true, signal = stop.signal } = {}) {
  const rows = coverRows(catalogRows(types))
  if (!rows.length) throw new Error(`No catalog rows for ${types.join(', ')}. Run "catalog" first.`)
  const sample = flags.sample === undefined ? null : Number(flags.sample === true ? 200 : flags.sample)
  // With --sample the owner's test series comes first, then a stable random sample of the rest.
  const queue = coverQueue(rows, { first: sample === null ? [] : SAMPLE_SERIES, sample })
  const stub = flags.stub === true
  const model = stub ? 'stub' : String(flags.model || VISION_MODEL)

  if (!stub) {
    const names = await ollamaModels()
    if (!names) throw new Error(`Ollama does not answer at ${OLLAMA}. Start it with scripts\\chat-local\\start-ollama.ps1.`)
    if (!hasModel(names, model)) throw new Error(`The vision model is not pulled. Run:  ollama pull ${model}   (or use --stub to test the pipeline without it)`)
    const h = await chatHealth(CHAT_HEALTH)
    if (h.running && h.busy && !flags['force-busy']) {
      throw new Error('The chat server is answering a visitor right now. Run this again in a minute, or stop the chat server (Ctrl+C in its window) for the duration of the run.')
    }
    if (h.running) console.log('The chat server is running: its model leaves the GPU while covers are described, and each chat question pauses this run.')
  }

  const result = await runCovers({
    dir: DATA_DIR,
    queue,
    model,
    limit: flags.limit ? Number(flags.limit) : null,
    retryFailed: flags['retry-failed'] === true,
    signal,
    version: COVER_VERSION,
    outdated,
    getImage: (url) => fetchCover(url),
    describe: stub ? stubDescribe : (jpeg) => describeCover(jpeg, { model, ollamaUrl: OLLAMA }),
    health: () => (stub ? { running: false } : chatHealth(CHAT_HEALTH)),
  })
  console.log(
    `Described ${result.done} covers${result.msPerCover ? ` at ${(result.msPerCover / 1000).toFixed(1)} s each` : ''}, ${result.failed} failed, ${result.remaining} left` +
      (result.waitedMs ? `, waited ${duration(result.waitedMs)} for the chat server` : '') + '.',
  )
  if (result.gaveUp) console.log('Stopped: the network or Ollama did not come back. Run the same command again later.')
  if (!stub && handBack) await handBackGpu(model)
  return result
}

/** Unloads the vision model and loads the chat model back, so the next visitor does not wait for it. */
async function handBackGpu(model, { rewarm = true } = {}) {
  const post = (body, timeout) =>
    fetch(`${OLLAMA}/api/generate`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt: '', stream: false, ...body }), signal: AbortSignal.timeout(timeout) }).catch(() => null)
  await post({ model, keep_alive: 0 }, 20_000)
  if (!rewarm || flags['no-rewarm']) return
  const h = await chatHealth(CHAT_HEALTH)
  if (!h.running || !h.model) return
  const options = { num_ctx: h.num_ctx, ...(h.num_gpu != null ? { num_gpu: h.num_gpu } : {}) }
  const r = await post({ model: h.model, options, keep_alive: '30m' }, 120_000)
  console.log(r?.ok ? `Loaded the chat model (${h.model}) back into the GPU.` : `Could not reload ${h.model}; the chat server loads it on the next question.`)
}

async function embed({ gpu = flags.gpu === true } = {}) {
  const names = await ollamaModels()
  const model = String(flags.model || EMBED_MODEL)
  if (!names) throw new Error(`Ollama does not answer at ${OLLAMA}.`)
  if (!hasModel(names, model)) throw new Error(`The embedding model is not pulled. Run:  ollama pull ${model}   (search works without it, by words only)`)
  const rows = catalogRows(catalogTypes(DATA_DIR))
  const sample = flags.sample === undefined ? null : true
  // With --sample only the books that have a cover description are embedded (plus the sample series).
  const covers = readCovers(f.covers)
  const chosen = sample ? rows.filter((r) => (r.cover_url && covers.has(r.cover_url)) || SAMPLE_SERIES.includes(r.series_id)) : embedRows(rows)
  return runEmbeddings({
    dir: DATA_DIR,
    rows: chosen,
    model,
    signal: stop.signal,
    embed: ollamaEmbedder({ ollamaUrl: OLLAMA, model, numGpu: gpu ? null : 0 }),
  })
}

function status() {
  const data = loadDescribeData(DATA_DIR)
  if (!data) {
    console.log(`No index yet in ${DATA_DIR}. Run:  npm run describe:sample`)
    return
  }
  const index = buildDescribeIndex(data.rows)
  const failed = new Set(readJsonl(f.failed).map((r) => r.url)).size
  const covers = new Set(data.rows.map((r) => r.cover_url).filter(Boolean)).size
  const describedCovers = new Set(data.rows.filter((r) => r.cover).map((r) => r.cover_url)).size
  console.log(`Index in ${DATA_DIR}`)
  console.log(`  books: ${index.info.books} (${Object.entries(index.info.types).map(([t, n]) => `${t} ${n}`).join(', ')})`)
  console.log(`  with a synopsis: ${index.info.with_synopsis} (${index.info.borrowed_synopsis} borrowed from their series)`)
  console.log(`  cover descriptions: ${describedCovers} of ${covers} distinct covers (${index.info.described} books)${data.stubCovers ? `; ${data.stubCovers} books have only a stub description` : ''}${failed ? `; ${failed} covers failed` : ''}`)
  const outdated = [...readCovers(f.covers).values()].filter((r) => r.model !== 'stub' && (r.v ?? 1) < COVER_VERSION).length
  if (outdated) console.log(`  read the old way (usable, read again at the end of a full run): ${outdated}`)
  printLeft()
  console.log(`  books with an embedding (${data.embedModel}): ${data.vectors}`)
  console.log(`  series titles: ${data.series.length}`)
  const size = fs.readdirSync(DATA_DIR).reduce((n, name) => n + (fs.statSync(`${DATA_DIR}/${name}`).isFile() ? fs.statSync(`${DATA_DIR}/${name}`).size : 0), 0)
  console.log(`  on disk: ${(size / 1048576).toFixed(1)} MB`)
}

const FULL_STEPS = [
  { label: 'light novels and novels', types: ['light_novel', 'novel'], outdated: false },
  { label: 'first volumes of manga', types: ['manga'], outdated: false },
  { label: 'covers read the old way', types: ALL_TYPES, outdated: true },
]

/** The covers a step still has to read, and how long that takes at the measured speed. */
function stepLeft({ types, outdated }) {
  const known = readCovers(f.covers)
  const gaveUp = new Map()
  for (const r of readJsonl(f.failed)) gaveUp.set(r.url, (gaveUp.get(r.url) ?? 0) + 1)
  return coverQueue(coverRows(catalogRows(types))).filter(({ url }) => {
    const row = known.get(url)
    if ((gaveUp.get(url) ?? 0) >= 2) return false
    return outdated ? row && row.model !== 'stub' && (row.v ?? 1) < COVER_VERSION : !row || row.model === 'stub'
  }).length
}
/** Milliseconds per cover (download included): the median of the last 200 rows of this way of reading. */
function coverSpeed() {
  const ms = readJsonl(f.covers).filter((r) => r.v === COVER_VERSION && r.model !== 'stub' && r.ms > 0).slice(-200).map((r) => r.ms).sort((a, b) => a - b)
  return ms.length >= 10 ? ms[ms.length >> 1] : null
}
function printLeft() {
  const speed = coverSpeed()
  let total = 0
  for (const step of FULL_STEPS) {
    const n = stepLeft(step)
    total += n
    console.log(`  left, ${step.label}: ${n} covers${speed ? `, about ${duration(n * speed)}` : ''}`)
  }
  if (speed) console.log(`  at ${(speed / 1000).toFixed(1)} s per cover (measured here): about ${duration(total * speed)} of reading, then the vectors`)
}

/** One run at a time: two would write to the same files and share the GPU. A lock left by a dead run is taken over. */
function lock() {
  const file = `${DATA_DIR}/run.lock`
  const pid = Number(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : 0)
  if (pid && pid !== process.pid) {
    let alive = true
    try {
      process.kill(pid, 0) // asks only whether it exists
    } catch (e) {
      alive = e?.code === 'EPERM'
    }
    if (alive) throw new Error(`Another run is going (process ${pid}). If that is not so, delete ${file}.`)
  }
  fs.mkdirSync(DATA_DIR, { recursive: true })
  fs.writeFileSync(file, String(process.pid))
  process.on('exit', () => fs.rmSync(file, { force: true }))
}

async function full() {
  lock()
  const hours = flags.hours ? Number(flags.hours) : null
  // The time limit ends the reading, not the run: the vectors of what was read are still made.
  const reading = new AbortController()
  const timer = hours ? setTimeout(() => reading.abort(), hours * 3_600_000) : null
  stop.signal.addEventListener('abort', () => reading.abort())
  // The catalog is read again once a day: a run that goes on after a stop starts reading covers at once.
  const old = ALL_TYPES.filter((t) => flags.fresh || !fs.existsSync(f.catalog(t)) || Date.now() - fs.statSync(f.catalog(t)).mtimeMs > 20 * 3_600_000)
  if (old.length) await catalog(old)
  printLeft()
  try {
    for (const step of FULL_STEPS) {
      if (reading.signal.aborted) break
      if (!stepLeft(step)) continue
      console.log(`\n== ${step.label}`)
      const result = await covers({ ...step, handBack: false, signal: reading.signal })
      if (result.gaveUp) break
    }
  } finally {
    if (timer) clearTimeout(timer)
  }
  await handBackGpu(String(flags.model || VISION_MODEL), { rewarm: false })
  if (!stop.signal.aborted) {
    console.log('\n== vectors')
    // On the card: the vision model has just left it. The chat model is loaded back afterwards.
    await embed({ gpu: !flags['cpu-embed'] })
  }
  await handBackGpu(EMBED_MODEL)
  console.log(stop.signal.aborted ? '\nStopped. Run the same command to go on.' : '')
  status()
}

async function search() {
  const data = loadDescribeData(DATA_DIR)
  if (!data) throw new Error('No index yet.')
  const names = (await ollamaModels()) ?? []
  const useEmbed = !flags.lexical && data.vectors > 0 && hasModel(names, EMBED_MODEL)
  const index = buildDescribeIndex(data.rows, useEmbed ? { embed: ollamaEmbedder({ ollamaUrl: OLLAMA, model: EMBED_MODEL }), embedTimeoutMs: 60_000 } : {})
  const description = rest.slice(1).join(' ')
  const t0 = Date.now()
  const out = await index.search({ description, cover: String(flags.cover || ''), story: String(flags.story || ''), itemType: flags.type ? String(flags.type) : null, genre: flags.genre ? String(flags.genre) : null })
  console.log(`${out.hits.length} candidates in ${Date.now() - t0} ms (${out.embeddings ? 'embeddings + words' : 'words only'})`)
  const lang = detectLang(description)
  for (const h of out.hits) {
    console.log(`\n${h.score.toFixed(3)}  cover ${h.coverScore.toFixed(2)}  story ${h.storyScore.toFixed(2)}  ${h.row.title}${h.row.volume != null ? ` #${h.row.volume}` : ''} [${h.row.item_type}]`)
    if (h.coverTerms.length) console.log(`   ${coverReason(h.coverTerms, lang)}`)
    if (h.row.cover) console.log(`   ${h.row.cover.split('\n').slice(0, 2).join(' | ')}`)
    if (h.snippet) console.log(`   ${h.snippet}`)
  }
}

const COMMANDS = { catalog: () => catalog(), covers: () => (lock(), covers()), embed: () => (lock(), embed()), full, status, search }
if (!COMMANDS[command]) {
  console.error(`Unknown command "${command}". One of: ${Object.keys(COMMANDS).join(', ')}.`)
  process.exit(1)
}
try {
  await COMMANDS[command]()
} catch (e) {
  console.error(e instanceof Error ? e.message : e)
  process.exit(1)
}
