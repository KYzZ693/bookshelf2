// Tests for the file-based importer adapter (scripts/import/files.mjs): no network, no database.
//   npm run test:files
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { FileAdapterError, INTERIM, PUBLISHERS, RULES, cleanBlock, cleanLine, cleanUrl, mergeKey, normalizeFile, readDataFile, validIsbn13 } from '../../scripts/import/files.mjs'
import { GENRE_ALIASES, normalizeCredit, normalizeGenres, stripShopNotice } from '../../scripts/import/core.mjs'

let pass = 0
const failures = []
async function test(name, fn) {
  try {
    await fn()
    pass++
  } catch (e) {
    failures.push(`${name}: ${String(e.message).split(/\r?\n/).join(' ')}`)
  }
}

// ---- fixture helpers -------------------------------------------------------
const book = (n, extra = {}) => ({
  ref: `tama:${n}`, title: `Book ${n}`, volume_number: n, item_type: 'manga', edition_type: 'regular', edition_notes: null,
  cover_url: `https://img.example/${n}.jpg`, synopsis: null, price: 100, currency: 'THB', isbn: null, product_url: `https://shop.example/${n}`,
  publication_date: null, authors: [], illustrators: [], translators: [], bonus_items: [], ...extra,
})
const merch = (n, extra = {}) => ({ ref: `tama:m${n}`, title: `Merch ${n}`, merch_type: 'poster', description: null, image_url: `https://img.example/m${n}.jpg`, price: 50, currency: 'THB', product_url: null, ...extra })
const series = (n, books = [], extra = {}) => ({ ref: `tama:series:${n}`, title: `Series ${n}`, original_title: null, series_type: 'manga', genres: [], books, merchandise: [], ...extra })
const file = (list, extra = {}) => ({ publisher: 'TAMA STUDIO', key: 'tama', source: 'https://x', generated_at: '2026-12-01T00:00:00Z', summary: {}, warnings: [], series: list, ...extra })
const run = (list, opts) => normalizeFile(file(list), 'tama', { rules: {}, ...opts }) // generic rules only
const only = (r) => r.series[0].books[0]

console.log('== text and url helpers')
await test('cleanLine removes tags and entities, keeps plain "<" and "&"', () => {
  assert.deepEqual(cleanLine('  Foo &amp; <b>Bar</b>&nbsp;&#39;x&#39; '), { text: "Foo & Bar 'x'", changed: true })
  assert.deepEqual(cleanLine('a &amp;amp; b').text, 'a & b') // double encoded
  assert.deepEqual(cleanLine('1 < 2 & 3'), { text: '1 < 2 & 3', changed: false })
  assert.deepEqual(cleanLine('   '), { text: null, changed: false })
  assert.equal(cleanLine('one<br>two').text, 'one two')
})
await test('cleanBlock keeps paragraphs', () => {
  assert.equal(cleanBlock('<p>First &amp; best</p><p>Second<br/>line</p>').text, 'First & best\n\nSecond\nline')
  assert.equal(cleanBlock('a\r\n\r\n\r\n\r\nb').text, 'a\n\nb')
})
await test('validIsbn13', () => {
  assert.equal(validIsbn13('9786160636228').isbn, '9786160636228')
  assert.equal(validIsbn13('978-616-06-3622-8').isbn, '9786160636228')
  assert.equal(validIsbn13('9786160636229').reason, 'bad check digit')
  assert.equal(validIsbn13('4088820827').reason, 'not 13 digits') // ISBN-10
  assert.equal(validIsbn13('9770000000009').reason, 'not 978/979') // ISSN-style barcode
  assert.equal(validIsbn13('12345678901234').isbn, null)
  assert.equal(validIsbn13('').isbn, null)
  assert.equal(validIsbn13(null).isbn, null)
})
await test('cleanUrl', () => {
  assert.equal(cleanUrl('https://a.example/1.jpg,https://a.example/2.jpg').url, 'https://a.example/1.jpg')
  assert.deepEqual(cleanUrl('https://a.example/1.jpg, https://a.example/2.jpg').notes, ['multi'])
  assert.equal(cleanUrl('https://a.example/x,y.jpg').url, 'https://a.example/x,y.jpg') // a comma inside one URL is kept
  assert.equal(cleanUrl('https://a.example/a b.jpg').url, 'https://a.example/a%20b.jpg')
  assert.equal(cleanUrl('//a.example/1.jpg').url, 'https://a.example/1.jpg')
  assert.equal(cleanUrl('/relative/1.jpg').url, null)
  assert.deepEqual(cleanUrl('/relative/1.jpg').notes, ['invalid'])
  assert.equal(cleanUrl('javascript:alert(1)').url, null)
  assert.equal(cleanUrl('').url, null)
})

console.log('== normalisation')
await test('several cover URLs -> first URL; counted as a warning', () => {
  const r = run([series(1, [book(1, { cover_url: 'https://a.example/1.jpg,https://a.example/2.jpg' })])])
  assert.equal(only(r).cover_url, 'https://a.example/1.jpg')
  assert.equal(r.notes.cover_multi.count, 1)
  assert.ok(r.warnings.some((w) => /^\[cover_multi\] 1 ×/.test(w)))
})
await test('empty strings become null', () => {
  const r = run([series(1, [book(1, { cover_url: '', synopsis: '  ', isbn: '', edition_notes: '', publication_date: '', product_url: '' })], { original_title: '' })])
  const b = only(r)
  for (const k of ['cover_url', 'synopsis', 'isbn', 'edition_notes', 'publication_date', 'product_url']) assert.equal(b[k], null, k)
  assert.equal(r.series[0].original_title, null)
  assert.ok(r.notes.empty_to_null.count >= 5)
})
await test('ISBN kept only when valid ISBN-13, else null', () => {
  const isbns = ['9786160636228', '978-4-08-882082-8', '9786160636229', '4088820827', '9770000000009', 'ABC']
  const r = run([series(1, isbns.map((isbn, i) => book(i + 1, { isbn })))])
  assert.deepEqual(r.series[0].books.map((b) => b.isbn), ['9786160636228', '9784088820828', null, null, null, null])
  assert.equal(r.notes.isbn_dropped.count, 4)
  assert.equal(r.notes.isbn_dashes.count, 1)
})
await test('HTML tags and entities are removed from titles, synopsis, credits, bonus items, merchandise', () => {
  const r = run([
    series(1, [book(1, { title: 'Tom &amp; Jerry <i>vol</i> 1', synopsis: '<p>A &quot;story&quot; of a moon</p><p>Part two of it</p>', authors: ['Foo &#39;Co&#39;', 'Foo &#39;Co&#39;'], bonus_items: ['<b>Postcard</b>'] })], {
      title: 'Series &lt;1&gt;', merchandise: [merch(1, { title: 'Poster &amp; more', description: '<div>Nice<br>poster</div>' })],
    }),
  ])
  const b = only(r)
  assert.equal(b.title, 'Tom & Jerry vol 1')
  assert.equal(b.synopsis, 'A "story" of a moon' + String.fromCharCode(10, 10) + 'Part two of it')
  assert.deepEqual(b.authors, ["Foo 'Co'"]) // entity decoded, duplicate removed
  assert.deepEqual(b.bonus_items, ['Postcard'])
  assert.equal(r.series[0].title, 'Series <1>')
  assert.equal(r.series[0].merchandise[0].title, 'Poster & more')
  assert.equal(r.series[0].merchandise[0].description, 'Nice\nposter')
})
await test('duplicate refs are dropped and counted (books, merchandise, series)', () => {
  const r = run([
    series(1, [book(1), book(1, { title: 'Again' }), book(2)], { merchandise: [merch(1), merch(1, { title: 'Dup' })] }),
    series(1, [book(3)]), // same series ref again
    series(2, [book(2)]), // book ref used in another series
  ])
  assert.deepEqual(r.series.map((s) => s.ref), ['tama:series:1'])
  assert.deepEqual(r.series[0].books.map((b) => b.title), ['Book 1', 'Book 2'])
  assert.equal(r.series[0].merchandise.length, 1)
  assert.equal(r.skipped['duplicate book ref'], 2)
  assert.equal(r.skipped['duplicate merchandise ref'], 1)
  assert.equal(r.skipped['duplicate series ref (series)'], 1)
  assert.equal(r.skipped['duplicate series ref (its books)'], 1)
  assert.deepEqual(r.skippedRefs['duplicate book ref'], ['tama:1', 'tama:2'])
})
await test('refs must exist and carry the publisher key prefix', () => {
  const r = run([series(1, [book(1), book(2, { ref: 'other:2' }), book(3, { ref: '' }), book(4, { ref: undefined }), { ...book(5), title: '  ' }])])
  assert.deepEqual(r.series[0].books.map((b) => b.ref), ['tama:1'])
  assert.equal(r.skipped['book ref missing or without "tama:" prefix'], 3)
  assert.equal(r.skipped['book without a title'], 1)
  const r2 = run([{ ...series(1, [book(1)]), ref: 'nope' }, { ...series(2, [book(2)]), title: '' }])
  assert.equal(r2.series.length, 0)
  assert.equal(r2.skipped['series without a title (series)'], 1)
})
await test('unknown enum values become "other" instead of failing the import batch', () => {
  const r = run([series(1, [book(1, { item_type: 'comic', edition_type: 'deluxe' }), book(2, { item_type: null })], { series_type: 'webtoon', merchandise: [merch(1, { merch_type: 'mug' })] })])
  assert.equal(r.series[0].series_type, 'other')
  assert.deepEqual(r.series[0].books.map((b) => [b.item_type, b.edition_type]), [['other', 'other'], ['other', 'regular']])
  assert.equal(r.series[0].merchandise[0].merch_type, 'other')
  assert.equal(r.notes.type_unknown.count, 4)
  assert.equal(r.notes.type_missing.count, 1)
})
await test('numbers: volume, price, currency, date', () => {
  const r = run([series(1, [
    book(1, { volume_number: '3' }), book(2, { volume_number: 5.25 }), book(3, { volume_number: 'ii' }), book(4, { volume_number: -1 }),
    book(5, { price: 0 }), book(6, { price: '129.5' }), book(7, { price: -3 }), book(8, { currency: 'baht' }), book(9, { currency: 'thb' }),
    book(10, { publication_date: '2026-02-30' }), book(11, { publication_date: '2026-11-25' }), book(12, { publication_date: '25/11/2026' }),
  ])])
  const b = r.series[0].books
  assert.deepEqual([b[0].volume_number, b[1].volume_number, b[2].volume_number, b[3].volume_number], [3, 5.3, null, null])
  assert.deepEqual([b[4].price, b[5].price, b[6].price], [null, 129.5, null])
  assert.deepEqual([b[7].currency, b[8].currency], ['THB', 'THB'])
  assert.deepEqual([b[9].publication_date, b[10].publication_date, b[11].publication_date], [null, '2026-11-25', null])
  assert.equal(r.notes.price_zero.count, 1)
})
await test('URL that the database would reject never reaches it', () => {
  const r = run([series(1, [book(1, { cover_url: 'https://a.example/a b.jpg', product_url: 'not a url' })])])
  assert.equal(only(r).cover_url, 'https://a.example/a%20b.jpg')
  assert.equal(only(r).product_url, null)
})
await test('over-long text is reported, 31 bonus items are capped', () => {
  const r = run([series(1, [book(1, { synopsis: 'x'.repeat(20001), bonus_items: Array.from({ length: 31 }, (_, i) => `item ${i}`) })])])
  assert.equal(r.notes.text_long.count, 1)
  assert.equal(only(r).bonus_items.length, 30)
  assert.equal(only(r).synopsis.length, 20001) // not cut here: import_catalog cuts it, the warning says so
})
await test('series without rows left is dropped; --types filters, "other" is always kept', () => {
  const list = [series(1, [book(1)], { merchandise: [merch(1)] }), series(2, [book(2, { item_type: 'light_novel' })], { series_type: 'light_novel' }), series(3, [book(3, { item_type: 'other' })], { series_type: 'other' }), series(4, [], {})]
  const r = run(list, { types: ['manga'] })
  assert.deepEqual(r.series.map((s) => s.ref), ['tama:series:1', 'tama:series:3'])
  assert.equal(r.series[0].merchandise.length, 0)
  assert.equal(r.skipped['type light_novel not selected'], 1)
  assert.equal(r.skipped['type merchandise not selected'], 1)
  assert.equal(r.skipped['series left without books or merchandise'], 2) // series 2 (filtered) and 4 (empty)
})

console.log('== cross checks (rows are kept)')
await test('same volume as regular + special (Hologram variant) and print + e-book is NOT a clash', () => {
  const r = run([series(1, [
    book(1, { ref: 'tama:1', volume_number: 1 }),
    book(2, { ref: 'tama:1h', volume_number: 1, edition_type: 'special', edition_notes: 'Hologram' }),
    book(3, { ref: 'tama:1s', volume_number: 1, edition_type: 'special', edition_notes: 'Hologram' }), // same edition AND notes as tama:1h: clash
    book(6, { ref: 'tama:1x', volume_number: 1, edition_type: 'special', edition_notes: 'Special' }), // a different special: fine
    book(4, { ref: 'tama:2', volume_number: 2 }),
    book(5, { ref: 'tama:2e', volume_number: 2, edition_type: 'other', edition_notes: 'e-book' }),
  ])])
  assert.equal(r.series[0].books.length, 6)
  assert.deepEqual(r.pairs.volume_dupe, [['tama:1h', 'tama:1s']])
  assert.equal(r.notes.volume_dupe.count, 1)
})
await test('same ISBN on one volume is reported; on different volumes it is removed; titles clash only across types', () => {
  const r = run([
    series(1, [book(1, { isbn: '9786160636228' }), book(2, { ref: 'tama:2x', volume_number: 1, edition_type: 'special', isbn: '9786160636228' }), book(3, { isbn: '9784088820828' }), book(4, { isbn: '9784088820828' })], { title: 'Same' }),
    series(2, [book(5)], { title: 'Same', series_type: 'light_novel' }),
  ])
  assert.equal(r.series.length, 2)
  assert.deepEqual(r.pairs.isbn_shared, [['tama:1', 'tama:2x']]) // same volume (regular + special): kept
  assert.deepEqual(r.series[0].books.map((b) => b.isbn), ['9786160636228', '9786160636228', null, null]) // volumes 3 and 4: both nulled
  assert.equal(r.notes.isbn_shared_nulled.count, 2)
  assert.equal(r.pairs.series_title_types[0].length, 2)
  assert.equal(r.skipped && Object.keys(r.skipped).length, 0)
})
await test('scraper warnings are carried over with a [scraper] tag', () => {
  const r = normalizeFile(file([series(1, [book(1)])], { warnings: ['cover too small: tama:1'] }), 'tama')
  assert.ok(r.warnings.includes('[scraper] cover too small: tama:1'))
})

console.log('== publisher rules')
await test('rules table: dropBook / dropMerch / fixBook hooks work', () => {
  const rules = { tama: { dropBook: (b) => (b.volume_number === 2 ? 'volume 2 banned' : null), dropMerch: () => 'no merch', fixBook: (b) => (b.volume_number === 3 ? ((b.title += '!'), 'bang') : null) } }
  const r = normalizeFile(file([series(1, [book(1), book(2), book(3)], { merchandise: [merch(1)] })]), 'tama', { rules })
  assert.deepEqual(r.series[0].books.map((b) => b.title), ['Book 1', 'Book 3!'])
  assert.equal(r.skipped['volume 2 banned'], 1)
  assert.equal(r.skipped['no merch'], 1)
  assert.equal(r.notes.bang.count, 1)
})

console.log('== generic review rules (all files)')
// fixture builder for any publisher key: refs get the key prefix
const mk = (key) => {
  const p = (r) => `${key}:${r}`
  const b = (r, extra = {}) => ({ ...book(1), ref: p(r), title: `Book ${r}`, cover_url: `https://img.example/${key}/${r}.jpg`, product_url: `https://shop.example/${key}/${r}`, ...extra })
  const m = (r, extra = {}) => ({ ...merch(1), ref: p(r), title: `Merch ${r}`, ...extra })
  const s = (r, books = [], extra = {}) => ({ ref: p(`series:${r}`), title: `Series ${r}`, original_title: null, series_type: 'manga', genres: [], books, merchandise: [], ...extra })
  const run = (list, opts = {}) => normalizeFile({ publisher: PUBLISHERS[key], key, source: 'https://x', series: list, warnings: opts.warnings ?? [] }, key, opts)
  return { b, m, s, run }
}
await test('entities: hearts, alpha, theta, Uuml (case-sensitive) are decoded in titles, notes, synopsis and credits', () => {
  const { b, s, run } = mk('zenshu')
  const r = run([s('1', [b('1', { title: 'Love &hearts; &alpha;&theta;', edition_notes: 'M&Uuml;ller', synopsis: 'A synopsis with &hearts; and &uuml;ber long text', authors: ['K&Uuml;hn'] })])])
  const x = r.series[0].books[0]
  assert.equal(x.title, 'Love ♥ αθ')
  assert.equal(x.edition_notes, 'MÜller')
  assert.match(x.synopsis, /♥ and über/)
  assert.deepEqual(x.authors, ['KÜhn'])
})
await test('short synopsis (under 20 characters, "ทดลองอ่าน", ".") becomes null', () => {
  const { b, s, run } = mk('amarin')
  const r = run([s('1', [b('1', { synopsis: 'ทดลองอ่าน' }), b('2', { synopsis: '.' }), b('3', { synopsis: 'ส' }), b('4', { synopsis: 'A synopsis that is long enough' })])])
  assert.deepEqual(r.series[0].books.map((x) => x.synopsis), [null, null, null, 'A synopsis that is long enough'])
  assert.equal(r.notes.synopsis_short.count, 3)
})
await test('junk credits are dropped, [TH] is stripped', () => {
  const { b, s, run } = mk('dex')
  const r = run([s('1', [b('1', { authors: ['Real Name', 'x'.repeat(41), 'พูดว่า “ไม่นะ”', 'เรื่องราวของเด็ก', 'ยกย่องผู้กล้า', 'ว้าว!', '[TH] Somchai'], translators: ['[TH]Ploy'] })])])
  assert.deepEqual(r.series[0].books[0].authors, ['Real Name', 'Somchai'])
  assert.deepEqual(r.series[0].books[0].translators, ['Ploy'])
  assert.equal(r.notes.credit_junk.count, 5)
  assert.equal(r.notes.credit_tag.count, 2)
})
await test('series merge: key ignores spaces, punctuation, tone marks and set words; Citrus / Citrus+ and different types stay apart', () => {
  assert.equal(mergeKey('Re: Monster (ยังไม่จบ)'), mergeKey('Re:Monster'))
  assert.equal(mergeKey('แอนโทโลจี้'), mergeKey('แอนโทโลจี'))
  assert.equal(mergeKey('ชุด (6 เล่มจบ)'), mergeKey('ชุด'))
  assert.equal(mergeKey('ชุด เล่ม 1-3'), mergeKey('ชุด'))
  assert.notEqual(mergeKey('Citrus+'), mergeKey('Citrus'))
  const { b, s, run } = mk('zenshu')
  const r = run([
    s('a', [b('1', { volume_number: 1 }), b('2', { volume_number: 2 })], { title: 'Foo Bar', genres: ['Romance'] }),
    s('b', [b('3', { volume_number: 3 })], { title: 'Foo  Bar (ยังไม่จบ)', genres: ['Drama'] }),
    s('c', [b('4')], { title: 'Foo Bar', series_type: 'novel' }), // other type: separate
    s('d', [b('5')], { title: 'Citrus' }),
    s('e', [b('6')], { title: 'Citrus+' }),
  ], { rules: {} })
  assert.deepEqual(r.series.map((x) => x.ref), ['zenshu:series:a', 'zenshu:series:c', 'zenshu:series:d', 'zenshu:series:e'])
  assert.deepEqual(r.series[0].books.map((x) => x.volume_number), [1, 2, 3])
  assert.deepEqual(r.series[0].genres, ['Romance', 'Drama'])
  assert.equal(r.series[0].title, 'Foo Bar')
  assert.deepEqual(r.notes.series_merged.refs, ['zenshu:series:b->zenshu:series:a'])
})
await test('cover overrides (ref -> url) win over the shop picture and over rules that null a cover; bad URLs are ignored', () => {
  const { b, s, run } = mk('zenshu')
  const list = () => [s('1', [b('1'), b('2'), b('3')])]
  const r = run(list(), { rules: {}, covers: { 'zenshu:1': 'https://covers.example/1.jpg', 'zenshu:2': 'not a url', 'other:9': 'https://covers.example/9.jpg' } })
  assert.deepEqual(r.series[0].books.map((x) => x.cover_url), ['https://covers.example/1.jpg', 'https://img.example/zenshu/2.jpg', 'https://img.example/zenshu/3.jpg'])
  assert.equal(r.notes.cover_override.count, 1)
  // zenshu nulls flagged template covers, the override puts a real one back
  const z = run(list(), { warnings: ['no flat front cover on the page; best image is a 500x500 watermarked template (find the cover elsewhere): zenshu:1 Book 1', 'no flat front cover on the page; best image is a 900x900 watermarked template (find the cover elsewhere): zenshu:2 Book 2'], covers: { 'zenshu:2': 'https://covers.example/2.jpg' } })
  assert.deepEqual(z.series[0].books.map((x) => x.cover_url), [null, 'https://covers.example/2.jpg', 'https://img.example/zenshu/3.jpg'])
})

console.log('== per-publisher review rules')
await test('amarin: pre-order + premium is a special edition, tags move out of titles, free premiums and Imprint genres go', () => {
  const { b, m, s, run } = mk('amarin')
  const r = run([s('1', [
    b('1', { title: '(pre-order) S.C.I. เล่ม 4 + พรีเมียม', volume_number: 4, edition_notes: 'Premium bonus' }),
    b('2', { title: 'S.C.I. เล่ม 4', volume_number: 4 }),
    b('3', { title: 'ฝ่ากฎ เล่ม 3 (เล่มจบ) ฉ.ปรับปรุง', volume_number: 3 }),
    b('4', { title: '{pre-order} Foo (พิมพ์ซ้ำแล้ว) (ฉ.เปลี่ยนปก)', volume_number: 1 }),
  ], { genres: ['Imprint: ROSE', "Boys' Love", 'Imprint: ปริซึม'], merchandise: [m('m1', { price: 0, merch_type: 'poster' }), m('m2', { title: 'ของแถม Premium', price: 50 }), m('m3', { price: 120 })] })])
  const x = r.series[0].books
  assert.deepEqual([x[0].title, x[0].edition_type, x[0].edition_notes], ['S.C.I. เล่ม 4 + พรีเมียม', 'special', 'พรีเมียม'])
  assert.deepEqual([x[1].edition_type, r.pairs.volume_dupe], ['regular', undefined]) // v4 regular + special: no clash
  assert.deepEqual([x[2].title, x[2].edition_notes], ['ฝ่ากฎ เล่ม 3 (เล่มจบ)', 'ฉ.ปรับปรุง'])
  assert.deepEqual([x[3].title, x[3].edition_notes], ['Foo', 'ฉ.เปลี่ยนปก'])
  assert.deepEqual(r.series[0].genres, ["Boys' Love"])
  assert.deepEqual(r.series[0].merchandise.map((y) => y.ref), ['amarin:m3'])
  assert.equal(r.skipped['free premium (price 0 / ของแถม), not a product'], 2)
})
await test('bitomo: unnumbered "(จบ)" one-shot is volume 1', () => {
  const { b, s, run } = mk('bitomo')
  const r = run([s('1', [b('1', { title: 'คิริโกะ (จบ)', volume_number: null }), b('2', { title: 'Other', volume_number: null })])])
  assert.deepEqual(r.series[0].books.map((x) => x.volume_number), [1, null])
})
await test('burapat: discount packs are dropped (series left empty too), title prefixes and % suffixes are removed', () => {
  const { b, s, run } = mk('burapat')
  const r = run([
    s('1', [b('1', { title: 'หนังสือการ์ตูน ขุนพล เล่ม 1' }), b('2', { title: 'ชุดหนังสือการ์ตูน ขุนพล เล่ม 2 ( ลด30% )' })]),
    s('2', [b('3', { title: 'ยอดกุ๊ก แพ็คชุด 6 เล่มจบ ลด30%', edition_type: 'boxset' })]),
  ])
  assert.deepEqual(r.series.map((x) => x.ref), ['burapat:series:1'])
  assert.deepEqual(r.series[0].books.map((x) => x.title), ['ขุนพล เล่ม 1', 'ขุนพล เล่ม 2'])
  assert.equal(r.skipped['discount pack (แพ็คชุด ... ลด%), a re-bundle of single volumes'], 1)
  assert.equal(r.skipped['series left without books or merchandise'], 1)
})
await test('dex: foreign goods / empty box / handbook dropped, bundles are special, spin-off split, duplicate listing dropped', () => {
  const { b, m, s, run } = mk('dex')
  const r = run([
    s('op', [], { title: 'One Piece', merchandise: [m('m1')] }),
    s('box', [b('9')], { title: 'Box Set หนังสือการ์ตูนซัทสึกิ สำหรับเล่ม 1-9' }),
    s('hb', [b('8')], { title: 'Handbook of มือใหม่หัดเล่นกันพลา', series_type: 'artbook' }),
    s('ult', [b('4479', { title: 'อุลตร้าแมน เล่ม 7 + ฟิกเกอร์', volume_number: 7 }), b('5143:7', { title: 'อุลตร้าแมน เล่ม 7', volume_number: 7 })], { title: 'อุลตร้าแมน' }),
    s('run', [b('4130', { title: 'เราจะหนีตามกัน เล่ม 3 ฉบับการ์ตูน + Box Set สำหรับบรรจุ เล่ม 1-3', edition_type: 'boxset', volume_number: null }), b('4453', { title: 'เราจะหนีตามกัน เล่ม 3 (เล่มจบ)', volume_number: 3 })], { title: 'เราจะหนีตามกัน' }),
    s('yk', [b('15875:3', { volume_number: 3, price: 120 }), b('17701:3', { volume_number: 3, price: 120 }), b('17701:2', { volume_number: 2, price: 120 })], { title: 'แยงกี้' }),
    s('spin', [b('4193', { title: 'เกิดชาตินี้พี่ต้องเทพ เล่ม 19', volume_number: 19 }), b('4194', { title: 'เกิดชาตินี้พี่ต้องเทพ ภาค จอมเวทผู้ตรอมตรม เล่ม 1', volume_number: 1 })], { title: 'เกิดชาตินี้พี่ต้องเทพ' }),
    s('set', [b('14355', { title: '(เซ็ตพิเศษ) แปลใจในฝ่ามือ เล่ม 3', volume_number: 3 })], { title: 'แปลใจในฝ่ามือ (เซ็ตพิเศษ)' }),
    s('set2', [b('4825:3', { volume_number: 3 })], { title: 'แปลใจในฝ่ามือ' }),
  ])
  assert.deepEqual(r.series.map((x) => x.ref).filter((x) => /series:(op|box|hb)$/.test(x)), [])
  const by = Object.fromEntries(r.series.flatMap((x) => x.books).map((x) => [x.ref, x]))
  assert.deepEqual([by['dex:4479'].edition_type, by['dex:4479'].edition_notes], ['special', '+ ฟิกเกอร์'])
  assert.deepEqual([by['dex:4130'].edition_type, by['dex:4130'].edition_notes, by['dex:4130'].volume_number], ['special', '+ Box Set', 3])
  assert.equal(by['dex:17701:3'], undefined)
  assert.ok(by['dex:15875:3'] && by['dex:17701:2'])
  const spin = r.series.find((x) => x.title === 'เกิดชาตินี้พี่ต้องเทพ ภาค จอมเวทผู้ตรอมตรม')
  assert.deepEqual(spin.books.map((x) => x.ref), ['dex:4194'])
  assert.equal(r.series.find((x) => x.ref === 'dex:series:spin').books.length, 1)
  assert.deepEqual([by['dex:14355'].edition_type, by['dex:14355'].edition_notes], ['special', 'เซ็ตพิเศษ']) // merged into "แปลใจในฝ่ามือ"
  assert.equal(r.series.filter((x) => /^แปลใจในฝ่ามือ/.test(x.title)).length, 1)
  assert.equal(r.pairs.volume_dupe, undefined)
})
await test('firstpagepro: Blue Archive sets merge into one series; (ฟรีโปสการ์ด) is special only next to a regular volume', () => {
  const { b, s, run } = mk('firstpagepro')
  const r = run([
    s('a', [b('1043', { title: 'ARTBOOK Blue Archive Official Artworks', item_type: 'artbook', volume_number: null })], { title: 'ARTBOOK Blue Archive Official Artworks', series_type: 'artbook' }),
    s('b', [b('947', { title: 'LIMITED SET A Blue Achive Official Artworks', edition_type: 'limited', item_type: 'artbook', volume_number: null })], { title: 'SET A Blue Achive Official Artworks', series_type: 'artbook' }),
    s('c', [b('950', { title: 'LIMITED COMPLETE SET Blue Achive Official Artworks', edition_type: 'limited', item_type: 'artbook', volume_number: null })], { title: 'COMPLETE SET Blue Achive Official Artworks', series_type: 'artbook' }),
    s('pc', [b('1020', { title: 'นางเอก เล่ม 05', volume_number: 5 }), b('1021', { title: 'นางเอก เล่ม 05 (ฟรีโปสการ์ด)', volume_number: 5 }), b('920', { title: 'นางเอก เล่ม 04 (ฟรีโปสการ์ด)', volume_number: 4 })], { title: 'นางเอก' }),
  ])
  const art = r.series.find((x) => x.title === 'Blue Archive Official Artworks')
  assert.deepEqual(art.books.map((x) => [x.ref, x.edition_notes]), [['firstpagepro:1043', null], ['firstpagepro:947', 'SET A'], ['firstpagepro:950', 'COMPLETE SET']])
  const pc = r.series.find((x) => x.title === 'นางเอก').books
  assert.deepEqual(pc.map((x) => [x.ref, x.edition_type, x.edition_notes]), [['firstpagepro:1020', 'regular', null], ['firstpagepro:1021', 'special', 'ฟรีโปสการ์ด'], ['firstpagepro:920', 'regular', null]])
})
await test('giftbook: boxset only for a box / volume combination, price variants told apart, Iruma part series merged, poster covers nulled', () => {
  const { b, s, run } = mk('giftbook')
  const r = run([
    s('g', [
      b('290', { title: 'รวมพล เล่ม 5', volume_number: 5, edition_type: 'boxset' }),
      b('209', { title: 'รวมพล เล่ม3+4', volume_number: null, edition_type: 'boxset', edition_notes: 'เล่ม 3-4' }),
      b('269', { title: 'อิรุมะ ภาค if mafia 4', volume_number: 4, edition_type: 'boxset', edition_notes: 'ปกพิเศษ+booklet' }),
      b('300', { title: 'ผู้ดูแล 2', volume_number: 2, edition_type: 'special', edition_notes: 'ปกพิเศษ', price: 330 }),
      b('301', { title: 'ผู้ดูแล 2', volume_number: 2, edition_type: 'special', edition_notes: 'ปกพิเศษ', price: 1380 }),
      b('302', { title: 'ผู้ดูแล 3', volume_number: 3, price: 330 }),
      b('303', { title: 'ผู้ดูแล 3', volume_number: 3, price: 430 }),
    ], { title: 'รวมพล' }),
    s('i1', [b('1', { volume_number: 1 }), b('2', { volume_number: 2 })], { title: 'อิรุมะคุง ผจญในแดนปีศาจ!' }),
    s('i2', [b('10', { volume_number: 6 })], { title: 'อิรุมะคุง ผจญในแดนปิศาจ' }),
    s('m1', [b('226', { volume_number: null })], { title: 'อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia1' }),
    s('m4', [b('256', { volume_number: 4 })], { title: 'อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia' }),
    s('k', [b('227', { volume_number: null })], { title: 'อิรุมะคุง ผจญในแดนปิศาจ ภาค kalego gaiden1' }),
  ], { warnings: ['no flat portrait cover found, using first image: giftbook:302 ผู้ดูแล 3'] })
  const by = Object.fromEntries(r.series.flatMap((x) => x.books).map((x) => [x.ref, x]))
  assert.deepEqual([by['giftbook:290'].edition_type, by['giftbook:209'].edition_type, by['giftbook:269'].edition_type], ['regular', 'boxset', 'special'])
  assert.deepEqual([by['giftbook:300'].edition_notes, by['giftbook:301'].edition_notes], ['ปกพิเศษ', 'ปกพิเศษ ชุดราคา 1380'])
  assert.deepEqual([by['giftbook:303'].edition_type, by['giftbook:303'].edition_notes], ['special', 'ชุดราคา 430'])
  assert.equal(by['giftbook:302'].cover_url, null)
  assert.ok(by['giftbook:303'].cover_url)
  const irumas = r.series.filter((x) => /^อิรุมะคุง/.test(x.title)).map((x) => [x.title, x.books.map((y) => y.volume_number)])
  assert.deepEqual(irumas, [['อิรุมะคุง ผจญในแดนปีศาจ!', [1, 2, 6]], ['อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia', [1, 4]], ['อิรุมะคุง ผจญในแดนปิศาจ ภาค kalego gaiden', [1]]])
})
await test('hongsamut: only print rows are kept; empty series and Thai-original / academic genres go', () => {
  const { b, s, run } = mk('hongsamut')
  const r = run([
    s('1', [b('1', { edition_notes: null }), b('2', { edition_notes: 'e-book', edition_type: 'other' }), b('3', { edition_notes: 'episode (digital chapter)', edition_type: 'other' })], { series_type: 'novel' }),
    s('2', [b('4', { edition_notes: 'e-book', edition_type: 'other' })], { series_type: 'novel' }),
    s('3', [b('5')], { series_type: 'novel', genres: ['วรรณกรรมไทย'] }),
    s('4', [b('6')], { series_type: 'novel', genres: ['วิชาการ - ความรู้'] }),
  ])
  assert.deepEqual(r.series.map((x) => [x.ref, x.books.map((y) => y.ref)]), [['hongsamut:series:1', ['hongsamut:1']]])
  assert.equal(r.skipped['e-book row (print only)'], 2)
  assert.equal(r.skipped['digital chapter row (print only)'], 1)
  assert.equal(r.skipped['series left without books or merchandise'], 1)
})
await test('jamsai: Thai-original novels are kept, light_novel -> novel, titles / editions / merch cleaned, Percy Jackson new covers merged', () => {
  const { b, m, s, run } = mk('jamsai')
  const r = run([
    s('thai', [b('1', { item_type: 'light_novel', translators: [] })], { series_type: 'light_novel', title: 'Thai BL', genres: ["Boys' Love"] }),
    s('ln', [b('2', { item_type: 'light_novel' })], { series_type: 'light_novel', title: 'Real LN', genres: ['ไลท์โนเวล'] }),
    s('p1', [b('3', { title: 'พันสารท 1 (ฉบับปรับปรุงเนื้อหา)', volume_number: 1 })], { series_type: 'novel', title: 'พันสารท 1 (ฉบับปรับปรุงเนื้อหา)' }),
    s('p3', [b('4', { title: 'พันสารท 4 (เล่มจบ) (ฉบับปรับปรุงเนื้อหา)', volume_number: null })], { series_type: 'novel', title: 'พันสารท 4 (ฉบับปรับปรุงเนื้อหา)' }),
    s('ne', [b('5', { title: 'เดือน เล่ม 1 (New Edition)', volume_number: 1, edition_notes: 'New Edition' }), b('6', { title: 'เดือน 1', volume_number: 1 })], { series_type: 'novel', title: 'เดือน' }),
    s('pj', [b('7', { title: 'เพอร์ซีย์ กับสายฟ้า', volume_number: null })], { series_type: 'novel', title: 'เพอร์ซีย์ กับสายฟ้า' }),
    s('pjn', [b('8', { title: 'เพอร์ซีย์ กับสายฟ้า (ปกใหม่)', volume_number: null })], { series_type: 'novel', title: 'เพอร์ซีย์ กับสายฟ้า (ปกใหม่)' }),
    s('mg', [b('9', { title: 'ทรราช' })], { series_type: 'novel', title: 'ทรราช', merchandise: [m('m1', { title: 'Acrylic Bag Charm ลาย X', merch_type: 'acrylic_stand' }), m('m2', { title: 'ชุดพรีเมี่ยมทรราชหวนคืน + BOX', merch_type: 'other' }), m('m3', { title: 'Special Set แพ็กคู่ วิศวกรรณโยธา+ผ้าห่ม', merch_type: 'other' })] }),
  ])
  const types = Object.fromEntries(r.series.map((x) => [x.ref, [x.series_type, x.books[0]?.item_type]]))
  assert.deepEqual(types['jamsai:series:thai'], ['novel', 'novel']) // kept, not a light novel
  assert.deepEqual(types['jamsai:series:ln'], ['light_novel', 'light_novel']) // says ไลท์โนเวล
  const sar = r.series.find((x) => x.title === 'พันสารท')
  assert.deepEqual(sar.books.map((x) => [x.ref, x.volume_number]), [['jamsai:3', 1], ['jamsai:4', 4]])
  const ne = r.series.find((x) => x.title === 'เดือน').books
  assert.deepEqual(ne.map((x) => [x.ref, x.edition_type]), [['jamsai:5', 'other'], ['jamsai:6', 'regular']])
  const pj = r.series.filter((x) => /^เพอร์ซีย์/.test(x.title))
  assert.equal(pj.length, 1)
  assert.deepEqual(pj[0].books.map((x) => [x.ref, x.edition_type, x.edition_notes]), [['jamsai:7', 'regular', null], ['jamsai:8', 'other', 'ปกใหม่']])
  const mg = r.series.find((x) => x.title === 'ทรราช')
  assert.deepEqual(mg.merchandise.map((x) => [x.ref, x.merch_type]), [['jamsai:m1', 'keychain']])
  assert.equal(r.skipped['book bundle (the books are listed separately)'], 2)
})
await test('sataporn: Imprint genres are dropped', () => {
  const { b, s, run } = mk('sataporn')
  assert.deepEqual(run([s('1', [b('1')], { genres: ['Imprint: Deep', 'Translated Novel'] })]).series[0].genres, ['Translated Novel'])
})
await test('siaminter: Dark genre, marked copies, Special Set / discount / Buffet noise, EXE badge, repeated titles, volume 0', () => {
  const { b, m, s, run } = mk('siaminter')
  const r = run([
    s('base', [b('1', { title: 'KILL BLUE เล่ม 01', volume_number: 1 })], { title: 'KILL BLUE', genres: ['Dark', 'Action'] }),
    s('sp', [b('2', { title: 'KILL BLUE เล่ม 08 + Special Set(ปกพิเศษ)', volume_number: 8 })], { title: 'KILL BLUE + Special Set(ปกพิเศษ)', genres: ['Dark'] }),
    s('dc', [b('3', { title: 'BLACK CLOVER ลดจ', volume_number: null })], { title: 'BLACK CLOVER ลดจ' }),
    s('bc', [b('4', { title: 'BLACK CLOVER เล่ม 01', volume_number: 1 })], { title: 'BLACK CLOVER' }),
    s('bf', [b('5', { title: 'Foo เล่ม 1', volume_number: 1 })], { title: 'Foo (เข้าร่วม Buffet Manga)' }),
    s('ks', [b('6', { title: 'ดาบ (สินค้าขีดสี)' })], { title: 'ดาบ (สินค้าขีดสี)' }),
    s('nks', [b('7', { title: 'ดาบ (ไม่ขีดสี)' })], { title: 'ดาบ (ไม่ขีดสี)' }),
    s('rep', [b('8', { title: 'โทโมดาจิ เกมมิตรภาพ โทโมดาจิ เล่ม 14', volume_number: 14 }), b('9', { title: 'โทโมดาจิ เกมมิตรภาพ เล่ม 15', volume_number: 15 }), b('10', { title: 'โทโมดาจิ เกมมิตรภาพ โทโมดาจิ เล่ม 16 จบ', volume_number: 16 })], { title: 'โทโมดาจิ เกมมิตรภาพ' }),
    s('exe', [b('11', { title: 'EXEcutional เล่ม 1', volume_number: 1 })], { title: 'EXEcutional มหาสงคราม' }),
    s('badge', [], { title: 'เข็มกลัดสุ่มลาย EXE (ขนาด58x58 mm.)', merchandise: [m('m1', { merch_type: 'collectible' })] }),
    s('neo', [b('5236:0', { title: 'มืออสูร NEO เล่ม0 7', volume_number: 0 }), b('13995:0', { title: 'มหาเวทย์ เล่ม 0', volume_number: 0 })], { title: 'มืออสูร' }),
  ])
  const t = Object.fromEntries(r.series.map((x) => [x.title, x]))
  assert.deepEqual(t['KILL BLUE'].genres, ['Action'])
  assert.deepEqual(t['KILL BLUE'].books.map((x) => [x.ref, x.edition_type, x.edition_notes]), [['siaminter:1', 'regular', null], ['siaminter:2', 'special', 'Special Set (ปกพิเศษ)']])
  assert.deepEqual(t['BLACK CLOVER'].books.map((x) => x.ref), ['siaminter:4', 'siaminter:3'])
  assert.ok(t['Foo'])
  assert.equal(r.series.some((x) => /สินค้าขีดสี/.test(x.title)), false)
  assert.ok(t['ดาบ'])
  assert.deepEqual(t['โทโมดาจิ เกมมิตรภาพ'].books.map((x) => x.title), ['โทโมดาจิ เกมมิตรภาพ เล่ม 14', 'โทโมดาจิ เกมมิตรภาพ เล่ม 15', 'โทโมดาจิ เกมมิตรภาพ เล่ม 16 (จบ)'])
  assert.deepEqual(t['EXEcutional มหาสงคราม'].merchandise.map((x) => [x.ref, x.merch_type]), [['siaminter:m1', 'character_goods']])
  assert.equal(r.series.some((x) => /เข็มกลัด/.test(x.title)), false)
  assert.deepEqual(t['มืออสูร'].books.map((x) => x.volume_number), [7, 0])
  assert.equal(r.skipped['marked / remaindered copy (สินค้าขีดสี) (series)'], 1)
})
await test('tama: other -> manga, Hologram cover from the regular volume (else none), set special, unnumbered volume 1, Sleeve SET', () => {
  const { b, s, run } = mk('tama')
  const r = run([
    s('1', [
      b('10', { volume_number: 1, cover_url: 'https://img.example/regular1.jpg' }),
      b('11', { title: 'X เล่ม 1 (Hologram)', volume_number: 1, edition_type: 'special', edition_notes: 'Hologram', cover_url: 'https://img.example/poster.png' }),
      b('12', { title: 'X เล่ม 2 (Hologram)', volume_number: 2, edition_type: 'special', edition_notes: 'Hologram', cover_url: 'https://img.example/poster2.png' }),
      b('11001027733000278:4', { volume_number: 4, price: 995 }),
      b('13', { title: 'X Sleeve SET', volume_number: null, edition_type: 'boxset' }),
    ], { title: 'X Sleeve SET' }),
    s('2', [b('20', { item_type: 'other', volume_number: null }), b('21', { item_type: 'other', volume_number: null, edition_type: 'special', edition_notes: 'Hologram' })], { title: 'Y', series_type: 'other' }),
  ])
  const by = Object.fromEntries(r.series.flatMap((x) => x.books).map((x) => [x.ref, x]))
  assert.equal(by['tama:11'].cover_url, 'https://img.example/regular1.jpg')
  assert.equal(by['tama:12'].cover_url, null)
  assert.deepEqual([by['tama:11001027733000278:4'].edition_type, by['tama:11001027733000278:4'].edition_notes], ['special', 'ชุดพิเศษ'])
  assert.equal(r.series.find((x) => x.ref === 'tama:series:2').series_type, 'manga')
  assert.deepEqual([by['tama:20'].item_type, by['tama:20'].volume_number, by['tama:21'].volume_number], ['manga', 1, 1])
  assert.equal(r.series.find((x) => x.ref === 'tama:series:1').title, 'X')
})
await test('vibulkij: repackaged sets dropped, loose volumes moved, one-book series joined (volume null), tags / stock note / bonus / genres / author cleaned, back-cover photos nulled, override covers applied', () => {
  const { b, s, run } = mk('vibulkij')
  const SALE = 'vibulkij:series:c458'
  const r = run([
    s('c458', [b('6969', { title: 'ฝ่าฝูงนรกกลายพันธุ์ Rights 1-3', volume_number: null, edition_type: 'boxset' }), b('7001', { volume_number: 1 })], { title: 'ฝ่าฝูงนรกกลายพันธุ์', genres: ['การ์ตูน', 'Action', 'Vibulkij', 'MIX มิกซ์'] }),
    s('loose', [b('7062', { title: 'ฝ่าฝูงนรกกลายพันธุ์ Rights3', volume_number: null })], { title: 'ฝ่าฝูงนรกกลายพันธุ์ Rights3' }),
    s('t12f060738478', [b('5836', { volume_number: 1 })], { title: 'โตเกียว รีเวนเจอร์ FULL COLOR SHORT STORIES เล่ม 1' }),
    s('t3471586b5b4d', [b('306', { title: 'คินดะอิจิ CASE 2 ภาคจบ', volume_number: null })], { title: 'คินดะอิจิ CASE ภาคจบ' }),
    s('ted50f1a16625', [b('314', { title: 'คินดะอิจิ FILE ภาคต้น', volume_number: 2 }), b('315', { title: 'คินดะอิจิ FILE ภาคจบ', volume_number: 2 })], { title: 'คินดะอิจิ FILE 2' }),
    s('c140', [b('1', { volume_number: 1 }), b('5456', { bonus_items: ['x'.repeat(200)], authors: ['จอมโจรอัจฉริยะ TRESURED ลดจ', 'Real Author'] }), b('2', { title: 'Conan 99 เล่มเดียวจบ', volume_number: 99, edition_notes: 'Special Edition · สินค้ามีจำนวนจำกัด', publication_date: '2026-01-01' }), b('3', { edition_notes: 'สินค้ามีจำนวนจำกัด' }), b('2551'), b('4', { title: 'ABC ลดจ.' })], { title: 'จอมโจรอัจฉริยะ TRESURED ลดจ' }),
  ], { covers: { 'vibulkij:7001': 'https://img.example/vibulkij/override.jpg' } })
  const by = Object.fromEntries(r.series.flatMap((x) => x.books).map((x) => [x.ref, x]))
  assert.equal(by['vibulkij:6969'], undefined)
  assert.equal(r.skipped['range set repackaging volumes listed separately'], 1)
  const rights = r.series.find((x) => x.ref === SALE)
  assert.deepEqual(rights.books.map((x) => [x.ref, x.volume_number, x.title]), [['vibulkij:7001', 1, 'Book 7001'], ['vibulkij:7062', 3, 'ฝ่าฝูงนรกกลายพันธุ์ Rights 3']])
  assert.deepEqual(rights.genres, ['Action']) // 'MIX มิกซ์' is a label, dropped by GENRE_ALIASES
  assert.equal(by['vibulkij:7001'].cover_url, 'https://img.example/vibulkij/override.jpg')
  assert.equal(r.series.some((x) => x.ref === 'vibulkij:series:loose'), false) // emptied by the move
  const tr = r.series.find((x) => x.ref === 'vibulkij:series:t12f060738478')
  assert.deepEqual([tr.title, tr.books.length], ['โตเกียว รีเวนเจอร์ FULL COLOR SHORT STORIES', 1]) // the other volume is not in this fixture
  const file = r.series.find((x) => x.ref === 'vibulkij:series:ted50f1a16625')
  assert.equal(file.title, 'คินดะอิจิกับคดีฆาตกรรมปริศนา FILE')
  assert.deepEqual(file.books.map((x) => [x.ref, x.volume_number]), [['vibulkij:314', null], ['vibulkij:315', null]]) // ภาคต้น before ภาคจบ
  const kase = r.series.find((x) => x.ref === 'vibulkij:series:t3471586b5b4d')
  assert.deepEqual(kase.books.map((x) => x.volume_number), [null])
  const c140 = r.series.find((x) => x.ref === 'vibulkij:series:c140')
  assert.equal(c140.title, 'จอมโจรอัจฉริยะ TREASURED EDITION')
  assert.deepEqual(by['vibulkij:5456'].bonus_items, ['Boxset แบบ A และ B', 'โปสเตอร์ A3 10 แบบ'])
  assert.deepEqual(by['vibulkij:5456'].authors, ['Real Author'])
  assert.deepEqual([by['vibulkij:2'].title, by['vibulkij:2'].edition_notes, by['vibulkij:2'].publication_date], ['Conan 99', 'Special Edition', null])
  assert.equal(by['vibulkij:3'].edition_notes, null)
  assert.equal(by['vibulkij:4'].title, 'ABC')
  assert.equal(by['vibulkij:2551'].cover_url, null)
  assert.ok(r.notes.vibulkij_moved && r.notes.vibulkij_joined && r.notes.vibulkij_stock_note.count === 2)
})
await test('vibulkij: moves whose target series is missing are flagged, not lost; the real file still resolves every ref', () => {
  const { b, s, run } = mk('vibulkij')
  const r = run([s('a', [b('2500', { volume_number: null })], { title: 'ฮาฮอทฮิต' })])
  assert.equal(r.notes.vibulkij_move_missing.count > 0, true)
  assert.equal(r.series[0].books.length, 1)
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'data')
  if (!fs.existsSync(path.join(dir, 'vibulkij.json'))) return
  const real = normalizeFile(readDataFile('vibulkij'), 'vibulkij')
  assert.equal(real.notes.vibulkij_move_missing, undefined)
  assert.equal(real.notes.volume_dupe, undefined)
  assert.equal(real.notes.isbn_shared, undefined)
})
await test('bongkoch: sale prefix / condition note / promo tags / page-count tag stripped, placeholder dates nulled, cut-off synopsis rebuilt, credits rebuilt, points reward and non-fiction dropped', () => {
  const { b, s, run } = mk('bongkoch')
  const r = run([
    s('a', [
      b('1', { title: 'S50_ORANGE 1 **รบกวนเลื่อนดูสภาพหนังสือก่อนการสั่งซื้อ**', volume_number: 1, publication_date: '1970-01-01' }),
      b('2', { title: 'ORANGE 2 (สินค้ามีสติ๊กเกอร์ติดหลังปก) [ไม่ร่วมโปร]', volume_number: 2, publication_date: '2006-08-01' }),
      b('3', { title: 'ORANGE 3 [จำนวนหน้าหนาพิเศษ]', volume_number: 3, publication_date: '2020-01-01', edition_notes: null }),
      b('4', { title: 'ORANGE 4', volume_number: 4, synopsis: 'ถึงเธอที่รักในวันนี้ เรื่องราวความรัก\n<div class="tab-pane product-spec product-section"', authors: ['MAJIKO!'] }),
      b('5', { title: 'ORANGE 5', volume_number: 5, authors: ['YUKARI KAWACHI . NAMI AKIMOTO (คลิกที่ชื่อนักเขียนเพื่อดูผลงานเรื่องอื่น)'] }),
      b('6', { title: 'แลกแต้ม บีพอยท์ หมอน', price: 45678 }),
    ], { title: 'S50_ORANGE **รบกวนเลื่อนดูสภาพหนังสือ**' }),
    s('n', [b('7', { title: 'ปะฉะดะกับมะเร็ง 1' })], { title: 'ปะฉะดะกับมะเร็ง' }),
  ])
  const x = Object.fromEntries(r.series.flatMap((q) => q.books).map((q) => [q.ref, q]))
  assert.equal(r.series[0].title, 'ORANGE')
  assert.deepEqual([x['bongkoch:1'].title, x['bongkoch:1'].publication_date], ['ORANGE 1', null])
  assert.deepEqual([x['bongkoch:2'].title, x['bongkoch:2'].publication_date], ['ORANGE 2', null])
  assert.deepEqual([x['bongkoch:3'].title, x['bongkoch:3'].edition_notes, x['bongkoch:3'].publication_date], ['ORANGE 3', 'จำนวนหน้าหนาพิเศษ', '2020-01-01'])
  assert.equal(x['bongkoch:4'].synopsis, 'ถึงเธอที่รักในวันนี้ เรื่องราวความรัก')
  assert.deepEqual(x['bongkoch:4'].authors, ['MAJIKO!']) // the generic "!" junk test would drop it
  assert.deepEqual(x['bongkoch:5'].authors, ['YUKARI KAWACHI', 'NAMI AKIMOTO'])
  assert.equal(x['bongkoch:6'], undefined)
  assert.equal(r.skipped['points reward / shipping round, not a book'], 1)
  assert.equal(r.skipped['non-fiction (memoir / documentary)'], 1)
  assert.equal(r.series.some((q) => q.ref === 'bongkoch:series:n'), false)
})
await test('bongkoch: sets: every volume listed -> dropped; otherwise a boxset without volume / ISBN / cover (range in the notes); unbalanced ~ and **** removed from titles', () => {
  const { b, s, run } = mk('bongkoch')
  const set = (n, title, extra = {}) => b(n, { title, edition_type: 'boxset', volume_number: 1, isbn: '9786160636228', cover_url: 'https://img.example/3d.jpg', ...extra })
  const r = run([
    s('x', [b('1', { title: 'STAYGOLD 1', volume_number: 1 }), b('2', { title: 'STAYGOLD 2', volume_number: 2 }), b('3', { title: 'STAYGOLD 3', volume_number: 3 })], { title: 'STAYGOLD' }),
    s('px', [set('10', 'PACK SET! STAYGOLD 1-3 (จบ)')], { title: 'PACK SET! STAYGOLD 1-3 (จบ)' }),
    s('y', [b('4', { title: 'Apple 1', volume_number: 1 })], { title: 'Apple' }),
    s('py', [set('11', 'PACK SET! ชุดแปลญี่ปุ่น 8 Apple (1-5)')], { title: 'PACK SET! Apple (1-5)' }),
    s('t', [b('5', { title: 'BEYBLADE ~ภาค มังกร 1', volume_number: 1 })], { title: 'BEYBLADE ~ภาค มังกร' }),
    s('st', [b('6', { title: 'ดาวเด่น ****กอดฉัน****', volume_number: 1 })], { title: 'ดาวเด่น ****กอดฉัน****' }),
    s('ok', [b('7', { title: 'K ~Sub~ 1', volume_number: 1 })], { title: 'K ~Sub~' }),
  ])
  assert.equal(r.skipped['re-bundle of listed volumes (pack / gift set)'], 1)
  const all = Object.fromEntries(r.series.flatMap((q) => q.books).map((q) => [q.ref, q]))
  assert.equal(all['bongkoch:10'], undefined)
  const kept = all['bongkoch:11']
  assert.deepEqual([kept.edition_type, kept.volume_number, kept.isbn, kept.cover_url, kept.edition_notes], ['boxset', null, null, null, 'เล่ม 1-5'])
  assert.deepEqual(r.series.map((q) => q.title).filter((t) => /BEYBLADE|ดาวเด่น|^K/.test(t)), ['BEYBLADE ภาค มังกร', 'ดาวเด่น กอดฉัน', 'K ~Sub~'])
})
await test('bongkoch: merchandise: bundles and the S50 diary re-listing dropped, types fixed, a one-shot manga turned into a book, postcard-only series -> artbook', () => {
  const { b, m, s, run } = mk('bongkoch')
  const r = run([
    s('d', [b('1', { volume_number: 1 })], { title: 'Diary', merchandise: [m('7369', { title: 'OOสึซึกิคุง -สมุดจดกลยุทธ์-', merch_type: 'other' }), m('20761', { title: 'S50_OOสึซึกิคุง -สมุดจดกลยุทธ์-' }), m('g', { title: 'GIFT SET! X (1-3 จบ) + สมุดโน้ต' }), m('p', { title: 'PACK SET! Y สมุดบันทึก' }), m('2865', { title: 'สมุดรวมภาพ สับขั้ว', merch_type: 'other' })] }),
    s('pc', [], { title: 'POSTCARD BOOK X', series_type: 'other', merchandise: [m('3333', { title: 'POSTCARD BOOK X', merch_type: 'postcard' })] }),
    s('bag', [], { title: 'รักฉบับกระเป๋า (เล่มเดียวจบ)', series_type: 'other', merchandise: [m('1768', { title: 'รักฉบับกระเป๋า (เล่มเดียวจบ)', merch_type: 'other', description: 'A one-shot manga synopsis here', image_url: 'https://img.example/bag.jpg' })] }),
  ])
  assert.deepEqual(r.series[0].merchandise.map((x) => [x.ref, x.merch_type, x.title]), [['bongkoch:7369', 'character_goods', 'OOสึซึกิคุง -สมุดจดกลยุทธ์-'], ['bongkoch:2865', 'art_collection', 'สมุดรวมภาพ สับขั้ว']])
  assert.equal(r.skipped['S50 re-listing of bongkoch:7369 (same item twice)'], 1)
  assert.equal(r.skipped['book + premium bundle (the books are listed separately)'], 2)
  assert.equal(r.series.find((x) => x.ref === 'bongkoch:series:pc').series_type, 'artbook')
  const bag = r.series.find((x) => x.ref === 'bongkoch:series:bag')
  assert.deepEqual([bag.series_type, bag.books.length, bag.merchandise.length, bag.books[0].item_type, bag.books[0].cover_url, bag.books[0].synopsis], ['manga', 1, 0, 'manga', 'https://img.example/bag.jpg', 'A one-shot manga synopsis here'])
})
await test('bongkoch: Japanese novels with romanised authors become light_novel; BL, Chinese and Thai-original novels stay novel', () => {
  const { b, s, run } = mk('bongkoch')
  const novel = (n, authors, genres = []) => s(n, [b(n, { item_type: 'novel', authors })], { series_type: 'novel', genres })
  const r = run([novel('jp', ['Nagaru TANIGAWA']), novel('bl', ['YUU NAGIRA'], ["Boys' Love"]), novel('cn', ['เหลียนฮวา']), novel('th', ['นภาลัย ไผ่สีทอง']), novel('mix', ['Kei TSUKIMURA', 'วาสนา'])])
  const t = Object.fromEntries(r.series.map((x) => [x.ref.replace('bongkoch:series:', ''), [x.series_type, x.books[0].item_type]]))
  assert.deepEqual(t, { jp: ['light_novel', 'light_novel'], bl: ['novel', 'novel'], cn: ['novel', 'novel'], th: ['novel', 'novel'], mix: ['novel', 'novel'] })
})
await test('bongkoch: Heaven\'s Feel and "ภาค 1 / ภาค 2" are separate series; spin-offs with restarted numbering are not merged (series_merge_refused)', () => {
  const { b, s, run } = mk('bongkoch')
  const r = run([
    s('fate', [b('1', { title: 'Fate/stay night 1', volume_number: 1 }), b('2', { title: "Fate/stay night [Heaven's Feel] 1", volume_number: 1 }), b('3', { title: "Fate/stay night [Heaven's Feel] 2", volume_number: 2 })], { title: 'Fate/stay night' }),
    s('kk', [b('4', { title: 'คู่กัดวัยหวาน ภาค 1 เล่ม 1', volume_number: 1 }), b('5', { title: 'คู่กัดวัยหวาน ภาค 2 เล่ม 1', volume_number: 1 })], { title: 'คู่กัดวัยหวาน ภาค' }),
    s('m1', [b('6', { title: 'Main 1', volume_number: 1 }), b('7', { title: 'Main 2', volume_number: 2 })], { title: 'Main' }),
    s('m2', [b('8', { title: 'Main 1', volume_number: 1 })], { title: 'Main (ฉบับพิมพ์ใหม่)' }),
  ])
  const by = Object.fromEntries(r.series.map((x) => [x.title, x.books.map((q) => q.volume_number)]))
  assert.deepEqual(by['Fate/stay night'], [1])
  assert.deepEqual(by["Fate/stay night [Heaven's Feel]"], [1, 2])
  assert.deepEqual([by['คู่กัดวัยหวาน ภาค 1'], by['คู่กัดวัยหวาน ภาค 2']], [[1], [1]])
  assert.equal(r.series.filter((x) => x.title === 'Main').length, 2) // both volume 1: not merged
  assert.equal(r.notes.series_merge_refused.count, 1)
})
await test('bongkoch: same volume under different "~Subtitle~" splits into series (CHROME SHELLED REGIOS ~MISSING MAIL~); a stray plain volume goes back to its series', () => {
  const { b, s, run } = mk('bongkoch')
  const r = run([
    s('a', [b('1', { title: 'CHROME ~MISSING MAIL~ 1', volume_number: 1 }), b('2', { title: 'CHROME 1', volume_number: 1 }), b('3', { title: 'CHROME 2', volume_number: 2 })], { title: 'CHROME' }),
    s('b', [b('4', { title: 'CHROME ~MISSING MAIL~ 2', volume_number: 2 }), b('5', { title: 'CHROME ~MISSING MAIL~ 3', volume_number: 3 })], { title: 'CHROME' }),
    s('c', [b('6', { title: 'SR ~Super Real~ 1', volume_number: 1 }), b('7', { title: 'SR 24', volume_number: 24 })], { title: 'SR!!' }),
    s('d', [b('8', { title: 'SR 1', volume_number: 1 }), b('9', { title: 'SR 2', volume_number: 2 })], { title: 'SR' }),
  ])
  const by = Object.fromEntries(r.series.map((x) => [x.title, x.books.map((q) => q.volume_number)]))
  assert.deepEqual(by['CHROME'], [1, 2])
  assert.deepEqual(by['CHROME ~MISSING MAIL~'], [1, 2, 3])
  assert.deepEqual(by['SR'], [1, 2, 24])
  assert.deepEqual(by['SR ~Super Real~'], [1])
})
await test('bongkoch: duplicate listing dropped, S50 re-listing of a listed volume dropped, reprints noted, volume taken from a title, light novels typed', () => {
  const { b, s, run } = mk('bongkoch')
  const r = run([
    s('a', [b('1', { title: 'LET 1', volume_number: 1 }), b('2', { title: 'LET 1', volume_number: 1 }), b('3', { title: 'S50_LET 2', volume_number: 2 }), b('4', { title: 'LET 2', volume_number: 2, price: 120 })], { title: 'LET' }),
    s('r', [b('5', { title: 'MARS 1', volume_number: 1 }), b('6', { title: 'MARS 1 (ฉบับจัดพิมพ์ใหม่)', volume_number: 1 }), b('7', { title: 'MARS 2 (ฉบับพิมพ์ใหม่)', volume_number: 2 })], { title: 'MARS' }),
    s('v', [b('8', { title: 'V 1', volume_number: 1 }), b('9', { title: 'V เล่ม 2', volume_number: null }), b('10', { title: 'V (เล่มเดียวจบ)', volume_number: null })], { title: 'V' }),
  ])
  const by = Object.fromEntries(r.series.flatMap((x) => x.books).map((x) => [x.ref, x]))
  assert.equal(by['bongkoch:2'], undefined)
  assert.equal(by['bongkoch:3'], undefined)
  assert.equal(r.skipped['same volume listed twice (same title and price): higher product id dropped'], 1)
  assert.equal(r.skipped['sale re-listing of a volume that is also listed normally'], 1)
  assert.deepEqual([by['bongkoch:6'].edition_type, by['bongkoch:6'].edition_notes], ['other', 'ฉบับจัดพิมพ์ใหม่'])
  assert.deepEqual([by['bongkoch:7'].edition_type, by['bongkoch:7'].edition_notes], ['regular', 'ฉบับพิมพ์ใหม่'])
  assert.equal(by['bongkoch:9'].volume_number, 2)
  assert.equal(by['bongkoch:10'].volume_number, null)
})
await test('bongkoch: real file: rescrape results hold (no tags, no placeholder dates, no clashes), shared series ISBNs nulled, sets without ISBN / cover / volume', () => {
  const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'data')
  if (!fs.existsSync(path.join(dir, 'bongkoch.json'))) return
  const r = normalizeFile(readDataFile('bongkoch'), 'bongkoch')
  const bs = r.series.flatMap((x) => x.books)
  assert.equal(r.notes.volume_dupe, undefined)
  assert.equal(r.notes.series_title_dupe, undefined)
  assert.equal(r.notes.html_cleaned, undefined)
  assert.equal(bs.filter((x) => /^[A-Z]{1,3}\d{0,4}_|รบกวน/.test(x.title)).length, 0)
  assert.equal(bs.filter((x) => /<[a-z!/]|tab-pane|฿/i.test(x.synopsis ?? '')).length, 0)
  assert.equal(bs.filter((x) => x.publication_date && x.publication_date < '2000').length, 0)
  assert.equal(r.series.filter((x) => (x.title.match(/~/g) ?? []).length % 2 || /\*{2,}/.test(x.title)).length, 0)
  assert.equal(bs.filter((x) => x.edition_type === 'boxset' && (x.isbn || x.cover_url || x.volume_number != null)).length, 0)
  assert.ok(r.notes.isbn_shared_nulled.count > 6000)
  assert.equal(r.series.flatMap((x) => x.merchandise).length, 5)
  assert.equal(r.series.some((x) => x.title === "Fate/stay night [Heaven's Feel]"), true)
})
await test('zenshu: defective copies lose price / notes / cover, template covers are nulled, doubled volumes and [BOXSET] tags cleaned, ยังไม่จบ series merged', () => {
  const { b, s, run } = mk('zenshu')
  const r = run([
    s('1', [b('1', { edition_notes: 'มีตำหนิ', price: 63 }), b('2', { title: 'นคร เล่ม 1 เล่ม 1', synopsis: '[BOXSET] A long enough synopsis here' }), b('3')], { title: 'นคร' }),
    s('2', [b('4')], { title: 'นคร (ยังไม่จบ)' }),
  ], { warnings: ['no flat front cover on the page; best image is a 500x500 watermarked template (find the cover elsewhere): zenshu:3 Book 3', 'no cover image on the product page: zenshu:4 Book 4'] })
  assert.equal(r.series.length, 1)
  const x = r.series[0].books
  assert.deepEqual([x[0].edition_notes, x[0].price, x[0].cover_url], [null, null, null])
  assert.equal(x[1].title, 'นคร เล่ม 1')
  assert.equal(x[1].synopsis, 'A long enough synopsis here')
  assert.deepEqual([x[2].cover_url, x[3].cover_url, x[1].cover_url === null], [null, null, false])
})

console.log('== file validation')
await test('publisher name must match the registered one; key and shape are checked', () => {
  assert.throws(() => normalizeFile(file([], { publisher: 'Someone Else' }), 'tama'), /registered as "TAMA STUDIO"/)
  assert.throws(() => normalizeFile(file([], { key: 'dex' }), 'tama'), /does not match/)
  assert.throws(() => normalizeFile({ publisher: 'TAMA STUDIO', series: {} }, 'tama'), FileAdapterError)
  assert.throws(() => normalizeFile(null, 'tama'), FileAdapterError)
  assert.throws(() => normalizeFile(file([]), 'nope'), /No publisher is registered/)
  assert.doesNotThrow(() => normalizeFile(file([], { publisher: 'tama studio' }), 'tama')) // case-insensitive, like import_catalog
})
await test('registered publisher names are the ones the files use / the seed uses', () => {
  const seeded = ['Animag', 'Bongkoch', 'Burapat', 'DEX', 'First Page Pro', 'Gift Book', 'Luckpim', 'Phoenix Next', 'Punica', 'Siam Inter Comics', 'Vibulkij', 'Zenshu']
  for (const k of ['bongkoch', 'burapat', 'dex', 'firstpagepro', 'giftbook', 'siaminter', 'vibulkij', 'zenshu']) assert.ok(seeded.includes(PUBLISHERS[k]), k)
})
await test('missing and broken data files give a clear message', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-adapter-'))
  try {
    assert.throws(() => readDataFile('tama', dir), /tama\.json not found.*scrapers/s)
    fs.writeFileSync(path.join(dir, 'tama.json'), '{ nope')
    assert.throws(() => readDataFile('tama', dir), /not valid JSON/)
    fs.writeFileSync(path.join(dir, 'tama.json'), JSON.stringify(file([series(1, [book(1)])])))
    assert.equal(readDataFile('tama', dir).series.length, 1)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

console.log('== import normalisation (genre aliases, credits, shop notices, resold titles, range sets)')
const isbn13 = (twelve) => {
  const sum = [...twelve].reduce((n, d, i) => n + Number(d) * (i % 2 ? 3 : 1), 0)
  return twelve + String((10 - (sum % 10)) % 10)
}
await test('normalizeGenres: synonyms merged, names dropped, one source can give two genres, de-duplicated, order kept', () => {
  assert.deepEqual(normalizeGenres(['Sci-Fi', 'Fatasy', 'science fiction', 'Diary', 'Kazuhiro Fujita', 'รัก+วัยรุ่น', 'Fantasy']), ['Science Fiction', 'Fantasy', 'Slice of Life', 'Romance', 'School'])
  assert.deepEqual(normalizeGenres(['ผจญภัย + แฟนตาซี', 'shonen', 'SHOUJO', 'Lily', "Girls' Love", 'Magazine', 'How To']), ['Adventure', 'Fantasy', 'Shounen', 'Shojo', 'Yuri'])
  assert.deepEqual(normalizeGenres(['Comedy', 'Horror']), ['Comedy', 'Horror']) // canonical names pass through
  assert.deepEqual(normalizeGenres([]), [])
  assert.ok(GENRE_ALIASES instanceof Map && GENRE_ALIASES.get('sci-fi')?.[0] === 'Science Fiction' && GENRE_ALIASES.get('keN wakui'.toLowerCase()) === null)
  assert.deepEqual(GENRE_ALIASES.get('แอ็คชั่นไซไฟ'), ['Action', 'Science Fiction'])
})
await test('normalizeCredit: labels, romaji copies, joined names, numbers / ISBNs / times, 📒 and trailing work names', () => {
  assert.deepEqual(normalizeCredit('โดย : ยู คามิยะ • สึบากิ ฮิมานะ Yuu Kamiya • Tsubaki Himana'), ['ยู คามิยะ', 'สึบากิ ฮิมานะ', 'Tsubaki Himana'])
  assert.deepEqual(normalizeCredit('ซุนงิคุ นากามุระ NAKAMURA Shungiku'), ['ซุนงิคุ นากามุระ'])
  assert.deepEqual(normalizeCredit('พัคจองฮัน, อีซังมก, อีซูชาง'), ['พัคจองฮัน', 'อีซังมก', 'อีซูชาง'])
  assert.deepEqual(normalizeCredit('YU SASUGA & KEN-ICHI TACHIBANA'), ['YU SASUGA', 'KEN-ICHI TACHIBANA'])
  assert.deepEqual(normalizeCredit('Pisces 📒สำนักพิมพ์ : SQUARE ENIX'), ['Pisces'])
  assert.deepEqual(normalizeCredit('ภาพ : Kohei Horikoshi Illustrator'), ['Kohei Horikoshi'])
  assert.deepEqual(normalizeCredit('Illustration : Tite Kubo (Bleach)'), ['Tite Kubo'])
  assert.deepEqual(normalizeCredit('Hiro x Mashima 、Ueda'), ['Hiro', 'Mashima', 'Ueda'])
  for (const junk of ['10', '3', '9789749471425', '978-974-94714-2-5', '04:00', 'ํ', '', null]) assert.deepEqual(normalizeCredit(junk), [], String(junk))
  assert.deepEqual(normalizeCredit('Eiichiro Oda'), ['Eiichiro Oda']) // a plain name is unchanged
})
await test('files: genres and credits are normalised on import and counted', () => {
  const r = run([series(1, [book(1, { authors: ['โดย : ยู คามิยะ • สึบากิ ฮิมานะ Yuu Kamiya', '10', 'Eiichiro Oda'], illustrators: ['พัคจองฮัน, อีซังมก'], translators: ['04:00', 'Pisces 📒สำนักพิมพ์ : SQUARE ENIX'] })], { genres: ['Sci-Fi', 'Fatasy', 'Fantasy', 'KEN WAKUI'] })])
  const b = only(r)
  assert.deepEqual(r.series[0].genres, ['Science Fiction', 'Fantasy'])
  assert.equal(r.notes.genre_aliased.count, 1)
  assert.deepEqual(b.authors, ['ยู คามิยะ', 'สึบากิ ฮิมานะ', 'Eiichiro Oda'])
  assert.deepEqual(b.illustrators, ['พัคจองฮัน', 'อีซังมก'])
  assert.deepEqual(b.translators, ['Pisces'])
  assert.ok(r.notes.credit_normalised.count >= 3)
})
await test('files: a shop notice at the start of a synopsis is removed (and counted); a notice-only synopsis becomes null', () => {
  const notice = 'LIMITED EDITION แจ้งเปลี่ยนสินค้าชำรุด ภายใน 7 วันหลังได้รับสินค้า'
  const story = 'เรื่องราวของเด็กหนุ่มที่ออกเดินทางตามหาดาบในตำนานของอาณาจักรทางตะวันตก'
  assert.equal(stripShopNotice(`${notice}\n\n${story}`), story)
  assert.equal(stripShopNotice(`สินค้าพรีออเดอร์ ทยอยจัดส่งตั้งแต่ต้นเดือน\nเปิดพรีออเดอร์ถึง 31 ธ.ค.\n\n${story}`), story) // several notice paragraphs in a row
  assert.equal(stripShopNotice(story), story)
  assert.equal(stripShopNotice(`${story}\n\nหมายเหตุ: PRE-ORDER`), `${story}\n\nหมายเหตุ: PRE-ORDER`) // only a notice at the START
  const r = run([series(1, [book(1, { synopsis: `${notice}\n\n${story}` }), book(2, { synopsis: notice }), book(3, { synopsis: story })])])
  const [b1, b2, b3] = r.series[0].books
  assert.equal(b1.synopsis, story)
  assert.equal(b2.synopsis, null)
  assert.equal(b3.synopsis, story)
  assert.equal(r.notes.synopsis_notice_removed.count, 2)
})
await test('siaminter: books with a Phoenix Next ISBN prefix (978616599 / 978616624) are dropped; Siam\'s own ISBNs stay', () => {
  const { b, s, run } = mk('siaminter')
  const pn1 = isbn13('978616599675'), pn2 = isbn13('978616624001'), own = isbn13('978616501234')
  assert.equal(pn1, '9786165996754') // the ISBN of the resold "บ้านวิกล" in the review
  const r = run([
    s('a', [b('1', { title: 'บ้านวิกล เล่ม 1', volume_number: 1, isbn: pn1 }), b('2', { title: 'บ้านวิกล เล่ม 2', volume_number: 2, isbn: pn2 })], { title: 'บ้านวิกล' }),
    s('b', [b('3', { title: 'ของเรา เล่ม 1', volume_number: 1, isbn: own }), b('4', { title: 'ดาบ (สินค้าขีดสี)', volume_number: 2 })], { title: 'ของเรา' }),
  ])
  assert.deepEqual(r.series.map((x) => [x.title, x.books.map((y) => y.ref)]), [['ของเรา', ['siaminter:3']]])
  assert.equal(r.skipped["another publisher's title (Phoenix Next ISBN prefix)"], 2)
  assert.equal(r.skipped['marked / remaindered copy (สินค้าขีดสี)'], 1)
  assert.equal(r.skipped['series left without books or merchandise'], 1)
})
await test('range sets and Combo Sets without a volume number become boxsets; real volumes and set-less titles do not', () => {
  const r = run([series(1, [
    book(1, { title: 'ชื่อเรื่อง เล่ม 01-04 (จบ)', volume_number: null }),
    book(2, { title: 'Combo Set ชื่อเรื่อง เล่ม 3-4', volume_number: null }),
    book(3, { title: 'ชื่อเรื่อง เล่ม 3', volume_number: 3 }),
    book(4, { title: 'ชื่อเรื่อง เล่ม 5-6', volume_number: 5 }), // has a volume number: kept as it is
    book(5, { title: 'ชื่อเรื่อง เล่มเดียวจบ', volume_number: null }),
    book(6, { title: 'ชื่อเรื่อง เล่ม 7-8', volume_number: null, edition_type: 'special' }), // already not regular
  ])])
  assert.deepEqual(r.series[0].books.map((x) => x.edition_type), ['boxset', 'boxset', 'regular', 'regular', 'regular', 'special'])
  assert.equal(r.notes.range_set_boxset.count, 2)
})

console.log('== command line (no network, no database)')
const IMPORT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scripts', 'import.mjs')
const cli = (args, dir) => spawnSync(process.execPath, [IMPORT, ...args], { encoding: 'utf8', env: { ...process.env, BOOKSHELF_DATA_DIR: dir, SUPABASE_SECRET_KEY: '', VITE_SUPABASE_URL: '' } })
await test('--dry-run with a missing data file fails with a clear message', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-adapter-'))
  try {
    const r = cli(['--publisher=tama', '--dry-run', '--offline'], dir)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /tama\.json not found/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
await test('every file publisher is ready: INTERIM is empty and --publisher=files covers all of them (bongkoch, vibulkij, sataporn included)', () => {
  assert.deepEqual([...INTERIM], []) // a key put back here is dry-run only and refuses a real import (checked below)
  assert.equal(Object.keys(PUBLISHERS).length, 14)
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'files-adapter-'))
  try {
    const r = cli(['--publisher=files', '--dry-run', '--offline'], dir)
    assert.equal(r.status, 1)
    assert.match(r.stderr, /amarin.json not found/) // the group starts with the first key: it was expanded, not rejected
    for (const k of ['bongkoch', 'vibulkij', 'sataporn']) {
      assert.equal(cli([`--publisher=${k}`, '--dry-run', '--offline'], dir).status, 1) // dry run reads its own file
      assert.doesNotMatch(cli([`--publisher=${k}`], dir).stderr, /still being written/, k)
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
await test('unknown publisher is rejected and lists the file-based keys', () => {
  const r = cli(['--publisher=nope', '--dry-run'], os.tmpdir())
  assert.equal(r.status, 1)
  assert.match(r.stderr, /Unknown publisher "nope".*tama.*files/s)
})

console.log(`\n== ${pass} passed, ${failures.length} failed`)
if (failures.length) console.log('Failures:\n  ' + failures.join('\n  '))
process.exitCode = failures.length ? 1 : 0
