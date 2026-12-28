// Describe-to-find, unit tests (part of `npm run test:chat`; no Ollama and no network needed):
//   D1. reading a description: cover tokens, Thai cover words, trigrams, the vision model's five lines
//   D2. ranking over a fixture: the right book is in the top 3 for hand-written descriptions
//   D3. embeddings: used when they work, words alone when they fail or are missing
//   D4. the index files: loader, torn lines, stub descriptions, no index
//   D5. the pipeline: resumable cover descriptions and embeddings, waiting for the chat server
//   D6. the tool: offered only with an index, output shape, the loop end to end
//   D7. a misspelt title is searched again with the closest catalog title
//   D8. ครับ / ค่ะ are taken out of a streamed reply
//   D9. v2: JSON answers of the vision model, one cover per manga series, borrowed synopses, excluded ids, story similarity
import { onlyACreator } from '../functions/chat/core/toolkit.ts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NOW, S, USER, fakeDb, listen } from './chat-fakes.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const core = (f) => import(new URL(`../functions/chat/core/${f}`, import.meta.url).href)
const { buildDescribeIndex, buildTitleSuggester, coverTokens, thaiCoverText, trigrams, coverReason, editDistance, looksLikeDescription, aboutCover } = await core('describe.ts')
const { runTool, toolSpecs, toolDefinitions } = await core('tools.ts')
const { runChat } = await core('loop.ts')
const { validateAppPath } = await core('routes.ts')
const { ThaiTidy, tidyThai } = await core('tidy.ts')
const { SYSTEM_PROMPT, DESCRIBE_RULES, withDescribeRules } = await core('systemPrompt.ts')
const { SYSTEM_PROMPT_LOCAL, DESCRIBE_RULES_LOCAL } = await core('systemPromptLocal.ts')
const { ollamaProvider } = await core('providers/ollama.ts')
const { borrowSynopses, firstVolumes, loadDescribeData, openDescribeIndex, embedKey, encodeVector, decodeVector, coverEmbedText, storyEmbedText } = await import('../../scripts/describe/lib/load.mjs')
const { coverQueue, coverRows, embedRows, runCovers, runEmbeddings } = await import('../../scripts/describe/lib/pipeline.mjs')
const { tidyDescription, coverSources, linesFromJson, describeCover, trimBorder, COVER_VERSION, VISION_PROMPT } = await import('../../scripts/describe/lib/vision.mjs')
const { appendJsonl, readJsonl, files } = await import('../../scripts/describe/lib/common.mjs')
const { toCatalogRow } = await import('../../scripts/describe/lib/catalog.mjs')
const { createChatApp } = await import('../../scripts/chat-local/app.mjs')

let pass = 0
let fail = 0
const failures = []
const fmt = (v) => {
  const s = typeof v === 'string' ? v : JSON.stringify(v)
  return s && s.length > 500 ? s.slice(0, 500) + '...' : s
}
function check(name, ok, evidence) {
  if (ok) {
    pass++
    console.log(`  PASS ${name}`)
  } else {
    fail++
    failures.push(name)
    console.log(`  FAIL ${name}${evidence !== undefined ? ' :: ' + fmt(evidence) : ''}`)
  }
}
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'describe-test-'))

// ---------------------------------------------------------------------------
// The fixture: a small shelf of light novels, novels and one manga, with cover descriptions in the
// shape the vision model writes and Thai synopses.
// ---------------------------------------------------------------------------
const ANGEL = id(1)
const book = (n, seriesId, seriesTitle, volume, type, cover, synopsis, extra = {}) => ({
  id: id(100 + n),
  series_id: seriesId,
  title: `${seriesTitle} เล่ม ${volume}`,
  series_title: seriesTitle,
  volume,
  item_type: type,
  edition: null,
  publisher: 'Test House',
  genres: [],
  synopsis,
  cover_url: `https://covers.test/${n}.jpg`,
  cover,
  ...extra,
})
const ANGEL_STORY = 'ฟุจิมิยะ อามาเนะ อาศัยอยู่คนเดียวในแมนชั่น ห้องข้างๆ คือชิอินะ มาฮิรุ สาวงามอันดับหนึ่งของโรงเรียนที่ใครๆ เรียกว่านางฟ้า วันหนึ่งเขายื่นร่มให้เธอกลางสายฝน เธอจึงเริ่มมาทำอาหารและดูแลเขาที่ใช้ชีวิตไม่เป็นระเบียบ'
const FIXTURE = [
  book(1, ANGEL, 'คุณนางฟ้าข้างห้อง', 1, 'light_novel', 'People: 1 girl, long blonde hair, brown eyes, school uniform, holding an umbrella, standing in the rain.\nSetting: street, rain, umbrella.\nColors: blue, grey.\nStyle: illustration.\nText: none', ANGEL_STORY, { genres: ['Romance', 'Comedy'] }),
  book(2, ANGEL, 'คุณนางฟ้าข้างห้อง', 3, 'light_novel', 'People: 1 girl, long blonde hair, brown eyes, blue school uniform, standing, smiling.\nSetting: snowy street, buildings.\nColors: blue, white.\nStyle: illustration.\nText: none', null, { genres: ['Romance', 'Comedy'] }),
  book(3, ANGEL, 'คุณนางฟ้าข้างห้อง', 4, 'light_novel', 'People: 1 girl, long blonde hair, brown eyes, red dress, white socks, sitting on a yellow couch, smiling.\nSetting: yellow couch, white wall, green plant.\nColors: yellow, white, green.\nStyle: illustration.\nText: She is the neighbor Angel', null, { genres: ['Romance', 'Comedy'] }),
  // The limited edition of volume 4 shares its cover.
  book(4, ANGEL, 'คุณนางฟ้าข้างห้อง', 4, 'light_novel', 'People: 1 girl, long blonde hair, brown eyes, red dress, white socks, sitting on a yellow couch, smiling.\nSetting: yellow couch, white wall, green plant.\nColors: yellow, white, green.\nStyle: illustration.\nText: She is the neighbor Angel', null, { edition: 'limited', cover_url: 'https://covers.test/3.jpg', genres: ['Romance', 'Comedy'] }),
  book(5, id(2), 'สไปรูม', 1, 'light_novel', 'People: 1 girl, long white hair, black eyes, black coat, black shorts, holding a gun, expression neutral.\nSetting: window, grass, flowers, sky.\nColors: black, white, blue.\nStyle: illustration.\nText: SPY ROOM', 'โลกที่สงครามต่อสู้กันด้วยสายลับ เด็กสาวตกอับเจ็ดคนถูกรวมตัวเป็นทีมเพื่อทำภารกิจที่เป็นไปไม่ได้ ภายใต้การนำของสายลับที่เก่งที่สุดในโลก', { genres: ['Action', 'Mystery'] }),
  book(6, id(3), 'ก็อบลินสเลเยอร์', 14, 'light_novel', 'People: 1 boy, full armor, helmet, holding a sword and a shield, standing.\nSetting: snowy mountain, sword, shield.\nColors: red, white, grey.\nStyle: illustration.\nText: Goblin Slayer!', 'ก็อบลินสเลเยอร์เสนอกับปาร์ตี้ว่าจะออกผจญภัยไปยังอีกฝั่งของภูเขาทางเหนือ ดินแดนแห่งราตรีอันมืดมิดที่มีปีศาจร้ายอาศัยอยู่ในทะเล', { genres: ['Fantasy', 'Action'] }),
  book(7, id(4), 'หยดพิษ', 1, 'novel', 'People: 1 woman, long black hair, green eyes, black dress, lying on a bed, relaxed.\nSetting: bed, snake, moonlight.\nColors: gold, green, black.\nStyle: illustration.\nText: A Drop of Venom', 'เจ้าหญิงผู้ถูกสาปให้มีพิษในสายเลือดต้องปกป้องอาณาจักรจากงูยักษ์ ตำนานอินเดียที่เล่าใหม่อย่างดุดัน', { genres: ['Fantasy'] }),
  book(8, id(5), 'เพชรแห่งซาฮารา', 1, 'novel', 'People: 2; woman, long blonde hair, white dress, sitting on a white horse, smiling; man, short black hair, black coat, standing, serious.\nSetting: desert, white horse, blue sky, stars.\nColors: white, blue, gold.\nStyle: illustration.\nText: DIAMOND OF SAHARA', 'หญิงสาวชาวอังกฤษถูกชีคหนุ่มลักพาตัวไปกลางทะเลทราย ความรักที่เริ่มจากความเกลียดชัง', { genres: ['Romance'] }),
  book(9, id(6), 'คดีฆาตกรรมในห้องสมุด', 1, 'novel', 'People: none.\nSetting: library, old books, a knife, a candle.\nColors: brown, red.\nStyle: photo.\nText: none', 'นักสืบสาวต้องไขคดีฆาตกรรมในห้องสมุดที่ปิดตาย ผู้ต้องสงสัยทุกคนมีข้อแก้ตัว', { genres: ['Mystery'] }),
  book(10, id(7), 'แม่มดแห่งความเงียบ', 10, 'light_novel', 'People: 1 girl, short brown hair, green eyes, witch hat, black robe, holding a staff, shy.\nSetting: castle, books, stars, night sky.\nColors: purple, blue.\nStyle: illustration.\nText: none', 'โมนิกา แม่มดผู้ใช้เวทไร้เสียงเพียงหนึ่งเดียวในโลก ขี้อายจนพูดต่อหน้าคนไม่ได้ ต้องแฝงตัวเข้าโรงเรียนเพื่อคุ้มกันเจ้าชาย', { genres: ['Fantasy'] }),
  book(11, id(8), 'ร้านกาแฟแมวดำ', 2, 'novel', 'People: 1 boy, short black hair, glasses, apron, holding a cup of coffee, smiling.\nSetting: cafe, black cat, coffee cups, window.\nColors: brown, orange.\nStyle: illustration.\nText: none', 'ชายหนุ่มลาออกจากงานมาเปิดร้านกาแฟเล็กๆ กับแมวดำที่พูดได้ ลูกค้าแต่ละคนพาเรื่องราวของตัวเองเข้ามา', { genres: ['Slice of Life'] }),
  book(12, id(9), 'คุณนางฟ้าข้างห้อง (มังงะ)', 4, 'manga', 'People: 1 girl, long blonde hair, apron, sitting on a sofa, holding a cushion, smiling.\nSetting: sofa, living room.\nColors: yellow, pink.\nStyle: illustration.\nText: none', ANGEL_STORY, { genres: ['Romance'] }),
  // No cover description yet.
  book(13, id(10), 'เกิดใหม่เป็นสไลม์', 1, 'light_novel', null, 'พนักงานบริษัทวัยสามสิบเจ็ดถูกแทงตายแล้วไปเกิดใหม่เป็นสไลม์ในต่างโลก พร้อมสกิลกลืนกินทุกอย่าง', { genres: ['Fantasy', 'Isekai'] }),
]
const OWNER_QUESTION = 'ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ'
const q = (description, extra = {}) => ({ description, cover: '', story: '', itemType: null, genre: null, ...extra })
const top = (hits, n = 3) => hits.slice(0, n).map((h) => h.row.id)

// ---------------------------------------------------------------------------
console.log('== D1. Reading a description')
{
  const t = coverTokens('People: 1 girl, long blonde hair, blue eyes, red dress, sitting on a couch.\nColors: yellow, white')
  check('cover tokens: words are canonical (couch -> sofa, sitting -> sit)', t.includes('sofa') && t.includes('sit') && t.includes('girl') && !t.includes('couch'), t)
  check('cover tokens: colours attach to what they describe', t.includes('hair:blonde') && t.includes('hair:long') && t.includes('eye:blue') && !t.includes('hair:blue') && !t.includes('eye:blonde') && !t.includes('hair:yellow'), t)
  check('yellow or golden hair is blonde hair', coverTokens('a woman with yellow hair').includes('hair:blonde') && coverTokens('golden hair').includes('hair:blonde'))
  const th = thaiCoverText(OWNER_QUESTION)
  check('Thai cover words become English: the owner\'s question', /yellow hair/.test(th) && /girl/.test(th) && /sit/.test(th) && /sofa/.test(th), th)
  const tokens = coverTokens(th)
  check('…and read as tokens: girl, hair:blonde, sit, sofa', ['girl', 'hair:blonde', 'sit', 'sofa'].every((x) => tokens.includes(x)), tokens)
  check('"ผม" alone is "I", not hair', !/hair/.test(thaiCoverText('ผมกำลังตามหานิยายเรื่องหนึ่ง')), thaiCoverText('ผมกำลังตามหานิยายเรื่องหนึ่ง'))
  check('Thai: eye colour, clothes colour, objects', (() => {
    const s = thaiCoverText('ผู้ชายตาสีแดง ชุดดำ ถือดาบ ยืนหน้าปราสาท')
    return /red eyes/.test(s) && /black dress/.test(s) && /sword/.test(s) && /castle/.test(s) && /boy/.test(s)
  })(), thaiCoverText('ผู้ชายตาสีแดง ชุดดำ ถือดาบ ยืนหน้าปราสาท'))
  check('trigrams stay inside a word run', JSON.stringify(trigrams('นางฟ้า ab')) === JSON.stringify(['นาง', 'างฟ', 'งฟ้', 'ฟ้า', 'ab']), trigrams('นางฟ้า ab'))
  check('the reason on a card, Thai and English', coverReason(['girl', 'hair', 'hair:blonde', 'sit', 'sofa'], 'th') === 'ปก: ผู้หญิง ผมบลอนด์ นั่ง โซฟา' && coverReason(['girl', 'hair:blonde', 'sofa'], 'en') === 'Cover: girl, blonde hair, sofa', [coverReason(['girl', 'hair', 'blonde', 'hair:blonde', 'sit', 'sofa'], 'th'), coverReason(['girl', 'hair:blonde', 'sofa'], 'en')])

  const tidy = tidyDescription('Here is the description:\n**People:** 1 girl, long blonde hair.\nSetting: sofa\nColors: yellow\nStyle: illustration.\nText: "SPY ROOM" in English letters.\nI hope this helps!')
  check('the vision model\'s answer is cut down to the five lines', tidy === 'People: 1 girl, long blonde hair.\nSetting: sofa\nColors: yellow\nStyle: illustration.\nText: SPY ROOM', tidy)
  check('an answer without the shape is refused', tidyDescription('This is a book cover with a girl.') === null)
  check('an echoed instruction is not kept as text', /Text: none$/.test(tidyDescription('People: 1 boy\nSetting: sea\nText: the large text in English letters, if there is any.')))
  check('the instruction repeated back is not a description', tidyDescription('People: the number of people, then each person: girl, boy, woman or man; hair (for example "long blonde hair")\nSetting: the objects and the place (for example sofa)') === null)
  check('the vision prompt forbids guessing the title and naming characters', /Do not guess the title/.test(VISION_PROMPT) && /Do not name any character/.test(VISION_PROMPT))
  check('a smaller copy of the cover is tried first on hosts that serve one', coverSources('https://fs.lnwfile.com/_/fs/_raw/iv/yd/hb.png')[0] === 'https://fs.lnwfile.com/_/fs/_max/600/800/iv/yd/hb.png' && coverSources('https://x.test/a.jpg').length === 1)
  const row = toCatalogRow({ id: 'b', title: ' T 1 ', volume_number: '1.5', item_type: 'novel', edition_type: 'regular', cover_url: '', synopsis: '<p>เรื่อง&nbsp;ย่อ</p>', publisher: null, series: { id: 's', title: 'T', description: 'ซีรีส์', publisher: { name: 'P' }, series_genres: [{ genre: { name: 'Romance' } }] } })
  check('a catalog row: clean synopsis, numbers, publisher and genres from the series', row.synopsis === 'เรื่อง ย่อ' && row.volume === 1.5 && row.publisher === 'P' && row.genres[0] === 'Romance' && row.edition === null && row.cover_url === null && row.title === 'T 1', row)
  check('a book without a synopsis is found through its series', toCatalogRow({ id: 'b', title: 'T', series: { id: 's', title: 'T', description: 'เรื่องของซีรีส์' } }).synopsis === 'เรื่องของซีรีส์')
}

// ---------------------------------------------------------------------------
console.log('== D2. Ranking over the fixture (words only)')
const index = buildDescribeIndex(FIXTURE)
{
  check('index info: books, described, types', index.info.books === 13 && index.info.described === 12 && index.info.types.light_novel === 8 && index.info.types.manga === 1 && index.info.embeddings === false, index.info)

  const owner = await index.search(q(OWNER_QUESTION, { cover: 'girl, blonde hair, sitting, sofa', story: 'romance', itemType: 'novel', genre: 'Romance' }))
  check('the owner\'s question: volume 4 of the light novel is first', owner.hits[0]?.row.id === id(103), owner.hits.map((h) => [h.row.title, h.score.toFixed(2)]))
  check('…"novel" also finds light novels, and leaves the manga out', owner.hits.every((h) => h.row.item_type !== 'manga'))
  check('…the limited edition with the same cover is not a second card', owner.hits.filter((h) => h.row.cover_url === 'https://covers.test/3.jpg').length === 1)
  check('…the reason names what matched on the cover', ['girl', 'hair:blonde', 'sit', 'sofa'].every((t) => owner.hits[0].coverTerms.includes(t)), owner.hits[0]?.coverTerms)
  check('…at most 6 candidates, at most 3 volumes of one series', owner.hits.length <= 6 && owner.hits.filter((h) => h.row.series_id === ANGEL).length <= 3)

  const bare = await index.search(q(OWNER_QUESTION))
  check('the same question when the model extracted nothing: still in the top 3', top(bare.hits).includes(id(103)), bare.hits.map((h) => h.row.title))

  const any = await index.search(q('girl with blonde hair sitting on a sofa'))
  check('without a type the manga volume is a candidate too', top(any.hits, 6).includes(id(112)) && top(any.hits).includes(id(103)), any.hits.map((h) => h.row.title))

  const story = await index.search(q('เรื่องที่พระเอกอยู่คนเดียว แล้วนางฟ้าของโรงเรียนที่อยู่ห้องข้างๆ มาทำอาหารดูแลให้', { itemType: 'light_novel' }))
  check('a story in Thai: the series is found', story.hits[0]?.row.series_id === ANGEL && story.hits[0].storyScore > 0, story.hits.map((h) => [h.row.title, h.score.toFixed(2)]))
  check('…once: a story matches a series, not each volume', story.hits.filter((h) => h.row.series_id === ANGEL).length === 1)
  check('…with the part of the synopsis that matched', typeof story.hits[0]?.snippet === 'string' && story.hits[0].snippet.length <= 70 && /นางฟ้า|ห้องข้าง|ทำอาหาร/.test(story.hits[0].snippet), story.hits[0]?.snippet)

  const en = await index.search(q('a woman with long black hair lying on a bed with a snake'))
  check('an English cover description: the right novel is first', en.hits[0]?.row.id === id(107), en.hits.map((h) => h.row.title))
  const desert = await index.search(q('looking for a romance novel, the cover has a blonde woman on a white horse in the desert', { cover: 'blonde woman, white horse, desert' }))
  check('another English cover: top 3', top(desert.hits).includes(id(108)), desert.hits.map((h) => h.row.title))
  const witch = await index.search(q('ปกเป็นเด็กผู้หญิงผมสั้นสีน้ำตาล ใส่หมวกแม่มด ถือไม้เท้า'))
  check('a Thai cover description of another book: top 3', top(witch.hits).includes(id(110)), witch.hits.map((h) => h.row.title))
  const slime = await index.search(q('พนักงานบริษัทตายแล้วไปเกิดใหม่เป็นสไลม์ในต่างโลก'))
  check('a book with no cover description is still found by its story', slime.hits[0]?.row.id === id(113), slime.hits.map((h) => h.row.title))

  const none = await index.search(q('นิยายเกี่ยวกับนักบินอวกาศที่เปิดร้านซูชิบนดาวอังคาร ปกเป็นหุ่นยนต์สีม่วงขี่จักรยาน', { cover: 'purple robot riding a bicycle', story: 'astronaut sushi restaurant on Mars' }))
  check('a description that fits nothing: no candidates', none.hits.length === 0, none.hits.map((h) => [h.row.title, h.coverScore.toFixed(2), h.storyScore.toFixed(2)]))
  const vague = await index.search(q('a girl'))
  check('one common word is not a match', vague.hits.length === 0, vague.hits.map((h) => h.row.title))
  check('the search says which sides were asked', owner.asked.cover && owner.asked.story && owner.embeddings === false)
}

// ---------------------------------------------------------------------------
console.log('== D3. Embeddings')
{
  // A toy embedder: one dimension per concept, so "meaning" is shared across languages.
  const CONCEPTS = [/sofa|couch|โซฟา/i, /blonde|yellow hair|ผมสีเหลือง|ผมทอง/i, /snake|งู/i, /desert|ทะเลทราย/i, /spy|สายลับ/i, /angel|นางฟ้า/i, /slime|สไลม์/i, /coffee|cafe|กาแฟ/i, /witch|แม่มด/i, /sword|ดาบ/i]
  const toy = (text) => CONCEPTS.map((re) => (re.test(text) ? 1 : 0.02))
  const rows = FIXTURE.map((r) => ({ ...r, cover_vec: r.cover ? Float32Array.from(unit(toy(r.cover))) : null, story_vec: r.synopsis ? Float32Array.from(unit(toy(r.synopsis))) : null }))
  function unit(v) {
    const len = Math.hypot(...v) || 1
    return v.map((x) => x / len)
  }
  let calls = 0
  const withEmbed = buildDescribeIndex(rows, { embed: async (texts) => (calls++, texts.map(toy)) })
  check('index info says embeddings are on', withEmbed.info.embeddings === true)
  // Words a lexical search cannot connect: "espionage" is not in any description.
  const spy = await withEmbed.search(q('a story about spy girls', { story: 'spy' }))
  check('a query in another language is matched by meaning', spy.embeddings === true && spy.hits[0]?.row.id === id(105) && calls === 1, spy.hits.map((h) => h.row.title))
  const both = await withEmbed.search(q(OWNER_QUESTION, { cover: 'girl, blonde hair, sitting, sofa', itemType: 'novel' }))
  check('words and embeddings together: the owner\'s book is still first', both.hits[0]?.row.id === id(103), both.hits.map((h) => [h.row.title, h.score.toFixed(2)]))

  const broken = buildDescribeIndex(rows, { embed: async () => { throw new Error('ollama is down') } })
  const fallback = await broken.search(q(OWNER_QUESTION, { cover: 'girl, blonde hair, sitting, sofa', itemType: 'novel' }))
  check('the embedder fails: the search answers from words alone', fallback.embeddings === false && fallback.hits[0]?.row.id === id(103), fallback.hits.map((h) => h.row.title))
  const slow = buildDescribeIndex(rows, { embed: () => new Promise((r) => setTimeout(() => r([toy(''), toy('')]), 400)), embedTimeoutMs: 40 })
  const t0 = Date.now()
  const late = await slow.search(q('a woman with long black hair lying on a bed with a snake'))
  check('the embedder is slow: words alone after the timeout', late.embeddings === false && late.hits[0]?.row.id === id(107) && Date.now() - t0 < 350, Date.now() - t0)
  const noVectors = buildDescribeIndex(FIXTURE, { embed: async () => { throw new Error('must not be called') } })
  check('no stored vectors: the embedder is never asked', noVectors.info.embeddings === false && (await noVectors.search(q('a girl with blonde hair on a sofa'))).embeddings === false)
  const v = [3, 4, 0]
  check('vectors are stored unit-length and read back', Math.abs(decodeVector(encodeVector(v))[0] - 0.6) < 1e-6 && Math.abs(decodeVector(encodeVector(v))[1] - 0.8) < 1e-6)
}

// ---------------------------------------------------------------------------
console.log('== D4. The index files')
{
  check('no folder: no index', loadDescribeData(path.join(os.tmpdir(), 'describe-test-missing-' + Date.now())) === null)
  const dir = tmp()
  const f = files(dir)
  check('an empty folder: no index', loadDescribeData(dir) === null && (await openDescribeIndex({ dir, ollamaUrl: null })) === null)
  const plain = ({ cover, cover_vec, story_vec, ...r }) => r
  fs.writeFileSync(f.catalog('light_novel'), FIXTURE.filter((r) => r.item_type === 'light_novel').map((r) => JSON.stringify(plain(r))).join('\n') + '\n')
  fs.writeFileSync(f.catalog('novel'), FIXTURE.filter((r) => r.item_type === 'novel').map((r) => JSON.stringify(plain(r))).join('\n') + '\n')
  fs.writeFileSync(f.series, [{ id: ANGEL, title: 'คุณนางฟ้าข้างห้อง' }, { id: id(2), title: 'SPY ROOM สไปรูม' }].map((r) => JSON.stringify(r)).join('\n') + '\n')
  for (const r of FIXTURE.filter((x) => x.cover && x.item_type !== 'manga' && x.id !== id(104))) appendJsonl(f.covers, { url: r.cover_url, description: r.cover, model: 'qwen2.5vl:3b' })
  // A stub row for a described cover must not replace it; a stub-only cover is not searchable; a torn last line is skipped.
  appendJsonl(f.covers, { url: 'https://covers.test/3.jpg', description: 'People: unknown\nColors: yellow', model: 'stub' })
  appendJsonl(f.covers, { url: 'https://covers.test/13.jpg', description: 'People: unknown\nColors: blue', model: 'stub' })
  fs.appendFileSync(f.covers, '{"url":"https://covers.test/99.jpg","descr')
  const angel4 = FIXTURE.find((r) => r.id === id(103))
  appendJsonl(f.embeddings, { k: embedKey('bge-m3', coverEmbedText(angel4.cover)), m: 'bge-m3', v: encodeVector([1, 0, 0]) })
  appendJsonl(f.embeddings, { k: embedKey('other-model', 'x'), m: 'other-model', v: encodeVector([1, 0, 0]) })

  const data = loadDescribeData(dir)
  check('loader: every book of both types, once', data.rows.length === 12 && data.types.sort().join() === 'light_novel,novel', [data.rows.length, data.types])
  const r4 = data.rows.find((r) => r.id === id(103))
  check('loader: the description is joined by cover URL, the real model wins over the stub', r4.cover === angel4.cover && data.rows.find((r) => r.id === id(104)).cover === angel4.cover)
  check('loader: a stub description is not searchable, and is counted', data.rows.find((r) => r.id === id(113)).cover === null && data.stubCovers === 1, data.stubCovers)
  check('loader: vectors are joined by text, only for the right model', r4.cover_vec instanceof Float32Array && r4.cover_vec[0] === 1 && data.vectors === 2 && data.rows.find((r) => r.id === id(105)).cover_vec === null, data.vectors)
  check('loader: the embed text of a cover leaves the printed text out', !/Text:/.test(coverEmbedText(angel4.cover)) && storyEmbedText({ title: 'T', synopsis: null }) === null)

  // Ollama that has no embedding model: words only.
  const noModel = await openDescribeIndex({ dir, ollamaUrl: 'http://ollama.test', doFetch: async () => new Response(JSON.stringify({ models: [{ name: 'qwen3:8b' }] })) })
  check('bge-m3 not pulled: the index opens with words only', noModel.embed === null && noModel.summary.embeddings === null && noModel.summary.books === 12 && noModel.summary.cover_descriptions === 11, noModel.summary)
  const found = await noModel.index.search(q(OWNER_QUESTION))
  check('…and still finds the owner\'s book from disk', top(found.hits).includes(id(103)), found.hits.map((h) => h.row.title))
  const down = await openDescribeIndex({ dir, ollamaUrl: 'http://ollama.test', doFetch: async () => { throw new Error('ECONNREFUSED') } })
  check('Ollama down at start: words only', down.embed === null && down.titles !== null)
  const asked = []
  const withModel = await openDescribeIndex({
    dir,
    ollamaUrl: 'http://ollama.test',
    doFetch: async (url, init) => {
      if (String(url).endsWith('/api/tags')) return new Response(JSON.stringify({ models: [{ name: 'bge-m3:latest' }] }))
      asked.push(JSON.parse(init.body))
      return new Response(JSON.stringify({ embeddings: JSON.parse(init.body).input.map(() => [1, 0, 0]) }))
    },
  })
  const viaEmbed = await withModel.index.search(q('something only the vector knows', { cover: 'zzz' }))
  check('bge-m3 pulled: the query is embedded on the CPU (num_gpu 0)', withModel.summary.embeddings === 'bge-m3' && asked.length === 1 && asked[0].options.num_gpu === 0 && asked[0].model === 'bge-m3' && viaEmbed.embeddings === true, asked[0])
  check('…and the stored vector decides', viaEmbed.hits[0]?.row.series_id === ANGEL, viaEmbed.hits.map((h) => h.row.title))
  fs.rmSync(dir, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
console.log('== D5. The pipeline')
{
  const dir = tmp()
  const f = files(dir)
  const rows = FIXTURE.filter((r) => r.item_type !== 'manga')
  const queue = coverQueue(rows, { first: [id(7)], sample: 4 })
  check('queue: one entry per cover, the pinned series first, then a fixed sample', queue.length === 5 && queue[0].url === 'https://covers.test/10.jpg' && new Set(queue.map((c) => c.url)).size === 5, queue.map((c) => c.url))
  check('queue: the same order every time, and the sample is a prefix of the full run', JSON.stringify(coverQueue(rows, { first: [id(7)], sample: 4 })) === JSON.stringify(queue) && JSON.stringify(coverQueue(rows).slice(0, 3).map((c) => c.url)) === JSON.stringify(coverQueue(rows, { sample: 3 }).map((c) => c.url)))
  const full = coverQueue(rows)
  check('queue: 11 distinct covers for 12 books', full.length === 11)

  const logs = []
  const seen = []
  const base = {
    dir,
    model: 'vision-test',
    log: (l) => logs.push(l),
    health: async () => ({ running: false }),
    getImage: async (url) => {
      if (url.endsWith('/7.jpg')) throw new Error('HTTP 404')
      return { jpeg: Buffer.from(url), width: 300, height: 448 }
    },
    describe: async (jpeg) => (seen.push(jpeg.toString()), { description: `People: 1 girl\nSetting: ${jpeg.toString().slice(-6)}`, ms: 5 }),
  }
  const first = await runCovers({ ...base, queue: full, limit: 4 })
  check('covers: a limited run describes that many', first.done + first.failed === 4 && readJsonl(f.covers).length === first.done, first)
  const second = await runCovers({ ...base, queue: full })
  check('covers: the next run continues where it stopped', second.skipped === first.done && second.done + second.failed === 11 - first.done && readJsonl(f.covers).length === 10 && new Set(seen).size === seen.length, [second, seen.length])
  check('covers: a failed cover is recorded and the run goes on', readJsonl(f.failed).some((r) => r.url.endsWith('/7.jpg') && /404/.test(r.error)) && first.failed + second.failed === 1)
  const third = await runCovers({ ...base, queue: full })
  check('covers: a third run retries the failed cover once more, then gives up on it', third.done === 0 && third.failed === 1 && (await runCovers({ ...base, queue: full })).failed === 0 && readJsonl(f.failed).length === 2)
  const again = await runCovers({ ...base, queue: full, retryFailed: true, getImage: async (url) => ({ jpeg: Buffer.from(url), width: 1, height: 1 }) })
  check('covers: --retry-failed tries it again', again.done === 1 && readJsonl(f.covers).length === 11)
  check('covers: progress lines show the count and the time left', logs.some((l) => /\[\s*\d+\/\d+\].*left/.test(l)) && logs.some((l) => /already described/.test(l)), logs.slice(0, 3))

  // The chat server is busy for the first two looks: the run waits, then describes.
  const dir2 = tmp()
  let looks = 0
  const waited = await runCovers({ ...base, dir: dir2, queue: full.slice(0, 2), pollMs: 20, health: async () => ({ running: true, busy: ++looks <= 2 }), log: (l) => logs.push(l) })
  check('covers: waits while the chat server is answering', waited.done === 2 && waited.waitedMs >= 30 && looks >= 4 && logs.some((l) => /chat server is answering/.test(l)), [waited, looks])

  // Stub descriptions are placeholders: the real model replaces them.
  const dir3 = tmp()
  await runCovers({ ...base, dir: dir3, model: 'stub', queue: full.slice(0, 3), describe: async () => ({ description: 'People: unknown\nColors: red', ms: 0 }) })
  const real = await runCovers({ ...base, dir: dir3, queue: full.slice(0, 3) })
  check('covers: the real model replaces stub descriptions', real.done === 3 && real.skipped === 0 && readJsonl(files(dir3).covers).length === 6)
  const stopped = new AbortController()
  stopped.abort()
  check('covers: a stopped run does nothing more', (await runCovers({ ...base, dir: tmp(), queue: full, signal: stopped.signal })).done === 0)

  // Embeddings
  const batches = []
  const embed = async (texts) => (batches.push(texts.length), texts.map((t) => [t.length, 1, 0]))
  const e1 = await runEmbeddings({ dir, rows, model: 'embed-test', embed, log: () => {}, batch: 4 })
  const wanted = 11 + rows.filter((r) => r.synopsis).length - 0
  check('embeddings: every cover description and synopsis once', e1.done === readJsonl(f.embeddings).length && e1.done === new Set(readJsonl(f.embeddings).map((r) => r.k)).size && e1.done >= 18 && batches.every((n) => n <= 4), [e1.done, wanted])
  const e2 = await runEmbeddings({ dir, rows, model: 'embed-test', embed, log: () => {} })
  check('embeddings: a second run has nothing to do', e2.done === 0 && e2.remaining === 0)
  const e3 = await runEmbeddings({ dir, rows, model: 'another-model', embed, log: () => {} })
  check('embeddings: another model is embedded separately', e3.done === e1.done)
  for (const d of [dir, dir2, dir3]) fs.rmSync(d, { recursive: true, force: true })
}

// ---------------------------------------------------------------------------
console.log('== D6. The tool')
{
  const names = (specs) => specs.map((t) => t.name)
  check('not offered without an index: the Edge Function keeps its nine tools', toolSpecs().length === 9 && !names(toolSpecs()).includes('find_by_description') && toolDefinitions().length === 9)
  check('offered with an index', toolSpecs({ describe: true }).length === 10 && names(toolSpecs({ describe: true })).at(-1) === 'find_by_description' && toolDefinitions(true, { describe: true }).every((t) => t.strict === true))
  const spec = toolSpecs({ describe: true }).at(-1)
  check('schema: description, cover, story, item_type, genre, all required (strict)', JSON.stringify(spec.schema.required) === JSON.stringify(['description', 'cover', 'story', 'item_type', 'genre']) && spec.schema.additionalProperties === false)

  const db = fakeDb()
  const ctx = { db, userId: null, today: '2026-12-22', lang: 'th', describe: index }
  const input = { description: OWNER_QUESTION, cover: 'girl, blonde hair, sitting, sofa', story: 'romance', item_type: 'novel', genre: 'Romance' }
  const out = await runTool('find_by_description', input, ctx)
  const r = out.result
  check('result: candidates with id, title, volume, type, reason and path', !out.isError && r.candidates.length >= 1 && r.candidates.length <= 6 && r.candidates.every((c) => c.id && c.title && c.type && c.matched && c.path === `/book/${c.id}`), r)
  check('result: the owner\'s book, volume 4 of the light novel, is first', r.candidates[0].id === id(103) && r.candidates[0].volume === 4 && r.candidates[0].type === 'light_novel')
  check('result: the note asks for confirmation and forbids certainty', /not (a )?certain/.test(r.note) && /cover/.test(r.note) && ['one_likely', 'several_possible'].includes(r.match), r.note)
  check('result: says what the index does not cover', /13 indexed books|12 of 13/.test(r.coverage) === true || /Only 12 of 13/.test(r.coverage), r.coverage)
  check('result: small enough for an 8K window, and it names two candidates at most so the reply cannot list six', JSON.stringify(r).length < 2200, JSON.stringify(r).length)
  check('cards: book cards, at most 6, with valid paths and covers', out.cards.length === r.cards_shown && out.cards.length <= 6 && r.candidates.length <= 2 && out.cards.length - r.candidates.length === (r.also_shown_as_cards_only ?? 0) && out.cards.every((c) => c.kind === 'book' && validateAppPath(c.path).ok && c.coverUrl && c.id))
  check('cards: the subtitle is the reason, in the visitor\'s language', out.cards[0].subtitle === 'ปก: ผู้หญิง ผมบลอนด์ นั่ง โซฟา' && out.cards[0].volume === 4 && out.cards[0].itemType === 'light_novel' && !('shelf' in out.cards[0]), out.cards[0])
  const enOut = await runTool('find_by_description', { description: 'a woman with long black hair lying on a bed with a snake', cover: null, story: null, item_type: null, genre: null }, { ...ctx, lang: 'en' })
  check('cards: English reason for an English question; one clear match', /^Cover: /.test(enOut.cards[0].subtitle) && enOut.result.match === 'one_likely' && /probably/.test(enOut.result.note), [enOut.cards[0]?.subtitle, enOut.result.match])
  const storyOut = await runTool('find_by_description', { description: 'เรื่องที่พระเอกอยู่คนเดียว แล้วนางฟ้าของโรงเรียนที่อยู่ห้องข้างๆ มาทำอาหารดูแลให้', cover: null, story: null, item_type: null, genre: null }, ctx)
  check('cards: a story match shows the synopsis', /^เรื่องย่อ: /.test(storyOut.cards[0].subtitle) && storyOut.cards[0].subtitle.length <= 110, storyOut.cards[0]?.subtitle)

  const noneOut = await runTool('find_by_description', { description: 'หุ่นยนต์สีม่วงขี่จักรยานบนดาวอังคาร', cover: 'purple robot riding a bicycle on Mars', story: null, item_type: null, genre: null }, ctx)
  check('nothing fits: match none, no cards, the note says to ask one question', noneOut.result.match === 'none' && noneOut.result.candidates.length === 0 && noneOut.cards.length === 0 && /ask one short question/.test(noneOut.result.note) && /memory/.test(noneOut.result.note), noneOut.result)

  const signedIn = await runTool('find_by_description', input, { ...ctx, userId: USER, db: fakeDb({ collection: { [id(103)]: 'owned' } }) })
  check('signed in: the card carries the shelf status', signedIn.cards[0].shelf === 'owned', signedIn.cards[0])

  const noIndex = await runTool('find_by_description', input, { db, userId: null, today: '2026-12-22', lang: 'th' })
  check('no index: an error the model can act on, no cards', noIndex.isError === true && /not available/.test(noIndex.result.error) && !noIndex.cards)
  const noCovers = await runTool('find_by_description', input, { ...ctx, describe: buildDescribeIndex(FIXTURE.map((r) => ({ ...r, cover: null }))) })
  check('an index without cover descriptions says so plainly', /No cover has been described yet/.test(noCovers.result.coverage), noCovers.result.coverage)
  const novelsOnly = await runTool('find_by_description', input, { ...ctx, describe: buildDescribeIndex(FIXTURE.filter((r) => r.item_type !== 'manga')) })
  check('an index without manga says manga cannot be found this way', /manga cannot be found/.test(novelsOnly.result.coverage), novelsOnly.result.coverage)

  const lenient = await runTool('find_by_description', { description: OWNER_QUESTION, item_type: 'Light Novel' }, ctx, { lenient: true })
  check('a small model leaves fields out: repaired and run', !lenient.isError && lenient.result.candidates[0].id === id(103), lenient.result)
  const strict = await runTool('find_by_description', { description: OWNER_QUESTION }, ctx)
  check('the same input is refused on the strict (Claude) path', strict.isError === true && 'INVALID_JSON' in strict.result)
  const empty = await runTool('find_by_description', { description: 'x', cover: null, story: null, item_type: null, genre: null }, ctx)
  check('an empty description is refused with a readable error', empty.isError === true && /description/.test(empty.result.error))

  // Prompts
  check('the prompts say when to use it, to confirm by the cover, and never to claim certainty', [DESCRIBE_RULES, DESCRIBE_RULES_LOCAL].every((p) => /find_by_description/.test(p) && /cover/.test(p) && /never certain/.test(p) && /tool/.test(p) && /ask/i.test(p)))
  check('the base prompts do not mention the tool (no index, no rule)', !/find_by_description/.test(SYSTEM_PROMPT) && !/find_by_description/.test(SYSTEM_PROMPT_LOCAL))
  check('the condensed prompt did not grow', SYSTEM_PROMPT_LOCAL.length <= 7520 && DESCRIBE_RULES_LOCAL.length < 1000, [SYSTEM_PROMPT_LOCAL.length, DESCRIBE_RULES_LOCAL.length])

  // The loop, end to end, with a scripted provider.
  function scripted(steps, extra = {}) {
    const starts = []
    return {
      starts,
      provider: {
        name: 'scripted',
        model: 'test',
        isFinalError: () => false,
        ...extra,
        start(init) {
          starts.push(init)
          const results = []
          let i = 0
          return {
            async turn({ onText }) {
              const step = steps[i++] ?? { text: 'จบ' }
              if (step.text) onText(step.text)
              return { stop: step.tool ? 'tool_use' : 'end', toolCalls: step.tool ? [{ id: `c${i}`, name: step.tool, input: step.input }] : [], usage: { input: 1, output: 1, cache_read: 0, cache_write: 0 } }
            },
            toolResults(r) {
              results.push(...r)
              starts.at(-1).results = results
            },
            reject() {},
            ...(extra.routeDescriptions ? { seed: (call, result) => (starts.at(-1).seeded = { call, result }) } : {}),
          }
        },
      },
    }
  }
  const ask = (text) => ({ turns: [{ role: 'user', text }], page: { path: '/' }, locale: 'th-TH' })
  const run = async (s, deps = {}) => {
    const events = []
    await runChat(ask(OWNER_QUESTION), { provider: s.provider, db: fakeDb(), userId: null, now: () => NOW, ...deps }, (e) => events.push(e))
    return events
  }
  const s1 = scripted([{ tool: 'find_by_description', input }, { text: 'น่าจะเป็นเล่มนี้ ลองดูปกว่าใช่ไหม' }])
  const e1 = await run(s1, { describe: index })
  check('loop: status, cards, text, done', e1.map((e) => e.type).join() === 'status,cards,delta,done' && e1[0].label === 'กำลังหาจากคำบรรยาย…', e1.map((e) => e.type))
  check('loop: the volume 4 card reaches the visitor', e1[1].cards.some((c) => c.id === id(103) && c.volume === 4 && c.path === `/book/${id(103)}`))
  check('loop: with an index the model gets the tool and the rules', s1.starts[0].tools.length === 10 && s1.starts[0].system === withDescribeRules(SYSTEM_PROMPT, DESCRIBE_RULES) && s1.starts[0].system.includes(DESCRIBE_RULES) && s1.starts[0].system.indexOf(DESCRIBE_RULES) < s1.starts[0].system.indexOf('# Scope') && withDescribeRules(SYSTEM_PROMPT_LOCAL, DESCRIBE_RULES_LOCAL).length === SYSTEM_PROMPT_LOCAL.length + DESCRIBE_RULES_LOCAL.length + 2)
  check('loop: the tool result is what the model reads', JSON.parse(s1.starts[0].results[0].content).candidates[0].id === id(103) && s1.starts[0].results[0].isError === false)
  const s2 = scripted([{ text: 'ok' }])
  await run(s2)
  check('loop: without an index neither the tool nor the rules are sent', s2.starts[0].tools.length === 9 && s2.starts[0].system === SYSTEM_PROMPT)
  const s3 = scripted([{ tool: 'find_by_description', input }, { text: 'ไม่พบ' }])
  const e3 = await run(s3)
  check('loop: a model that calls it anyway gets an error result, the reply still ends', e3.at(-1).type === 'done' && s3.starts[0].results[0].isError === true && !e3.some((e) => e.type === 'cards'))
  // A small model answers a description from memory: the loop searches first.
  check('a description is recognised: no title, or the cover', ['จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกอยู่ห้องติดกับนางเอก', OWNER_QUESTION, "I can't remember the title, the hero is a baker", 'I forgot the name of a manga with a red dragon on the cover', 'นึกชื่อไม่ออก เรื่องที่มีแมวพูดได้'].every(looksLikeDescription))
  check('ordinary questions are not', !['มี Frieren เล่ม 5 ไหม', 'แนะนำนิยายโรแมนติกหน่อย', 'เรื่องนี้ปกติออกเดือนละเล่มไหม', 'ช่วยปกป้องข้อมูลยังไง', 'What is new this week?', 'Do you have Witch Watch?', 'How do I recover my account'].some(looksLikeDescription))
  check('words about a cover are told apart from a story', aboutCover(OWNER_QUESTION) && aboutCover('the cover shows a cat') && !aboutCover('พระเอกปกป้องนางเอกตามปกติ') && !aboutCover('a boy discovers a hidden world'))
  const s4 = scripted([{ text: 'น่าจะเป็นเล่มนี้ ลองดูปกว่าใช่ไหม' }], { routeDescriptions: true })
  const e4 = await run(s4, { describe: index })
  check('routed: the search runs before the model, the cards arrive, the model reads the result', e4.map((e) => e.type).join() === 'status,cards,delta,done' && e4[1].cards.some((c) => c.id === id(103)) && s4.starts[0].seeded.call.name === 'find_by_description' && JSON.parse(s4.starts[0].seeded.result.content).candidates.length > 0, e4.map((e) => e.type))
  const s5 = scripted([{ text: 'ok' }], { routeDescriptions: true })
  const e5 = []
  await runChat(ask('มี Frieren เล่ม 5 ไหม'), { provider: s5.provider, db: fakeDb(), userId: null, now: () => NOW, describe: index }, (e) => e5.push(e))
  check('routed: an ordinary question goes straight to the model', e5.map((e) => e.type).join() === 'delta,done' && !s5.starts[0].seeded)
  const s6 = scripted([{ text: 'ok' }], { routeDescriptions: true })
  const e6 = await run(s6)
  check('routed: nothing is routed without an index', e6.map((e) => e.type).join() === 'delta,done' && !s6.starts[0].seeded)
  const e7 = await run(scripted([{ text: 'ok' }]), { describe: index })
  check('routed: only for providers that ask for it (Claude decides for itself)', e7.map((e) => e.type).join() === 'delta,done')
  const story = await index.search({ description: 'หน้าปกเป็นพระเอกอยู่คนเดียว แล้วนางฟ้าของโรงเรียนที่อยู่ห้องข้างๆ มาทำอาหารดูแลให้' })
  check('words said about the cover are not matched against synopses', story.hits.every((h) => h.storyScore === 0), story.hits.map((h) => h.storyScore))

  const local = ollamaProvider({ model: 'x', numCtx: 8192 })
  check('the local provider routes descriptions and can be seeded', local.routeDescriptions === true && typeof local.start({ system: 's', context: 'c', turns: [{ role: 'user', text: 'x' }], tools: [] }).seed === 'function')
  check('the local provider uses the condensed rules, or the full ones with the full prompt', local.describePrompt === DESCRIBE_RULES_LOCAL && ollamaProvider({ model: 'x', numCtx: 8192, systemPrompt: SYSTEM_PROMPT }).describePrompt === DESCRIBE_RULES && local.tidyThai === true)

  // The local server passes its index on and reports it.
  const app = createChatApp({ model: 'qwen3:test', describe: { index, titles: null, summary: { books: 13, cover_descriptions: 12 } }, db: () => fakeDb(), verifyUser: async () => null, supabaseKey: 'k', fetch: async () => new Response('{}', { status: 500 }), log: () => {} })
  await listen(app.server)
  const health = await (await fetch(`http://127.0.0.1:${app.server.address().port}/health`)).json()
  check('the local server reports its index on /health', health.describe?.books === 13 && health.describe.cover_descriptions === 12, health.describe)
  app.server.closeAllConnections?.()
  await new Promise((r) => app.server.close(r))
  const core = fs.readFileSync(path.join(ROOT, 'supabase/functions/chat/core/describe.ts'), 'utf8')
  check('describe.ts stays host-neutral (no Deno, Node, fs or fetch)', !/\bDeno\.|from 'node:|\bprocess\.|\bfetch\(|\bBuffer\b/.test(core))
  check('the index folder is git-ignored', /^\.describe$/m.test(fs.readFileSync(path.join(ROOT, '.gitignore'), 'utf8')))
}

// ---------------------------------------------------------------------------
console.log('== D7. A misspelt title')
{
  const titles = buildTitleSuggester([
    { id: S.frierenManga, title: 'FRIEREN', original_title: null },
    { id: S.witch, title: 'WITCH WATCH', original_title: 'ウィッチウォッチ' },
    { id: id(301), title: 'WITCH HUNTER ขบวนการล่าแม่มด' },
    { id: id(302), title: 'ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว' },
    { id: id(303), title: 'BLUE FRIEND บลู เฟรนด์' },
  ])
  check('edit distance counts a swap as one', editDistance('freiren', 'frieren') === 1 && editDistance('wich', 'witch') === 1 && editDistance('abc', 'xyz', 2) === 3)
  check('"freiren" -> FRIEREN', titles.suggest('freiren')?.title === 'FRIEREN' && titles.suggest('freiren').search === 'frieren', titles.suggest('freiren'))
  check('"wich wach" -> WITCH WATCH (every word must fit the same title)', titles.suggest('wich wach')?.id === S.witch, titles.suggest('wich wach'))
  check('a correctly spelt title needs no suggestion', titles.suggest('frieren') === null && titles.suggest('witch watch') === null)
  check('an unknown word suggests nothing', titles.suggest('zzzzqqq') === null && titles.suggest('one piece') === null)
  check('a Thai title with a slip is matched by its trigrams', titles.suggest('ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไม่ได้')?.id === id(302), titles.suggest('ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไม่ได้'))

  // Foreign titles in Thai letters: by how they sound.
  const heard = buildTitleSuggester([
    { id: id(311), title: 'BLEACH เทพมรณะ' },
    { id: id(312), title: 'Bleach เทพมรณะ - Can’t fear your own world' },
    { id: id(313), title: 'SPYxFAMILY' },
    { id: id(314), title: 'One Week Family (วัน วีค แฟมิลี่)' },
    { id: id(315), title: 'มหาเวทย์ผนึกมาร', original_title: 'Jujutsu Kaisen' },
    { id: id(316), title: 'TOKYO GHOUL' },
  ])
  const named = { บลีช: 311, สปายแฟมิลี่: 313, จูจุตสึไคเซ็น: 315, โตเกียวกูล: 316 }
  check('a foreign title in Thai letters is found by its sound', Object.entries(named).every(([q, n]) => heard.suggest(q)?.id === id(n)), Object.keys(named).map((q) => heard.suggest(q)))
  check('…by ear only when asked in Thai', heard.heard('บลีช')?.search === 'BLEACH' && heard.heard('bleach') === null, heard.heard('บลีช'))
  check('…and an ordinary Thai title is not taken for one', ['แมวน้ำบิน', 'กระต่ายบนดวงจันทร์สีเงิน', 'บ้าน'].every((q) => heard.suggest(q) === null))
  check('a word that only a creator has is no title', onlyACreator(['ปาฏิหาริย์รัก by AKIRA Shoko', 'LE TOUR'], ['Akira', 'AKIRA Shoko'], 'Akira') === 'Akira')
  check('…a title that has it is, and so is an alias no creator has', onlyACreator(['Yamada-kun to Lv999'], ['YAMADA DAISY'], 'Yamada') === null && onlyACreator(['BERSERK'], [], 'เบอร์เซิร์ก') === null)

  const db = fakeDb()
  const ctx = { db, userId: null, today: '2026-12-22', lang: 'th', titles }
  const avail = await runTool('check_availability', { title: 'freiren', series_id: null, volume: 2 }, ctx)
  check('check_availability retries with the closest title and says so', avail.result.in_catalog === true && avail.result.series.title === 'FRIEREN' && /freiren/.test(avail.result.searched_instead) && /FRIEREN/.test(avail.result.searched_instead) && avail.result.asked_volume.in_catalog === true, avail.result)
  check('…two searches: as written, then corrected', db.calls.filter((c) => c.name === 'searchSeries').length === 2, db.calls.map((c) => c.name))
  const plain = await runTool('check_availability', { title: 'freiren', series_id: null, volume: 2 }, { ...ctx, titles: null })
  check('without the title list nothing changes (the Edge Function)', plain.result.in_catalog === false && !('searched_instead' in plain.result))
  const exact = await runTool('check_availability', { title: 'witch watch', series_id: null, volume: null }, ctx)
  check('a title that is found is not second-guessed', exact.result.in_catalog === true && !('searched_instead' in exact.result))
  const search = await runTool('search_catalog', { query: 'freiren 2', publisher: null, item_type: null, genre: null, status: null }, ctx)
  check('search_catalog retries too, keeping the volume number', search.result.match === 'good' && /FRIEREN/.test(search.result.searched_instead) && search.result.series[0].title === 'FRIEREN' && search.cards.length > 0, search.result)
  const nothing = await runTool('search_catalog', { query: 'zzzzqqq', publisher: null, item_type: null, genre: null, status: null }, ctx)
  check('nothing close: the plain "not found" result', nothing.result.match === 'none' && !('searched_instead' in nothing.result))
}

// ---------------------------------------------------------------------------
console.log('== D8. ครับ / ค่ะ leave the reply')
{
  check('particles are removed, "นะ" stays', tidyThai('มีในแคตตาล็อกครับ ลองดูได้เลยนะคะ สนใจเล่มไหนคะ') === 'มีในแคตตาล็อก ลองดูได้เลยนะ สนใจเล่มไหนคะ' && tidyThai('ได้เลยค่ะ') === 'ได้เลย' && tidyThai('ใช่ไหมคะ') === 'ใช่ไหม', tidyThai('มีในแคตตาล็อกครับ ลองดูได้เลยนะคะ สนใจเล่มไหนคะ'))
  check('other words are left alone', tidyThai('คะแนนเต็ม นะคะแนน English text') === 'คะแนนเต็ม นะคะแนน English text')
  const stream = (pieces, off = -1) => {
    const t = new ThaiTidy()
    let out = ''
    pieces.forEach((p, i) => {
      if (i === off) t.keepParticles()
      out += t.push(p)
    })
    return out + t.end()
  }
  const text = 'เล่ม 16 ออกแล้วครับ อยู่ในแคตตาล็อกแล้วนะคะ ดูรายละเอียดได้ที่หน้าเล่มค่ะ'
  const want = 'เล่ม 16 ออกแล้ว อยู่ในแคตตาล็อกแล้วนะ ดูรายละเอียดได้ที่หน้าเล่ม'
  check('streamed one character at a time', stream([...text]) === want, stream([...text]))
  check('streamed in odd pieces, a particle split across them', stream(['เล่ม 16 ออกแล้วคร', 'ับ อยู่ในแคตตาล็อกแล้วนะ', 'คะ ดูรายละเอียดได้ที่หน้าเล่มค่', 'ะ']) === want)
  check('"ครับผม" goes as a whole', stream([...'ได้เลยครับผม ลองดูนะ']) === 'ได้เลย ลองดูนะ', stream([...'ได้เลยครับผม ลองดูนะ']))
  check('English text passes through untouched and undelayed', (() => {
    const t = new ThaiTidy()
    return t.push('Volume 16 is out.') === 'Volume 16 is out.' && t.end() === ''
  })())
  check('switched off (a title contains a particle): nothing is changed or lost', stream(['สวัสดี', 'ครับ คุณพ่อ', 'ครับ'], 1) === 'สวัสดีครับ คุณพ่อครับ', stream(['สวัสดี', 'ครับ คุณพ่อ', 'ครับ'], 1))

  const han = (text, source = '', lang = 'th') => {
    const t = new ThaiTidy(lang)
    t.allowHan(source)
    let out = ''
    for (const ch of text) out += t.push(ch)
    return out + t.end()
  }
  check('the Chinese word for "ongoing" becomes Thai, other Chinese words go', han('มีหลายเรื่องที่กำลัง连载อยู่ และ連載中 ลองดู推荐ได้') === 'มีหลายเรื่องที่กำลังตีพิมพ์อยู่ และตีพิมพ์ ลองดูได้' && han('It is 连载 now, volume 3 is out.', '', 'en') === 'It is running now, volume 3 is out.', han('มีหลายเรื่องที่กำลัง连载อยู่ และ連載中 ลองดู推荐ได้'))
  check('…but a title from a tool result or the visitor keeps its characters', han('เรื่อง 葬送のフリーレン กำลัง连载', 'original_title: 葬送のフリーレン') === 'เรื่อง 葬送のフリーレン กำลังตีพิมพ์')

  // In the loop: only for providers that ask for it, and not when a tool result holds a particle.
  const provider = (text, extra) => ({
    name: 't',
    model: 't',
    isFinalError: () => false,
    ...extra,
    start() {
      let n = 0
      return {
        async turn({ onText }) {
          if (extra.tool && n++ === 0) return { stop: 'tool_use', toolCalls: [{ id: 'c', name: 'check_availability', input: { title: extra.tool, series_id: null, volume: null } }], usage: { input: 0, output: 0, cache_read: 0, cache_write: 0 } }
          for (const ch of text) onText(ch)
          return { stop: 'end', toolCalls: [], usage: { input: 0, output: 0, cache_read: 0, cache_write: 0 } }
        },
        toolResults() {},
        reject() {},
      }
    },
  })
  const say = async (p, page = { path: '/' }) => {
    const events = []
    await runChat({ turns: [{ role: 'user', text: 'มีไหม' }], page }, { provider: p, db: fakeDb(), userId: null, now: () => NOW }, (e) => events.push(e))
    return events.filter((e) => e.type === 'delta').map((e) => e.text).join('')
  }
  check('loop: a small model\'s ครับ never reaches the visitor', (await say(provider('มีในแคตตาล็อกแล้วครับ', { tidyThai: true }))) === 'มีในแคตตาล็อกแล้ว')
  check('loop: the Claude path is not touched', (await say(provider('มีในแคตตาล็อกแล้วครับ', {}))) === 'มีในแคตตาล็อกแล้วครับ')
  check('loop: a page title with a particle switches it off', (await say(provider('เรื่อง สวัสดีครับคุณครู มีแล้วครับ', { tidyThai: true }), { path: '/', title: 'สวัสดีครับคุณครู | Book Shelf' })) === 'เรื่อง สวัสดีครับคุณครู มีแล้วครับ')
}

console.log('== D9. Covers as JSON, first volumes, borrowed synopses, excluded ids, story similarity')
{
  const answer = {
    shows: 'animal',
    people: [
      { sex: 'girl', hair_colour: 'purple', hair_length: 'long', eye_colour: 'brown', clothing: ['pink gloves', 'pink gloves', 'white'], pose: 'standing: arms up' },
      { sex: 'boy', hair_colour: 'black', hair_length: 'short', eye_colour: 'brown', clothing: ['suit'], pose: '' },
    ],
    objects: ['sword', 'Sword', 'yellow banner with Thai text', 'speech bubble', 'a red rose'],
    place: 'castle',
    colours: ['pink', 'pink', 'white'],
  }
  const text = linesFromJson(answer)
  check('JSON answer: the same lines as before, repeats, bare colours and print left out', text === 'People: 2: girl, long purple hair, pink gloves, standing arms up; boy, short black hair, suit\nSetting: sword, a red rose, castle\nColors: pink, white', text)
  const t = coverTokens(text)
  check('…a colour stays with its person, and "standing: arms" cannot break the clause', t.includes('hair:purple') && t.includes('hair:black') && !t.includes('hair:pink'), t)
  check('…eye colours are left out of the index, and kept on request', !/eyes/.test(text) && /brown eyes/.test(linesFromJson(answer, { eyes: true })))
  check('…a runaway list is cut', linesFromJson({ people: [], objects: ['black cat', 'black dog', 'black wolf', 'black bear', 'black horse', 'moon'] }).includes('Setting: moon'), linesFromJson({ people: [], objects: ['black cat', 'black dog', 'black wolf', 'black bear', 'black horse', 'moon'] }))
  check('…nobody on the cover: no person is made up', /^People: none$/m.test(linesFromJson({ people: [], objects: ['phone'] })) && linesFromJson({ objects: [] }) === null)

  const sent = []
  const reply = (content) => new Response(JSON.stringify({ message: { content } }))
  const out = await describeCover(Buffer.from('x'), { model: 'v', ollamaUrl: 'http://ollama.test', doFetch: async (_u, init) => (sent.push(JSON.parse(init.body)), reply(sent.length === 1 ? '{"people": [' : JSON.stringify(answer))) })
  check('the schema goes with the question, no field asks for printed text, and a cut-off answer is asked for once more', sent.length === 2 && sent[0].format.properties.people.items.required.includes('hair_colour') && !JSON.stringify(sent[0].format).includes('text') && sent[0].options.temperature === 0 && sent[1].options.temperature > 0 && out.description === text && out.data.people.length === 2, sent.length)

  const sharp = (await import('sharp')).default
  const padded = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#ffffff' } }).composite([{ input: await sharp({ create: { width: 260, height: 360, channels: 3, background: '#aa2244' } }).png().toBuffer(), left: 70, top: 20 }]).jpeg().toBuffer()
  const cut = await sharp(await trimBorder(padded)).metadata()
  check('a white border is cut off; a tiny picture on a page is not', Math.abs(cut.width - 260) < 8 && Math.abs(cut.height - 360) < 8 && (await (async () => {
    const small = await sharp({ create: { width: 400, height: 400, channels: 3, background: '#ffffff' } }).composite([{ input: await sharp({ create: { width: 40, height: 40, channels: 3, background: '#aa2244' } }).png().toBuffer(), left: 70, top: 20 }]).jpeg().toBuffer()
    return (await trimBorder(small)) === small
  })()), cut)

  // One cover per manga series
  const v = (n, series, volume, extra = {}) => ({ id: id(900 + n), series_id: id(series), title: `S${series} ${volume}`, series_title: `S${series}`, volume, item_type: 'manga', edition: null, publisher: null, genres: [], synopsis: null, cover_url: `https://covers.test/m${n}.jpg`, ...extra })
  const manga = [v(1, 71, 3), v(2, 71, 1, { edition: 'limited' }), v(3, 71, 2, { synopsis: 'เรื่องของนักดาบที่ออกเดินทาง' }), v(4, 71, 1, { cover_url: null }), v(5, 72, null), v(6, 73, 5)]
  check('manga: the lowest regular volume that has a cover, one per series', firstVolumes(manga, (r) => r.cover_url).map((r) => r.id).sort().join() === [id(903), id(905), id(906)].sort().join(), firstVolumes(manga, (r) => r.cover_url).map((r) => r.title))
  const novels = [v(7, 74, 1, { item_type: 'novel' }), v(8, 74, 2, { item_type: 'novel' })]
  check('…novels keep every volume', coverRows([...manga, ...novels]).length === 5)
  check('…and text vectors follow: every novel, one or two books per manga series', embedRows([...manga, ...novels]).length === 5, embedRows([...manga, ...novels]).map((r) => r.title))

  // Borrowed synopses
  const rows = [...manga, v(9, 75, 1, { synopsis: 'คำโปรยซีรีส์', synopsis_from: 'series' }), v(10, 75, 2)].map((r) => ({ ...r }))
  const n = borrowSynopses(rows)
  check('a book without a synopsis borrows its series\', and says so', n === 3 && rows[0].synopsis === rows[2].synopsis && rows[0].synopsis_from === 'volume' && !rows[2].synopsis_from && rows.find((r) => r.id === id(905)).synopsis === null, rows.map((r) => [r.title, r.synopsis_from]))
  check('…the index counts them', buildDescribeIndex(rows).info.borrowed_synopsis === 3)
  check('…the series\' own text is marked too', toCatalogRow({ id: 'b', title: 'T', series: { id: 's', title: 'T', description: 'x' } }).synopsis_from === 'series' && toCatalogRow({ id: 'b', title: 'T', synopsis: 'y', series: { id: 's', title: 'T', description: 'x' } }).synopsis_from === null)

  // Excluded ids
  const sofa = q('girl with blonde hair sitting on a sofa')
  const all = await index.search(sofa)
  const first = all.hits[0].row
  const noBook = await index.search({ ...sofa, excluded: [first.id] })
  const noSeries = await index.search({ ...sofa, excluded: new Set([first.series_id]) })
  check('excluded: a book id does not come back, nor its other edition with the same cover', noBook.hits.every((h) => h.row.id !== first.id && h.row.cover_url !== first.cover_url) && noBook.hits.length > 0, noBook.hits.map((h) => h.row.title))
  check('excluded: a series id takes all its volumes along', noSeries.hits.every((h) => h.row.series_id !== first.series_id))
  check('excluded: nothing given, nothing changes', JSON.stringify((await index.search({ ...sofa, excluded: [] })).hits.map((h) => h.row.id)) === JSON.stringify(all.hits.map((h) => h.row.id)))

  // A story, two records of one book, a gesture
  const tale = 'นางเอกปลอมตัวเป็นผู้ชายไปรบแทนพี่ชายที่ป่วยในยุคจีนโบราณ'
  const books = buildDescribeIndex([
    ...[1, 2, 3, 4, 5, 6].map((n) => v(300 + n, 300 + n, 1, { cover: 'People: 1 man, wearing a robe' })),
    v(310, 310, null, { title: 'A', cover: null, cover_url: 'https://covers.test/%E0%B8%81.jpg', synopsis: tale, synopsis_from: 'volume' }),
    v(311, 310, null, { title: 'A', cover: null, cover_url: 'https://covers.test/ก.jpg', synopsis: tale }),
    v(312, 312, 1, { cover: 'People: 1 girl, long red hair, making a peace sign' }),
    v(313, 313, 1, { cover: 'People: 1 girl, long red hair, reading' }),
  ])
  const told = await books.search(q(`หานิยาย ${tale}`))
  check('a story that mentions a man and old China is matched by its synopsis, not by covers of men in robes', told.hits.length === 1 && told.hits[0].coverScore === 0, told.hits.map((h) => [h.row.id, h.score]))
  check('two records of one book: one card, the one the synopsis was written for, however its picture address is written', told.hits[0]?.row.id === id(1211), told.hits.map((h) => h.row.id))
  check('…and turning one down takes the other along', (await books.search({ ...q(`หานิยาย ${tale}`), excluded: [id(1211)] })).hits.every((h) => h.row.id !== id(1210)))
  check('"ชูสองนิ้ว" is a peace sign', (await books.search(q('หน้าปกเป็นเด็กผู้หญิงผมแดงชูสองนิ้ว'))).hits[0]?.row.id === id(1212))

  // Story similarity: 40 series spread around a circle, so closeness is the angle
  const at = (deg) => Float32Array.from([Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)])
  const ring = Array.from({ length: 40 }, (_, i) => v(100 + i, 100 + i, 1, { cover: null, story_vec: at(i * 4) }))
  const bare = v(200, 200, 1, { cover: null })
  const sim = buildDescribeIndex([...ring, bare], { embed: async (texts) => texts.map(() => at(0)) })
  const near = sim.storySimilarity([id(100)], [id(101), id(120), id(139), id(200)])
  check('stories: closer is higher, all in 0..1, a series without a vector is left out', near.get(id(101)) > near.get(id(120)) && near.get(id(120)) > near.get(id(139)) && [...near.values()].every((x) => x >= 0 && x <= 1) && !near.has(id(200)), [...near])
  check('stories: null when no seed or no candidate has a vector', sim.storySimilarity([id(200)], [id(101)]) === null && sim.storySimilarity([], [id(101)]) === null && sim.storySimilarity([id(100)], [id(200)]) === null)
  const own = sim.nearestStory([id(100), id(139)], [id(100), id(101), id(138), id(200)])
  check('stories: the closest of several, by name, and never a series as a reason for itself', own.get(id(101))?.seed === id(100) && own.get(id(138))?.seed === id(139) && own.get(id(100))?.seed === id(139) && !own.has(id(200)), [...own])
  const two = sim.storySimilarity([id(100), id(139)], [id(138), id(101)])
  check('stories: close to one of two liked titles is enough', two.get(id(138)) > 0.5 && two.get(id(101)) > 0.5, [...two])
  const words = await sim.similarStories({ seedSeriesIds: [], words: 'มังกร' }, [id(101), id(139)])
  check('stories: the visitor\'s words can stand in for a title', words.get(id(101)) > words.get(id(139)))
  const quiet = buildDescribeIndex(ring, { embed: async () => { throw new Error('down') } })
  check('stories: no embedder and no seed: an empty map, never an error', (await quiet.similarStories({ seedSeriesIds: [], words: 'x' }, [id(101)])).size === 0)

  // Two ways of reading in one file
  const dir = tmp()
  const f = files(dir)
  const describe = async () => ({ description: 'People: none\nSetting: moon', data: { people: [] }, ms: 1 })
  const base = { dir, model: 'vision-test', log: () => {}, health: async () => ({ running: false }), getImage: async (url) => ({ jpeg: Buffer.from(url), width: 1, height: 1 }), describe }
  const queue = [1, 2, 3].map((x) => ({ url: `https://covers.test/v${x}.jpg`, title: 'x' }))
  appendJsonl(f.covers, { url: queue[0].url, description: 'People: 1 girl', model: 'vision-test' })
  const kept = await runCovers({ ...base, queue, version: COVER_VERSION })
  check('versions: a cover read the old way is kept and stays usable', kept.done === 2 && kept.skipped === 1)
  const redone = await runCovers({ ...base, queue, version: COVER_VERSION, outdated: true })
  check('versions: --outdated reads just that one again, and stores the whole answer', redone.done === 1 && readJsonl(f.covers).at(-1).v === COVER_VERSION && !!readJsonl(f.covers).at(-1).data)
  // The network goes away: nothing is written off
  let calls = 0
  const night = await runCovers({ ...base, dir: tmp(), queue: Array.from({ length: 12 }, (_, i) => ({ url: `https://covers.test/n${i}.jpg` })), pauseMs: 5, maxPauses: 1, getImage: async () => { calls++; throw new Error('fetch failed') } })
  check('a lost connection: it waits, gives up in the end, and marks no cover as failed', night.gaveUp && night.done === 0 && calls >= 10 && night.failed >= 10, night)
  fs.rmSync(dir, { recursive: true, force: true })
}

console.log(`\n== chat-describe: ${pass} passed, ${fail} failed`)
if (failures.length) {
  console.log('Failures:\n  ' + failures.join('\n  '))
  process.exitCode = 1
}
