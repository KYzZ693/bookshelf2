// Responsive cover images.
//
// A card is 122 to 160 CSS px wide, but many shops only publish one big picture (0.2 to 8 MB on lnwfile). For the hosts
// below we know a URL form that returns a smaller copy of the same picture, so a card asks for that instead:
//
//   Luckpim    ".../product/d568x800/<id>.webp"          any size in the path
//   our flat   "covers/flat/<id>-v1-568.webp"            168 / 320 / 568, stored by scripts/rehost-covers.mjs
//   lnwfile    "/_max/<w>/<h>/..."                       fits the picture inside a w x h box (no crop, no padding)
//   Bongkoch   "...-850x850.jpg"                         OpenCart cache: -150 / -200 / -300 / -400 squares exist
//
// Every other host (Phoenix Next, Jamsai, Amarin, Hongsamut, Yumeya, ...) has no resize URL (probed 2026-12-04), so its
// covers are used as they are. CoverImage falls back to the stored URL if a smaller copy fails to load.
import { sha1Hex } from './sha1.ts'

export interface ResponsiveImage {
  src: string
  srcSet?: string
}

/** One file of a srcset: its URL and the width (in "w" units) the browser should treat it as. */
interface Variant {
  url: string
  w: number
}
/** `list` is ordered small to large; `mid` is the one used as the plain `src`. */
interface Variants {
  list: Variant[]
  mid: number
}

// --- Luckpim: any size in the path; the height keeps its 568 x 800 shape. -----------------------------------------
const LUCKPIM = /^(https:\/\/www\.luckpim\.com\/stocks\/product\/)d\d+x\d+(\/.+)$/
const LUCKPIM_WIDTHS = [168, 240, 320, 426, 568]

// --- Flat covers we store ourselves (covers bucket, flat/<id>-v1-568.webp) come in three sizes. -------------------
const FLAT = /^(.+\/covers\/flat\/.+-v1-)568(\.webp)$/
const FLAT_WIDTHS = [168, 320, 568]

// --- lnwfile (du, di, cj, fs, gm, dw, dr ... all behave the same; 15,700 of the 35,500 book covers). -------------------
// "_max/<w>/<h>" scales the picture to fit inside the box and keeps its shape (portrait covers come out ~0.7 wide), and
// never enlarges it. Verified 2026-12-04 on 7 sub-domains and both URL forms; only these boxes exist, any other size
// answers 404 (the 3:4 boxes 150/200, 300/400 and 600/800 give a card the height it needs on a 2x screen). The first
// request for a size is generated on demand (a 302 to the "-up" host, 0.3 to 2.5 s once per picture and size), later ones
// are served straight from the CDN with a ten-year Cache-Control. `_resize/<n>/<n>` is NOT used: it crops to a square
// and cuts the title off a 2:3 cover. GIFs are left alone. The stored original stays in the srcset as the largest
// candidate (900w), so a big cover on a detail page (440 px at 2x) is still sharp.
const LNW_RAW = /^(https:\/\/(\w+)\.lnwfile\.com\/_\/\2\/)_raw\/(.+\.(?:jpe?g|png|webp))$/i
const LNW_SHORT = /^(https:\/\/\w+\.lnwfile\.com\/)([^/?#]+\.(?:jpe?g|png|webp))$/i
/** The box and the card width it is declared as (a 300 x 400 box holds a ~280 px wide cover: close enough to 320w). */
const LNW_BOXES = [
  { box: '150/200', w: 150 },
  { box: '300/400', w: 320 },
  { box: '600/800', w: 600 },
]

// --- Bongkoch: OpenCart cache "<name>-850x850.<ext>", a white-padded square with the cover in the middle. -----------
// -150x150, -200x200, -300x300 and -400x400 exist (14 of 15 sampled books; the missing one is a 1 KB placeholder, which
// CoverImage handles by falling back to the stored URL). 500, 228, 100 and non-square sizes answer 404.
// A square is shown cropped into a 2:3 frame, so it needs ~1.5x the frame width in pixels. The widths below are the
// file size times 0.8: the browser then picks the smallest file that is within ~17 % of sharp, and the 850 original only
// for large covers (detail pages).
const BONGKOCH = /^(https:\/\/www\.bongkoch\.com\/.+)-850x850(\.\w+)$/
const BONGKOCH_SIZES = [
  { px: 150, w: 120 },
  { px: 200, w: 160 },
  { px: 300, w: 240 },
  { px: 400, w: 320 },
]

// --- Hosts whose covers average more than 300 KB (lnwfile alone: 0.7 to 2.4 MB). A 24-card grid costs 10 to 50 MB on a
// phone, so scripts/rehost-covers.mjs --mode=thumb stores 168 and 320 px copies in the covers bucket:
//   covers/thumb/<first 16 hex of sha1(cover_url)>-<width>.webp
// KEEP THIS LIST IN SYNC with THUMB_HOSTS in scripts/rehost-covers.mjs.
export const THUMB_HOSTS = new Set([
  'gm.lnwfile.com',
  'cj.lnwfile.com',
  'du.lnwfile.com',
  'di.lnwfile.com',
  'dw.lnwfile.com',
  'apimain.burapatcomics.com',
  'www.hongsamut.com',
  'yumeyaclub.com',
  'amarinbooks.com',
  'satapornbooks.com',
  'www.bongkoch.com',
])
const THUMB_WIDTHS = [168, 320]

/**
 * OFF until the thumbnails exist. The owner runs scripts/rehost-covers.mjs --mode=thumb --apply, checks a few
 * files in the bucket, and only then sets this to true. Until then nothing changes for users. (If it is on while a
 * thumbnail is missing, CoverImage falls back to the original URL, so a gap costs a failed request, not a cover.)
 * While it is off, the host rules above (lnwfile, Bongkoch) do the resizing; when it is on, the stored thumbnails win.
 */
export const THUMBS_ENABLED = false

// Read lazily so the module also loads outside Vite (scripts/test-images.mjs).
let thumbBase: string | undefined
const thumbCache = new Map<string, string>()

/** covers/thumb/<hash> without the width suffix, or null when the URL is not from a thumbnail host. */
function thumbStem(url: string): string | null {
  if (!THUMBS_ENABLED) return null
  thumbBase ??= import.meta.env.VITE_SUPABASE_URL?.trim().replace(/\/+$/, '')
  if (!thumbBase) return null
  let host: string
  try {
    host = new URL(url).host
  } catch {
    return null
  }
  if (!THUMB_HOSTS.has(host)) return null
  let stem = thumbCache.get(url)
  if (!stem) {
    stem = `${thumbBase}/storage/v1/object/public/covers/thumb/${sha1Hex(url).slice(0, 16)}`
    thumbCache.set(url, stem)
  }
  return stem
}

function variantsOf(url: string): Variants | null {
  const t = thumbStem(url)
  if (t) return { list: THUMB_WIDTHS.map((w) => ({ url: `${t}-${w}.webp`, w })), mid: 1 }

  const f = url.match(FLAT)
  if (f) return { list: FLAT_WIDTHS.map((w) => ({ url: `${f[1]}${w}${f[2]}`, w })), mid: 1 }

  const l = url.match(LUCKPIM)
  if (l) {
    const at = (w: number) => `${l[1]}d${w}x${Math.round((w * 800) / 568)}${l[2]}`
    return { list: LUCKPIM_WIDTHS.map((w) => ({ url: at(w), w })), mid: 2 }
  }

  const raw = url.match(LNW_RAW)
  const short = raw ? null : url.match(LNW_SHORT)
  if (raw || short) {
    const [prefix, rest] = raw ? [raw[1], raw[3]] : [short![1], short![2]]
    const list = LNW_BOXES.map((b) => ({ url: `${prefix}_max/${b.box}/${rest}`, w: b.w }))
    list.push({ url, w: 900 }) // the stored original, only for covers shown larger than the 600 box allows (detail pages)
    return { list, mid: 1 }
  }

  const b = url.match(BONGKOCH)
  if (b) {
    const list = BONGKOCH_SIZES.map((s) => ({ url: `${b[1]}-${s.px}x${s.px}${b[2]}`, w: s.w }))
    list.push({ url, w: 680 }) // the stored 850 px original, for large covers
    return { list, mid: 3 }
  }
  return null
}

const srcSetOf = (list: Variant[]) => list.map((v) => `${v.url} ${v.w}w`).join(', ')

export function responsiveImage(url: string): ResponsiveImage {
  const v = variantsOf(url)
  return v ? { src: v.list[v.mid].url, srcSet: srcSetOf(v.list) } : { src: url }
}

/** The smallest size: enough for the blurred backdrop behind a picture. */
export function tinyImage(url: string): string {
  return variantsOf(url)?.list[0].url ?? url
}
