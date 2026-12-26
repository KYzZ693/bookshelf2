// The two long steps of the index: cover descriptions and embeddings. Both append to JSONL files and
// skip what is already there, so a run can be stopped (Ctrl+C) and started again at any time.
// Everything that touches the network is passed in, so the tests run them against stubs.
import { appendJsonl, duration, files, readJsonl, sha1, sleep } from './common.mjs'
import { coverEmbedText, embedKey, encodeVector, firstVolumes, readCovers, storyEmbedText } from './load.mjs'

/**
 * The covers to describe, in a fixed order: the `first` series, then by a hash of the URL (a stable
 * shuffle, so "the first 200" is a fair sample and a later full run continues from it).
 * One entry per distinct cover URL: the regular and the limited edition usually share a picture.
 */
export function coverQueue(rows, { first = [], sample = null } = {}) {
  const firstSet = new Set(first)
  const byUrl = new Map()
  for (const r of rows) {
    if (!r.cover_url) continue
    const old = byUrl.get(r.cover_url)
    if (!old) byUrl.set(r.cover_url, { url: r.cover_url, title: r.title, pinned: firstSet.has(r.series_id), hash: sha1(r.cover_url) })
    else if (firstSet.has(r.series_id)) old.pinned = true
  }
  const all = [...byUrl.values()]
  const pinned = all.filter((c) => c.pinned).sort((a, b) => a.hash.localeCompare(b.hash))
  const others = all.filter((c) => !c.pinned).sort((a, b) => a.hash.localeCompare(b.hash))
  return [...pinned, ...(sample === null ? others : others.slice(0, sample))]
}

/** Manga is read one cover per series, the first volume: 7,000 covers instead of 35,000. */
export const coverRows = (rows) => {
  const has = (r) => r.cover_url
  return [...rows.filter((r) => r.item_type !== 'manga' && has(r)), ...firstVolumes(rows.filter((r) => r.item_type === 'manga'), has)]
}
/** The books whose text is embedded: for manga the first volume that has a synopsis, for the rest every one. */
export const embedRows = (rows) => {
  const manga = rows.filter((r) => r.item_type === 'manga')
  return [...rows.filter((r) => r.item_type !== 'manga'), ...new Set([...firstVolumes(manga, (r) => r.cover_url), ...firstVolumes(manga, (r) => r.synopsis)])]
}

/**
 * Whether the cover itself is the problem (gone, not a picture, an answer that cannot be used). Anything
 * else is the network or Ollama: such a cover is not marked as failed, or one bad hour of a night's run
 * would write off every cover it met.
 */
const coverIsBad = (message) => /^HTTP 4(?!29)|empty image|unsupported image|Input (?:buffer|file)|not complete JSON|five lines/i.test(message)

/**
 * Describes every cover in `queue` that has no description yet.
 *   getImage(url) -> { jpeg, width, height }      describe(jpeg) -> { description, ms }
 *   health() -> { running, busy }                  the chat server: the GPU is the visitors' while it answers
 *   version, outdated: rows are stamped with `version`; with `outdated` those of an older version are read again
 * After five network or Ollama errors in a row it waits pauseMs and goes on, at most maxPauses times.
 * Returns { done, skipped, failed, waitedMs, msPerCover, gaveUp }.
 */
export async function runCovers({ dir, queue, model, getImage, describe, health, log = console.log, now = Date.now, limit = null, retryFailed = false, pollMs = 3000, signal, version = 1, outdated = false, pauseMs = 60_000, maxPauses = 60 }) {
  const f = files(dir)
  const have = readCovers(f.covers)
  const failedBefore = new Map()
  for (const row of readJsonl(f.failed)) if (row?.url) failedBefore.set(row.url, (failedBefore.get(row.url) ?? 0) + 1)

  // A stub description is a placeholder: the real model replaces it.
  const isDone = (url) => {
    const row = have.get(url)
    return !!row && (row.model !== 'stub' || model === 'stub') && (!outdated || (row.v ?? 1) >= version)
  }
  let todo = queue.filter((c) => !isDone(c.url) && (retryFailed || (failedBefore.get(c.url) ?? 0) < 2))
  const skipped = queue.length - todo.length
  if (limit !== null) todo = todo.slice(0, limit)
  log(`Covers: ${queue.length} in this run, ${skipped} already described or given up on, ${todo.length} to do.`)

  let done = 0
  let failed = 0
  let waitedMs = 0
  let workMs = 0
  const times = []
  // The next picture is downloaded while the model reads this one: a third of the time was waiting for shops.
  const pictures = new Map()
  const picture = (cover) => {
    if (!pictures.has(cover.url)) {
      const p = Promise.resolve().then(() => getImage(cover.url))
      p.catch(() => {}) // reported when its turn comes
      pictures.set(cover.url, p)
    }
    return pictures.get(cover.url)
  }
  let inARow = 0
  let pauses = 0
  for (const [i, cover] of todo.entries()) {
    if (signal?.aborted) break
    if (inARow >= 5) {
      if (++pauses > maxPauses) break
      log(`  Five covers in a row failed on the network or Ollama: waiting ${duration(pauseMs)}...`)
      for (const until = now() + pauseMs; now() < until && !signal?.aborted; ) await sleep(Math.min(1000, pauseMs))
      inARow = 0
    }
    // Visitors first: while the chat server is answering or has a queue, this waits.
    for (let announced = false; ; ) {
      const h = await health()
      if (!h.running || !h.busy) break
      if (!announced) log('  The chat server is answering a visitor: waiting for it to finish...')
      announced = true
      const t = now()
      await sleep(pollMs)
      waitedMs += now() - t
      if (signal?.aborted) break
    }
    if (signal?.aborted) break

    const t0 = now()
    try {
      const current = picture(cover)
      pictures.delete(cover.url)
      if (i + 1 < todo.length) picture(todo[i + 1])
      const image = await current
      const out = await describe(image.jpeg)
      const ms = now() - t0
      appendJsonl(f.covers, { url: cover.url, description: out.description, model, v: version, ms, w: image.width, h: image.height, ...(out.data ? { data: out.data } : {}), at: new Date(now()).toISOString() })
      have.set(cover.url, { url: cover.url, description: out.description, model, v: version })
      done++
      inARow = 0
      times.push(ms)
      workMs += ms
      const recent = times.slice(-30)
      const avg = recent.reduce((a, b) => a + b, 0) / recent.length
      log(`  [${String(i + 1).padStart(String(todo.length).length)}/${todo.length}] ${(ms / 1000).toFixed(1)} s, about ${duration(avg * (todo.length - i - 1))} left  ${String(cover.title ?? '').slice(0, 50)}`)
    } catch (e) {
      failed++
      workMs += now() - t0
      const message = e instanceof Error ? e.message : String(e)
      if (coverIsBad(message)) {
        appendJsonl(f.failed, { url: cover.url, error: message.slice(0, 200), at: new Date(now()).toISOString() })
        inARow = 0
      } else inARow++
      log(`  [${i + 1}/${todo.length}] FAILED (${message.slice(0, 80)})  ${String(cover.title ?? '').slice(0, 40)}`)
    }
  }
  return { done, skipped, failed, waitedMs, remaining: todo.length - done - failed, msPerCover: done ? Math.round(times.reduce((a, b) => a + b, 0) / done) : null, workMs, gaveUp: pauses > maxPauses }
}

/**
 * Embeds the cover description and the synopsis of every row that has one and is not embedded yet.
 * embed(texts) -> number[][]
 */
export async function runEmbeddings({ dir, rows, model, embed, log = console.log, now = Date.now, batch = 8, signal }) {
  const f = files(dir)
  const covers = readCovers(f.covers)
  const have = new Set()
  for (const row of readJsonl(f.embeddings)) if (row?.m === model && row.k) have.add(row.k)

  const todo = new Map()
  for (const r of rows) {
    const cover = r.cover_url ? covers.get(r.cover_url) : null
    const texts = [cover && cover.model !== 'stub' ? coverEmbedText(cover.description) : null, storyEmbedText(r)]
    for (const text of texts) {
      if (!text) continue
      const key = embedKey(model, text)
      if (!have.has(key)) todo.set(key, text)
    }
  }
  const list = [...todo]
  log(`Embeddings (${model}): ${have.size} stored, ${list.length} to do.`)
  let done = 0
  const t0 = now()
  for (let i = 0; i < list.length; i += batch) {
    if (signal?.aborted) break
    const part = list.slice(i, i + batch)
    const vectors = await embed(part.map(([, text]) => text))
    if (!Array.isArray(vectors) || vectors.length !== part.length) throw new Error('the embedding model returned the wrong number of vectors')
    part.forEach(([key], j) => appendJsonl(f.embeddings, { k: key, m: model, v: encodeVector(vectors[j]) }))
    done += part.length
    const perText = (now() - t0) / done
    if ((i / batch) % 10 === 0 || done === list.length) log(`  [${done}/${list.length}] ${(perText / 1000).toFixed(2)} s per text, about ${duration(perText * (list.length - done))} left`)
  }
  return { done, remaining: list.length - done, msPerText: done ? (now() - t0) / done : null }
}

/** An embedder over Ollama's /api/embed. numGpu 0 keeps it on the CPU, so it never takes the chat model's place on the card. */
export function ollamaEmbedder({ ollamaUrl, model, numGpu = 0, keepAlive = '30m', doFetch = fetch, timeoutMs = 120_000 }) {
  return async (texts) => {
    const r = await doFetch(`${ollamaUrl}/api/embed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      signal: AbortSignal.timeout(timeoutMs),
      body: JSON.stringify({ model, input: texts, truncate: true, keep_alive: keepAlive, ...(numGpu === null ? {} : { options: { num_gpu: numGpu } }) }),
    })
    if (!r.ok) throw new Error(`Ollama answered ${r.status}: ${(await r.text().catch(() => '')).slice(0, 200)}`)
    const body = await r.json()
    return body.embeddings ?? []
  }
}
