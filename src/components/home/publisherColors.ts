/**
 * Spine cloth for each publisher: its brand colour, so a reader knows the publisher at a glance.
 * Researched 2026-12-10 from each publisher's own logo file, site CSS or Facebook avatar (sources and evidence:
 * prompts/publisher-colors.json). Publishers with no clear brand colour are left out and get a neutral cloth.
 *
 * [cloth, text, band?]: text is cream or ink, whichever is AA (4.5:1) on the cloth; where neither was, the brand
 * colour was darkened a little until cream text passes. band is the logo's second colour, used for the headband.
 * Keyed by the publisher's name in lower case.
 */
const C = '#f3efe6'
const D = '#1a1814'

export const PUBLISHER_CLOTH: Record<string, [cloth: string, text: string, band?: string]> = {
  '13357 publishing': ['#39adcb', D], // high
  'amarin': ['#01a199', D], // high
  'animag': ['#d41115', C], // high (brand #ed2125, adjusted for text contrast)
  'animate jma': ['#4c67ad', C, '#ebb630'], // high
  'beyond manga': ['#cd2125', C], // medium (brand #dc272b, adjusted for text contrast)
  'bitomo manga': ['#f6e946', D], // medium
  'bongkoch': ['#017833', C, '#fcc844'], // high (brand #018739, adjusted for text contrast)
  'burapat': ['#00adf1', D, '#ec1b24'], // high
  'clover book': ['#f05d6d', D, '#432413'], // medium
  'dex': ['#ef4223', D], // high
  'first page pro': ['#2a378e', C], // medium
  'firstlove pro': ['#0056b9', C, '#ec1d23'], // medium
  'gift book': ['#0282ff', D, '#fe2305'], // medium
  'hongsamut': ['#5a2e0a', C, '#c8a54d'], // high
  'jamsai': ['#f66722', D], // high
  'levon publishing': ['#021aec', C, '#f9f636'], // medium
  'lily house': ['#062187', C, '#fbe6d5'], // high
  'luckpim': ['#90c84b', D], // high
  'ned comics': ['#ff7100', D, '#fec700'], // high
  'negibose': ['#d50808', C, '#2741b5'], // medium (brand #f72e2e, adjusted for text contrast)
  'palo publishing': ['#c7161c', C], // medium
  'phoenix next': ['#1a96f6', D], // high
  'punica': ['#d00d5d', C], // medium (brand #ed0f6a, adjusted for text contrast)
  'salmon books': ['#fc744a', D], // high
  'satapornbooks': ['#cc0079', C, '#f172ac'], // high (brand #eb008b, adjusted for text contrast)
  'se-ed': ['#d60000', C], // high (brand #e50000, adjusted for text contrast)
  'siam inter comics': ['#d21219', C], // high (brand #e5141b, adjusted for text contrast)
  'tama studio': ['#f36b3b', D], // medium
  'vibulkij': ['#d41118', C], // medium (brand #ed1c24, adjusted for text contrast)
  'zenshu': ['#d80101', C], // high (brand #fc0101, adjusted for text contrast)
}

/**
 * Publishers with a logo badge in public/publisher-logos/<slug>.webp (64 px square, white ground). Collected
 * 2026-12-10 from each publisher's own site icon, logo mark or official Facebook picture, cropped to the symbol
 * (sources: prompts/publisher-logos.json).
 */
export const PUBLISHER_LOGOS = new Set([
  '13357-publishing',
  'amarin',
  'animag',
  'animate-jma',
  'beyond-manga',
  'bitomo-manga',
  'bongkoch',
  'burapat',
  'clover-book',
  'dex',
  'first-page-pro',
  'firstlove-pro',
  'gift-book',
  'hongsamut',
  'jamsai',
  'levon-publishing',
  'lily-house',
  'luckpim',
  'ned-comics',
  'palo-publishing',
  'phoenix-next',
  'punica',
  'salmon-books',
  'satapornbooks',
  'se-ed',
  'siam-inter-comics',
  'talent1',
  'tama-studio',
  'tomorrow-comix',
  'vibulkij',
  'zenshu',
])

export const publisherSlug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
