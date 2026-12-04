// Unit tests for src/lib/images.ts (cover URL rewriting). Run: npm run test:images  (Node 24 strips the types itself).
import test from 'node:test'
import assert from 'node:assert/strict'
import { responsiveImage, tinyImage } from '../src/lib/images.ts'

const widths = (srcSet) => srcSet.split(', ').map((p) => Number(p.split(' ').pop().slice(0, -1)))
const urls = (srcSet) => srcSet.split(', ').map((p) => p.split(' ')[0])

test('lnwfile raw form -> _max boxes, keeping the sub-domain path', () => {
  const r = responsiveImage('https://cj.lnwfile.com/_/cj/_raw/fd/tq/38.jpg')
  assert.equal(r.src, 'https://cj.lnwfile.com/_/cj/_max/300/400/fd/tq/38.jpg')
  assert.deepEqual(urls(r.srcSet), [
    'https://cj.lnwfile.com/_/cj/_max/150/200/fd/tq/38.jpg',
    'https://cj.lnwfile.com/_/cj/_max/300/400/fd/tq/38.jpg',
    'https://cj.lnwfile.com/_/cj/_max/600/800/fd/tq/38.jpg',
    'https://cj.lnwfile.com/_/cj/_raw/fd/tq/38.jpg', // the stored original, for big covers
  ])
  assert.deepEqual(widths(r.srcSet), [150, 320, 600, 900])
})

test('lnwfile short form (jpg and png) -> _max boxes', () => {
  assert.equal(responsiveImage('https://du.lnwfile.com/qej8h7.jpg').src, 'https://du.lnwfile.com/_max/300/400/qej8h7.jpg')
  assert.equal(responsiveImage('https://gm.lnwfile.com/jn17sa.png').src, 'https://gm.lnwfile.com/_max/300/400/jn17sa.png')
})

test('every lnwfile sub-domain in the catalog is rewritten', () => {
  for (const sub of ['du', 'di', 'cj', 'fs', 'gm', 'dw', 'dr']) {
    assert.match(responsiveImage(`https://${sub}.lnwfile.com/_/${sub}/_raw/ab/cd/ef.jpg`).src, /\/_max\/300\/400\/ab\/cd\/ef\.jpg$/)
  }
})

test('lnwfile: GIFs, already-resized URLs, a mismatched sub-domain path and other hosts are left alone', () => {
  for (const u of [
    'https://dr.lnwfile.com/_/dr/_raw/1x/b0/or.gif',
    'https://du.lnwfile.com/_resize/300/300/qej8h7.jpg',
    'https://du.lnwfile.com/_/du/_max/300/400/qe/j8/h7.jpg',
    'https://du.lnwfile.com/_/cj/_raw/ab/cd/ef.jpg',
    'https://du.lnwfile.com/a/b.jpg',
    'https://lnwfile.com/abc123.jpg',
  ]) {
    assert.deepEqual(responsiveImage(u), { src: u }, u)
    assert.equal(tinyImage(u), u)
  }
})

test('Bongkoch -850x850 -> 150/200/300/400 squares plus the original', () => {
  const u = 'https://www.bongkoch.com/shop/image/cache/catalog/products/cover/2019/wunraksabsai1-850x850.jpg'
  const r = responsiveImage(u)
  assert.equal(r.src, u.replace('850x850', '400x400'))
  assert.deepEqual(urls(r.srcSet), [150, 200, 300, 400].map((n) => u.replace('850x850', `${n}x${n}`)).concat(u))
  assert.deepEqual(widths(r.srcSet), [120, 160, 240, 320, 680])
  assert.equal(tinyImage(u), u.replace('850x850', '150x150'))
  const g = 'https://www.bongkoch.com/shop/image/cache/catalog/products/girl49/a_b-850x850.gif'
  assert.equal(responsiveImage(g).src, g.replace('850x850', '400x400'))
})

test('Bongkoch URLs that are not the 850 cache form are left alone', () => {
  const u = 'https://www.bongkoch.com/shop/image/catalog/products/x.jpg'
  assert.deepEqual(responsiveImage(u), { src: u })
})

test('Luckpim and our flat covers behave as before', () => {
  const l = 'https://www.luckpim.com/stocks/product/d568x800/6g/yh/lugs6gyhbrx/f1af.webp'
  const r = responsiveImage(l)
  assert.equal(r.src, 'https://www.luckpim.com/stocks/product/d320x451/6g/yh/lugs6gyhbrx/f1af.webp')
  assert.deepEqual(widths(r.srcSet), [168, 240, 320, 426, 568])
  assert.equal(tinyImage(l), 'https://www.luckpim.com/stocks/product/d168x237/6g/yh/lugs6gyhbrx/f1af.webp')

  const f = 'https://x.supabase.co/storage/v1/object/public/covers/flat/luckpim-1830-v1-568.webp'
  assert.equal(responsiveImage(f).src, f.replace('568', '320'))
  assert.deepEqual(widths(responsiveImage(f).srcSet), [168, 320, 568])
  assert.equal(tinyImage(f), f.replace('568', '168'))
})

test('hosts without a resize URL are returned unchanged', () => {
  for (const u of [
    'https://www.phoenixnext.com/media/catalog/product/cache/74c1/m/g/mg0939-01.jpg',
    'https://images.www.jamsai.com/everY/9786160631728.webp',
    'https://amarinbooks.com/wp-content/uploads/2024/03/x.png',
    'https://www.hongsamut.com/images/cover/209/x-image.jpg',
    'not a url',
  ]) {
    assert.deepEqual(responsiveImage(u), { src: u })
    assert.equal(tinyImage(u), u)
  }
})
