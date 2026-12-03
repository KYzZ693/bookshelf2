// Parser tests for the Animag importer (no network, no database).
//   npm run test:animag
import assert from 'node:assert/strict'
import { build, cleanCredits, extractPage, money, pageItems, parseDetail, parseTitle } from '../../scripts/import/animag.mjs'
import { merchType, thaiMonthDate } from '../../scripts/import/core.mjs'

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
const pick = (t) => {
  const p = parseTitle(t)
  return { series: p.series, format: p.format, volume: p.volume, edition: p.edition, multi: p.multi, skip: p.skip }
}
const title = (t, want) => test(`title: ${t}`, () => assert.deepEqual(pick(t), { skip: undefined, multi: null, ...want }))

console.log('== parseTitle')
// plain volumes, brand prefix, double brand
title('Animag No Game No Life (โนเกม โนไลฟ์) NOVEL เล่ม 3 ', { series: 'No Game No Life (โนเกม โนไลฟ์)', format: 'NOVEL', volume: 3, edition: 'regular' })
title('Animag Animag ขอให้ระเบิดตูมตามในโลกแฟนตาซี! NOVEL เล่ม 2 (สปินออฟ)', { series: 'ขอให้ระเบิดตูมตามในโลกแฟนตาซี!', format: 'NOVEL', volume: 2, edition: 'regular' })
title('Animag ตัวป่วนชั้นเซียน มาตบเกรียนถึงต่างโลก COMIC เล่ม 12', { series: 'ตัวป่วนชั้นเซียน มาตบเกรียนถึงต่างโลก', format: 'COMIC', volume: 12, edition: 'regular' })
// promo prefixes
title('(พรีออเดอร์) Animag Foo NOVEL เล่ม 5', { series: 'Foo', format: 'NOVEL', volume: 5, edition: 'regular' })
title('(ลดเต็ม MAX) Animag Foo COMIC เล่ม 5', { series: 'Foo', format: 'COMIC', volume: 5, edition: 'regular' })
// "ล่ม" typo for "เล่ม"
title('Animag Foo NOVEL ล่ม 7', { series: 'Foo', format: 'NOVEL', volume: 7, edition: 'regular' })
// chapter volumes
title('Animag แบบฝึกหัดสารภาพรักของฉันกับเธอ NOVEL บทที่ 2 คำตอบของคนขี้หึง', { series: 'แบบฝึกหัดสารภาพรักของฉันกับเธอ', format: 'NOVEL', volume: 2, edition: 'regular' })
// one-shots
title('Animag ยามซากุระร่วงโรย, 5 centimeters per second NOVEL (พิมพ์ครั้งที่ 2) (เล่มเดียวจบ)', { series: 'ยามซากุระร่วงโรย, 5 centimeters per second', format: 'NOVEL', volume: 1, edition: 'regular' })
// editions
title('Animag Foo NOVEL เล่ม 13 Limited Edition', { series: 'Foo', format: 'NOVEL', volume: 13, edition: 'limited' })
title('Animag Foo NOVEL เล่ม 4 Special Edition', { series: 'Foo', format: 'NOVEL', volume: 4, edition: 'special' })
title('Animag อัศวินมือใหม่ มังกรป้ายแดง NOVEL เล่ม 12+13 (ชุดลิมิต)', { series: 'อัศวินมือใหม่ มังกรป้ายแดง', format: 'NOVEL', volume: null, edition: 'limited', multi: '12+13' })
title('Animag โชเน็น อนเมียวจิ NOVEL เล่ม 8+9 ชุดพิเศษ', { series: 'โชเน็น อนเมียวจิ', format: 'NOVEL', volume: null, edition: 'special', multi: '8+9' })
// box sets, ranges, roman numerals
title('Animag อินเดกซ์ คัมภีร์คาถาต้องห้าม NOVEL BOXSET 1 (พร้อมเล่ม 1-6)', { series: 'อินเดกซ์ คัมภีร์คาถาต้องห้าม', format: 'NOVEL', volume: null, edition: 'boxset', multi: null })
title('Animag โมบิลสูทกันดั้ม ยูนิคอร์น I-II (Boxset ชุดที่ 1) NOVEL', { series: 'โมบิลสูทกันดั้ม ยูนิคอร์น', format: 'NOVEL', volume: null, edition: 'boxset', multi: '1-2' })
title('Animag ยัยซอมบี้ตัวร้ายในปิดเทอมหายนะ NOVEL เล่ม 1 + 2 (พร้อมกล่องบรรจุ)', { series: 'ยัยซอมบี้ตัวร้ายในปิดเทอมหายนะ', format: 'NOVEL', volume: null, edition: 'boxset', multi: '1+2' })
test('title: notes keep the printing and the spin-off tag', () => {
  assert.deepEqual(parseTitle('Animag Foo NOVEL เล่ม 2 (สปินออฟ)').notes, ['สปินออฟ'])
  assert.deepEqual(parseTitle('Animag Foo NOVEL (พิมพ์ครั้งที่ 2) (เล่มเดียวจบ)').notes, ['พิมพ์ครั้งที่ 2'])
})
test('title: pre-order tag is remembered, not part of the title', () => {
  const p = parseTitle('(พรีออเดอร์) Animag Foo NOVEL เล่ม 5')
  assert.equal(p.preorder, true)
  assert.doesNotMatch(p.clean, /พรีออเดอร์|^Animag/)
})
test('title: collector box without the book is skipped', () => {
  assert.ok(parseTitle('Animag Foo NOVEL เล่ม 3 empty collector box (เฉพาะกล่องเท่านั้น)').skip)
})
test('title: a bundle of two different series is skipped', () => {
  assert.ok(parseTitle('Animag ฟู NOVEL เล่ม 1 + บาร์ NOVEL เล่ม 1').skip)
})

console.log('== credits, dates, prices')
test('credits are cleaned', () => {
  assert.deepEqual(cleanCredits('โทริไก ยาสุยูกิ, necömi (ออกแบบตัวละคร)'), ['โทริไก ยาสุยูกิ', 'necömi'])
  assert.deepEqual(cleanCredits('AN'), [])
  assert.deepEqual(cleanCredits(undefined), [])
  assert.deepEqual(cleanCredits('ก้อง, ก้อง'), ['ก้อง'])
})
test('month-only and full Thai dates', () => {
  assert.equal(thaiMonthDate('ตุลาคม 2569'), '2026-10-01')
  assert.equal(thaiMonthDate('25 พฤศจิกายน 2569'), '2026-11-25')
  assert.equal(thaiMonthDate('ธันวาคม 2025'), '2025-12-01')
  assert.equal(thaiMonthDate('soon'), null)
  assert.equal(thaiMonthDate(''), null)
})
test('prices', () => {
  assert.equal(money('1,290.00'), 1290)
  assert.equal(money('0'), null)
  assert.equal(money(undefined), null)
})
test('merchandise types', () => {
  assert.equal(merchType('Animag ที่รองแก้ว Foo'), 'character_goods')
  assert.equal(merchType('Animag Scrunchie Foo'), 'character_goods')
  assert.equal(merchType('Animag Twilly Foo'), 'character_goods')
  assert.equal(merchType('Animag Foo'), 'other')
})

console.log('== parseDetail')
test('synopsis, bonus list, boilerplate and pre-order notice', () => {
  const d = parseDetail(`<div id="detail">
    <p>ภาษาไทยแปลจาก Foo จัดพิมพ์ในประเทศไทยโดย Animag</p>
    <p>เรื่องย่อบรรทัดแรก</p>
    <p>[Foo เล่ม 3 Limited Edition]</p>
    <p>ประกอบด้วย :<br>1. หนังสือนิยายเรื่อง Foo เล่ม 3<br>2. โปสการ์ด 2 ใบ<br>3. สติกเกอร์</p>
    <p>โปรดอ่านก่อนสั่งซื้อ<br>สินค้าพรีออเดอร์</p>
    <p>เงื่อนไขอื่นๆ ไม่รับคืนสินค้า</p></div>`)
  assert.equal(d.synopsis, 'เรื่องย่อบรรทัดแรก')
  assert.deepEqual(d.bonus, ['โปสการ์ด 2 ใบ', 'สติกเกอร์'])
  assert.equal(d.preorder, true)
})
test('inline numbered list with no space after the colon', () => {
  const d = parseDetail('<div id="detail"><p>ประกอบด้วย :1. หนังสือนิยาย Foo เล่ม 1 2. ที่คั่นหนังสือ 3. โปสการ์ด</p></div>')
  assert.deepEqual(d.bonus, ['ที่คั่นหนังสือ', 'โปสการ์ด'])
})
test('empty detail', () => assert.deepEqual(parseDetail(''), { synopsis: null, bonus: [] }))

console.log('== extractPage / pageItems')
const html = `<html><script type="application/ld+json">{"@type":"Product","name":"Animag Foo COMIC เล่ม 1-2","sku":"x","image":["https://x/1.jpg"],"offers":{"lowPrice":"100"}}</script>
<script type="application/ld+json">[{"@type":"Product","name":"v1","image":["https://x/s1.jpg"],"url":"https://w/product/9?pid=11","offers":{"price":"120"}}]</script>
<table class="productData"><tr><td class="headTD">ผู้เขียน (แต่ง)</td><td class="bodyTD">นาย ก (ผู้แต่ง)</td></tr>
<tr><td class="headTD">บาร์โค้ด</td><td class="bodyTD">978-616-123456-7</td></tr></table>
<span class="tsk-all">2</span>
<td class="subproductItem" proid="11"><span class="product_name">เล่ม 1</span><table><tr><td class="headTD">บาร์โค้ด</td><td class="bodyTD">9786161234567</td></tr></table><span class="product_price">120.00</span><div class="addCartArea"></div></td>
<td class="subproductItem" proid="12"><span class="product_name">เล่ม 2</span><table><tr><td class="headTD">บาร์โค้ด</td><td class="bodyTD">9786161234574</td></tr></table><span class="product_price">130.00</span><div class="addCartArea"></div></td></html>`
test('extractPage reads JSON-LD, attributes and volume blocks', () => {
  const p = extractPage(html)
  assert.equal(p.ld.length, 2)
  assert.equal(p.attrs['ผู้เขียน (แต่ง)'], 'นาย ก (ผู้แต่ง)')
  assert.equal(p.subs.length, 2)
  assert.equal(p.sub_total, 2)
  assert.equal(p.subs[1].attrs['บาร์โค้ด'], '9786161234574')
  assert.equal(p.subs[1].price, 130)
})
test('a multi-volume page expands into one book per volume', () => {
  const { items } = pageItems(9, extractPage(html), { top: 4, cat: 4 })
  assert.deepEqual(items.map((i) => [i.ref, i.parsed.volume, i.itemType, i.price]), [['animag:11', 1, 'manga', 120], ['animag:12', 2, 'manga', 130]])
  assert.equal(items[0].isbn, '9786161234567')
  assert.equal(items[0].product_url, 'https://www.animagshop.com/product/9?pid=11')
})

console.log('== build')
const page = (name, attrs = {}, image = ['https://x/a.jpg'], detail = '') => ({ ld: [{ name, image, price: '100', pid: null }], attrs, category: null, detail, subs: [], sub_total: null })
const types = new Set(['light_novel', 'manga', 'novel', 'artbook', 'merchandise'])
const run = (pages, dims = {}) => build({ products: new Map(pages.map(([id, , cat]) => [id, { id, cat: cat ?? 10, top: 4 }])), cache: new Map(pages.map(([id, p]) => [id, p])), types, offline: true, dims })
await test('series, editions, covers and links', async () => {
  const r = await run([
    [1, page('Animag Foo NOVEL เล่ม 1', { 'บาร์โค้ด': '9786161234567' })],
    [2, page('Animag Foo NOVEL เล่ม 1 Limited Edition', {}, ['https://x/promo.png'])],
    [3, page('Animag Foo COMIC เล่ม 1')],
    [4, page('Animag Foo NOVEL เล่ม 9 Limited Edition', {}, ['https://x/promo9.png'])],
    [5, page('Animag บาร์ NOVEL เล่ม 1 + บาซ NOVEL เล่ม 1')],
  ])
  assert.equal(r.series.length, 2)
  const novel = r.series.find((s) => s.series_type === 'light_novel')
  const manga = r.series.find((s) => s.series_type === 'manga')
  assert.equal(novel.title, 'Foo (นิยาย)') // the manga of the same name keeps the plain title
  assert.equal(manga.title, 'Foo')
  const lim = novel.books.find((b) => b.ref === 'animag:2')
  assert.equal(lim.edition_type, 'limited')
  assert.equal(lim.cover_url, 'https://x/a.jpg') // borrows the regular volume's flat cover
  assert.equal(novel.books.find((b) => b.ref === 'animag:4').cover_url, 'https://x/promo9.png') // no regular volume 9: promo image
  assert.ok(r.warnings.some((w) => /animag:4/.test(w)), 'unmatched limited edition is reported')
  assert.equal(Object.values(r.skipped).reduce((a, b) => a + b, 0), 1) // the two-series bundle
})
await test('merchandise joins the series of its franchise; goods without one still import', async () => {
  const merch = (name, franchise) => page(name, { 'ประเภทสินค้า': 'ของใช้ส่วนตัว' }, ['https://x/m.jpg'], `<div id="detail"><p>Animag Original Merchandise : ${franchise}only at Animag Shop</p></div>`)
  const r = await run([[1, page('Animag Foo COMIC เล่ม 1')], [2, merch('Animag ที่รองแก้ว Foo', 'Foo')], [3, merch('Animag Scrunchie Lone', 'Nothing Known'), 99]]) // category 99 holds no series
  const foo = r.series.find((s) => s.title === 'Foo')
  assert.deepEqual(foo.merchandise.map((m) => m.merch_type), ['character_goods'])
  assert.equal(r.series.reduce((n, s) => n + s.merchandise.length, 0), 2)
  assert.ok(r.warnings.some((w) => /grouped by name/.test(w)))
})
await test('low-resolution cover warning and duplicate volume', async () => {
  const r = await run([[1, page('Animag Foo COMIC เล่ม 2', {}, ['https://x/small.jpg'])], [2, page('Animag Foo COMIC เล่ม 2', {}, ['https://x/b.jpg'])]], { 'https://x/small.jpg': { w: 200, h: 276 } })
  assert.equal(r.stats.low_res_covers, 1)
  assert.ok(r.warnings.some((w) => /two regular|same volume|volume 2/i.test(w)), r.warnings.join(' | '))
})

console.log(`\n== ${pass} passed, ${failures.length} failed`)
if (failures.length) console.log('Failures:\n  ' + failures.join('\n  '))
process.exitCode = failures.length ? 1 : 0
