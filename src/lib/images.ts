// Responsive cover images.
//
// Luckpim serves a product picture at any size by putting it in the path
// (".../product/d568x800/<id>.webp"), so a small card can ask for a small file instead of the
// full 568 px one. Other hosts (Phoenix Next, Supabase Storage) have no such option: they are
// used as they are.
const LUCKPIM = /^(https:\/\/www\.luckpim\.com\/stocks\/product\/)d\d+x\d+(\/.+)$/

/** Widths offered to the browser; the height keeps Luckpim's 568 × 800 shape. */
const WIDTHS = [168, 240, 320, 426, 568]

export interface ResponsiveImage {
  src: string
  srcSet?: string
}

// Flat covers we store ourselves (covers bucket, flat/<id>-v1-568.webp) come in three sizes.
const FLAT = /^(.+\/covers\/flat\/.+-v1-)568(\.webp)$/
const FLAT_WIDTHS = [168, 320, 568]

export function responsiveImage(url: string): ResponsiveImage {
  const f = url.match(FLAT)
  if (f) return { src: `${f[1]}320${f[2]}`, srcSet: FLAT_WIDTHS.map((w) => `${f[1]}${w}${f[2]} ${w}w`).join(', ') }
  const m = url.match(LUCKPIM)
  if (!m) return { src: url }
  const at = (w: number) => `${m[1]}d${w}x${Math.round((w * 800) / 568)}${m[2]}`
  return { src: at(320), srcSet: WIDTHS.map((w) => `${at(w)} ${w}w`).join(', ') }
}

/** The smallest size: enough for the blurred backdrop behind a picture. */
export function tinyImage(url: string): string {
  const f = url.match(FLAT)
  if (f) return `${f[1]}168${f[2]}`
  const m = url.match(LUCKPIM)
  return m ? `${m[1]}d${WIDTHS[0]}x${Math.round((WIDTHS[0] * 800) / 568)}${m[2]}` : url
}
