// Unit tests for src/lib/recentSearches.ts and src/lib/searchText.ts. Run: npm run test:search (Node 24 strips the types itself).
import test from 'node:test'
import assert from 'node:assert/strict'
import { nameMatches, normalizeQuery, queryWords, searchNorm, splitVolumeQuery, wordsMatch } from '../src/lib/searchText.ts'
import {
  EXTEND_WINDOW_MS,
  RECENT_SEARCHES_KEY,
  addRecent,
  clearRecentSearches,
  getRecentSearches,
  readRecentSearches,
  recordSearch,
  removeRecent,
  removeRecentSearch,
  resetRecentSearchesForTests,
  sanitizeRecent,
  subscribeRecentSearches,
} from '../src/lib/recentSearches.ts'

const MIN = 60_000
const qs = (list) => list.map((e) => e.q)

/** A localStorage stand-in; `broken` makes every call throw (private mode, full quota). */
function fakeStorage({ broken = false } = {}) {
  const data = new Map()
  const fail = () => {
    throw new DOMException('denied', 'QuotaExceededError')
  }
  return {
    data,
    getItem: (k) => (broken ? fail() : (data.get(k) ?? null)),
    setItem: (k, v) => (broken ? fail() : void data.set(k, String(v))),
    removeItem: (k) => (broken ? fail() : void data.delete(k)),
  }
}
function useStorage(s) {
  Object.defineProperty(globalThis, 'localStorage', { value: s, configurable: true, writable: true })
  resetRecentSearchesForTests()
}

test('normalizeQuery: NFKC, trim, collapsed whitespace, case-insensitive', () => {
  assert.equal(normalizeQuery('  Witch   Watch \t 3 '), 'witch watch 3')
  assert.equal(normalizeQuery('ＷＩＴＣＨ　ｗａｔｃｈ'), 'witch watch', 'full-width Latin and the ideographic space')
  assert.equal(normalizeQuery('ｶﾞﾝﾀﾞﾑ'), 'ガンダム', 'half-width katakana')
  assert.equal(normalizeQuery('เกิดใหม่'), 'เกิดใหม่')
})

test('searchNorm folds romaji long vowels and leaves Thai and Japanese alone', () => {
  assert.equal(searchNorm('Yūsha'), 'yusha')
  assert.equal(searchNorm('Yûsha'), 'yusha')
  assert.equal(searchNorm('ŌKAMI to Kōshinryō'), 'okami to koshinryo')
  assert.equal(searchNorm('Ｙūsha'), 'yusha')
  assert.equal(searchNorm('薬屋のひとりごと'), '薬屋のひとりごと')
  assert.equal(searchNorm('ร้านขายยา'), 'ร้านขายยา')
})

test('searchNorm reads punctuation as spaces', () => {
  assert.equal(searchNorm('Otonari no Tenshi-sama'), 'otonari no tenshi sama')
  assert.equal(searchNorm('Re:Zero kara'), 're zero kara')
  assert.equal(searchNorm(`  Hero's, "Tokyo"!  `), 'hero s tokyo')
  assert.equal(searchNorm('%_\\'), '')
  assert.equal(searchNorm('転生したら・スライム'), '転生したら スライム')
  assert.equal(searchNorm('เกิดใหม่ทั้งที (นิยาย)'), 'เกิดใหม่ทั้งที นิยาย')
})

test('queryWords: 2+ characters, no particles, and at least two of them', () => {
  assert.deepEqual(queryWords('otonari no tenshi sama'), ['otonari', 'tenshi', 'sama'])
  assert.deepEqual(queryWords('otonari'), [])
  assert.deepEqual(queryWords('no ni wa'), [])
  assert.deepEqual(queryWords('a b otonari'), [])
})

test('loosely typed romaji matches a hidden name word by word', () => {
  const long = 'Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken'
  const short = 'Otonari no Tenshi-sama'
  const hit = (name, query) => nameMatches(name, searchNorm(splitVolumeQuery(query).core))
  for (const query of ['otonari tenshi sama', 'tenshi sama otonari', 'otonari no tenshi', 'otonari tenshi sama 3', 'Otonari-Tenshi sama', 'oto ten sam']) {
    assert.equal(hit(long, query), true, `${query} / long name`)
    assert.equal(hit(short, query), true, `${query} / short name`)
  }
  assert.equal(hit('Re:Zero kara Hajimeru Isekai Seikatsu', 're zero'), true)
  assert.equal(hit('Re:Zero kara Hajimeru Isekai Seikatsu', 'zero isekai'), true)
  assert.equal(hit('Yūsha', 'yusha'), true)
  assert.equal(hit('Yuusha', 'yuusha'), true, 'the long-vowel row the loader adds for "Yūsha"')
  assert.equal(hit('Yūsha', 'yuusha'), false, 'not without that row')
  // negatives
  assert.equal(hit(long, 'otonari akuma'), false)
  assert.equal(hit(short, 'nari tenshi'), false, 'a word must start a word, not sit inside one')
  assert.equal(hit(short, 'o'), false)
  assert.equal(wordsMatch('otonari no tenshi sama', []), false)
})

test('splitVolumeQuery reads the trailing volume like search_books', () => {
  assert.deepEqual(splitVolumeQuery('Witch Watch 3'), { core: 'witch watch', volume: 3 })
  assert.deepEqual(splitVolumeQuery('kusuriya เล่ม 12'), { core: 'kusuriya', volume: 12 })
  assert.deepEqual(splitVolumeQuery('86'), { core: '86', volume: null })
  assert.deepEqual(splitVolumeQuery('9786160000000'), { core: '9786160000000', volume: null })
})

test('addRecent: newest first, text kept as typed', () => {
  let list = addRecent([], '  Witch  Watch ', 1 * MIN)
  list = addRecent(list, 'Frieren', 5 * MIN)
  assert.deepEqual(list, [{ q: 'Frieren', at: 5 * MIN }, { q: 'Witch Watch', at: 1 * MIN }])
})

test('addRecent: a query already in the list moves to the top, never twice', () => {
  let list = addRecent([], 'witch watch', 1 * MIN)
  list = addRecent(list, 'frieren', 5 * MIN)
  list = addRecent(list, 'kusuriya', 9 * MIN)
  list = addRecent(list, '  WITCH   ｗａｔｃｈ ', 13 * MIN)
  assert.deepEqual(qs(list), ['WITCH ｗａｔｃｈ', 'kusuriya', 'frieren'])
  assert.equal(list[0].at, 13 * MIN)
})

test('addRecent: at most 5 entries, the oldest drops off', () => {
  let list = []
  for (let i = 1; i <= 7; i++) list = addRecent(list, `query ${String.fromCharCode(96 + i)}`, i * 5 * MIN)
  assert.deepEqual(qs(list), ['query g', 'query f', 'query e', 'query d', 'query c'])
})

test('addRecent: a query that extends the newest entry within 60 s replaces it', () => {
  let list = addRecent([], 'frieren', 0)
  list = addRecent(list, 'wit', 10 * MIN)
  list = addRecent(list, 'Witch', 10 * MIN + 5_000)
  list = addRecent(list, 'witch watch', 10 * MIN + 20_000)
  assert.deepEqual(qs(list), ['witch watch', 'frieren'])
})

test('addRecent: no replacement after 60 s, or when it does not extend the newest entry', () => {
  let list = addRecent([], 'witch', 0)
  list = addRecent(list, 'witch watch', EXTEND_WINDOW_MS)
  assert.deepEqual(qs(list), ['witch watch', 'witch'], 'exactly 60 s later is too late')
  list = addRecent(list, 'watch', EXTEND_WINDOW_MS + 1_000)
  assert.deepEqual(qs(list), ['watch', 'witch watch', 'witch'], 'not a continuation')
  // only the newest entry can be replaced: "witch w" extends "witch", which is no longer the newest
  list = addRecent(list, 'witch w', EXTEND_WINDOW_MS + 2_000)
  assert.deepEqual(qs(list), ['witch w', 'watch', 'witch watch', 'witch'])
})

test('addRecent: replacing the newest entry also removes an older copy of the new query', () => {
  let list = addRecent([], 'witch watch', 0)
  list = addRecent(list, 'frieren', 5 * MIN)
  list = addRecent(list, 'witch', 10 * MIN)
  list = addRecent(list, 'witch watch', 10 * MIN + 3_000)
  assert.deepEqual(qs(list), ['witch watch', 'frieren'])
})

test('addRecent: queries under two characters are ignored', () => {
  const list = addRecent([], 'frieren', 0)
  assert.equal(addRecent(list, 'w', 5 * MIN), list)
  assert.equal(addRecent(list, '   ', 5 * MIN), list)
  assert.equal(addRecent(list, ' ก ', 5 * MIN), list)
  assert.deepEqual(qs(addRecent(list, 'ดบ', 5 * MIN)), ['ดบ', 'frieren'], 'two Thai characters are a query')
})

test('removeRecent compares normalised text', () => {
  const list = addRecent(addRecent([], 'Witch Watch', 0), 'frieren', 5 * MIN)
  assert.deepEqual(qs(removeRecent(list, ' witch  watch')), ['frieren'])
})

test('sanitizeRecent drops anything that is not a valid entry', () => {
  assert.deepEqual(sanitizeRecent('nope'), [])
  assert.deepEqual(sanitizeRecent({ q: 'x' }), [])
  const raw = [{ q: 'ok one', at: 1 }, null, 7, { q: 5, at: 1 }, { q: 'no time' }, { q: 'OK  ONE', at: 2 }, { q: 'a', at: 3 }, { q: 'two', at: 4 }]
  assert.deepEqual(sanitizeRecent(raw), [{ q: 'ok one', at: 1 }, { q: 'two', at: 4 }])
  assert.equal(sanitizeRecent(Array.from({ length: 9 }, (_, i) => ({ q: `query ${i}`, at: i }))).length, 5)
})

test('storage: record, read back, remove, clear', () => {
  const s = fakeStorage()
  useStorage(s)
  recordSearch('witch watch', 1 * MIN)
  recordSearch('frieren', 5 * MIN)
  assert.deepEqual(JSON.parse(s.data.get(RECENT_SEARCHES_KEY)), [{ q: 'frieren', at: 5 * MIN }, { q: 'witch watch', at: 1 * MIN }])
  resetRecentSearchesForTests()
  assert.deepEqual(qs(getRecentSearches()), ['frieren', 'witch watch'], 'a new page load reads the stored list')
  removeRecentSearch('FRIEREN')
  assert.deepEqual(qs(readRecentSearches()), ['witch watch'])
  clearRecentSearches()
  assert.equal(s.data.has(RECENT_SEARCHES_KEY), false)
  assert.deepEqual(getRecentSearches(), [])
})

test('storage: subscribers hear every change, and the snapshot is stable between changes', () => {
  useStorage(fakeStorage())
  let calls = 0
  const stop = subscribeRecentSearches(() => calls++)
  const before = getRecentSearches()
  assert.equal(getRecentSearches(), before)
  recordSearch('witch watch', 1 * MIN)
  recordSearch('w', 2 * MIN) // ignored: no change, no call
  removeRecentSearch('not there')
  assert.equal(calls, 1)
  assert.notEqual(getRecentSearches(), before)
  stop()
  recordSearch('frieren', 9 * MIN)
  assert.equal(calls, 1)
})

test('storage: corrupt JSON reads as an empty list', () => {
  const s = fakeStorage()
  s.data.set(RECENT_SEARCHES_KEY, '{not json')
  useStorage(s)
  assert.deepEqual(getRecentSearches(), [])
  recordSearch('frieren', 1 * MIN)
  assert.deepEqual(qs(readRecentSearches()), ['frieren'])
})

test('storage that throws never breaks search: the list lives in memory for the visit', () => {
  useStorage(fakeStorage({ broken: true }))
  assert.deepEqual(getRecentSearches(), [])
  assert.doesNotThrow(() => recordSearch('witch watch', 1 * MIN))
  assert.doesNotThrow(() => recordSearch('frieren', 5 * MIN))
  assert.deepEqual(qs(getRecentSearches()), ['frieren', 'witch watch'])
  assert.doesNotThrow(() => removeRecentSearch('frieren'))
  assert.doesNotThrow(() => clearRecentSearches())
  assert.deepEqual(getRecentSearches(), [])
  assert.deepEqual(readRecentSearches(), [])
})

test('no localStorage at all (or a getter that throws) is survived too', () => {
  Object.defineProperty(globalThis, 'localStorage', {
    get() {
      throw new DOMException('blocked', 'SecurityError')
    },
    configurable: true,
  })
  resetRecentSearchesForTests()
  assert.doesNotThrow(() => recordSearch('witch watch', 1 * MIN))
  assert.deepEqual(qs(getRecentSearches()), ['witch watch'])
})
