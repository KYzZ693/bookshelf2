// Unit tests for scripts/load-search-names.mjs, on the fixtures in scripts/fixtures. Run: npm run test:search
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { LONG_VOWEL_SOURCE, formatReport, insertSql, longVowelSpellings, planNames, rollbackSql, searchNorm } from './load-search-names.mjs'
import { searchNorm as appSearchNorm } from '../src/lib/searchText.ts'

const here = import.meta.dirname
const names = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'search-names.fixture.json'), 'utf8'))
const series = JSON.parse(fs.readFileSync(path.join(here, 'fixtures', 'search-names.series.fixture.json'), 'utf8'))
const of = (rows, ref) => rows.filter((r) => r.series_ref === ref).map((r) => r.name)

test('the loader and the app normalise names the same way', () => {
  for (const s of ['Yūsha no Tōkyō', 'Otonari no Tenshi-sama', 'Re:Zero', "Hero's, Tokyo!", '転生・スライム','ＡＢＣ　ｄｅｆ', 'ｶﾞﾝﾀﾞﾑ', '薬屋のひとりごと', 'ร้านขายยา', 'Ôoku']) assert.equal(searchNorm(s), appSearchNorm(s))
})

test('longVowelSpellings: the spellings people type from kana', () => {
  assert.deepEqual(longVowelSpellings('Yūsha'), ['Yuusha'])
  assert.deepEqual(longVowelSpellings('Yûsha'), ['Yuusha'])
  assert.deepEqual(longVowelSpellings('Tōkyō'), ['Toukyou', 'Tookyoo'])
  assert.deepEqual(longVowelSpellings('Ōkami to Kōshinryō'), ['Oukami to Koushinryou', 'Ookami to Kooshinryoo'])
  assert.deepEqual(longVowelSpellings('Kusuriya no Hitorigoto'), [])
})

test('planNames: what is kept, dropped and added', () => {
  const { rows, report } = planNames(names, series)
  // apothecary: the Thai name is the title; the second English name is a duplicate; the romaji is NOT
  // dropped ("kusuriyanohitorigoto" has no spaces, so it does not contain the real romaji).
  assert.deepEqual(of(rows, 'fixture:series:apothecary'), ['薬屋のひとりごと', 'Kusuriya no Hitorigoto', 'The Apothecary Diaries'])
  // hero: "HERO IN TOKYO" is inside the title; the long-vowel spellings follow their romaji name.
  assert.deepEqual(of(rows, 'fixture:series:hero'), ['Yūsha no Tōkyō', 'Yuusha no Toukyou', 'Yuusha no Tookyoo', '勇者の東京', "Hero's Tokyo"])
  assert.equal(rows.filter((r) => r.source === LONG_VOWEL_SOURCE).length, 2)
  assert.ok(rows.filter((r) => r.source === LONG_VOWEL_SOURCE).every((r) => r.lang === 'ja-Latn' && r.source_url === 'https://example.test/series/2'))

  assert.equal(report.seriesInFile, 3)
  assert.equal(report.namesInFile, 14)
  assert.equal(report.seriesMatched, 2)
  assert.equal(report.seriesWithRows, 2)
  assert.deepEqual(report.unknownRefs, [{ series_ref: 'fixture:series:gone', names: 1 }])
  assert.deepEqual(report.duplicates, [{ series_ref: 'fixture:series:apothecary', name: 'the apothecary diaries' }])
  assert.deepEqual(
    report.repeatsTitle.map((x) => [x.name, x.field]),
    [
      ['สืบคดีปริศนา หมอยาตำรับโคมแดง', 'title'],
      ['HERO IN TOKYO', 'title'],
    ],
  )
  assert.deepEqual(
    report.invalid.map((x) => x.reason),
    ['empty name', 'unknown lang "ko"', 'missing or too long source', 'source_url is not an http(s) URL'],
  )
  assert.deepEqual(report.perLang, { th: 0, en: 2, ja: 2, 'ja-Latn': 4 })
  assert.deepEqual(report.perSource, { anilist: 3, mangaupdates: 3, [LONG_VOWEL_SOURCE]: 2 })
  assert.equal(report.derived, 2)
  assert.equal(rows.length, 8)
  assert.match(formatReport({ rows, report }), /Rows to load: 8 for 2 series/)
})

test('planNames: --no-long-vowels adds nothing', () => {
  const { rows, report } = planNames(names, series, { longVowels: false })
  assert.equal(rows.length, 6)
  assert.equal(report.derived, 0)
})

test('planNames: a file without "series" is an error, an empty one is fine', () => {
  assert.throws(() => planNames({}, series))
  assert.equal(planNames({ series: {} }, series).rows.length, 0)
})

test('SQL: joined on source_ref, on conflict do nothing, quotes escaped, and a matching rollback', () => {
  const { rows } = planNames(names, series)
  const up = insertSql(rows)
  assert.match(up, /join public\.series s on s\.source_ref = v\.series_ref\non conflict do nothing;/)
  assert.ok(up.includes(`('fixture:series:hero', 'Hero''s Tokyo', 'en', 'mangaupdates', 'https://example.test/series/2')`))
  assert.ok(up.includes(`('fixture:series:hero', 'Yuusha no Toukyou', 'ja-Latn', '${LONG_VOWEL_SOURCE}', 'https://example.test/series/2')`))
  assert.ok(up.trimEnd().endsWith('commit;') && up.includes('\nbegin;\n'))
  assert.ok(!/\b(update|drop|truncate|alter)\b/i.test(up.replace(/^--.*$/gm, '')), 'nothing but inserts')
  const down = rollbackSql(rows)
  assert.match(down, /delete from public\.series_search_names n/)
  assert.ok(down.includes(`('fixture:series:hero', 'Hero''s Tokyo', 'mangaupdates')`))
  assert.equal(down.match(/^    \(/gm).length, rows.length)
  // 500 rows per statement
  const many = Array.from({ length: 1201 }, (_, i) => ({ series_ref: 'fixture:series:hero', name: `Name ${i}`, lang: 'en', source: 'test', source_url: null }))
  assert.equal(insertSql(many).match(/^insert into/gm).length, 3)
  assert.ok(insertSql(many).includes(`'Name 7', 'en', 'test', null)`))
})

test('the command line: report on the fixture and write both SQL files, with no database', () => {
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'search-names-test-'))
  try {
    const text = execFileSync(
      process.execPath,
      [
        path.join(here, 'load-search-names.mjs'),
        `--file=${path.join(here, 'fixtures', 'search-names.fixture.json')}`,
        `--series-file=${path.join(here, 'fixtures', 'search-names.series.fixture.json')}`,
        `--out-dir=${out}`,
        '--split=5',
      ],
      { encoding: 'utf8' },
    )
    assert.match(text, /Series read \(snapshot file\): 3/)
    assert.match(text, /per language: th 0, en 2, ja 2, ja-Latn 4/)
    assert.match(text, /Nothing was written to the database\./)
    assert.deepEqual(fs.readdirSync(out).sort(), ['search-names.part001.sql', 'search-names.part002.sql', 'search-names.rollback.sql', 'search-names.sql'])
    assert.equal(fs.readFileSync(path.join(out, 'search-names.sql'), 'utf8'), insertSql(planNames(names, series).rows))
  } finally {
    fs.rmSync(out, { recursive: true, force: true })
  }
})
