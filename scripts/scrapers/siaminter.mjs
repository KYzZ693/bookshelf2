#!/usr/bin/env node
// Siam Inter Comics (shop: Siam Inter Shop on yaakz.com, LnwX/Nuxt) catalog scraper.
//
// Usage:
//   node scripts/scrapers/siaminter.mjs            full crawl (cache-aware, ~1 request/s) then writes scripts/data/siaminter.json
//   node scripts/scrapers/siaminter.mjs --offline  rebuild only from scripts/.cache/siaminter
//   node scripts/scrapers/siaminter.mjs --max 50   limit the number of Siam Inter product pages processed (quick test)
//
// Crawl scope: the sitemap groups products by shop category (category/<id>/sitemap.xml) and every
// product sits in exactly one category. Each category is probed with one product page; only
// categories whose category_name starts with "Siam Inter Comics" are fetched in full. Other
// categories (other publishers, deal/buffet promos, bags, empty boxes...) are counted as skipped
// without fetching every page.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const KEY = "siaminter";
const PUBLISHER = "Siam Inter Comics";
const SHOP = "https://www.yaakz.com";
const UA = "BookShelfImporter/1.0 (catalog sync)";
// category_name prefixes that belong to this publisher. Add more here only after review.
const SIAM_CATEGORY_PREFIXES = ["Siam Inter Comics"];
const MIN_COVER_PX = 300;
const MIN_GAP_MS = 1000;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
const CACHE = path.join(ROOT, "scripts", ".cache", KEY);
const OUT = path.join(ROOT, "scripts", "data", `${KEY}.json`);

const argv = process.argv.slice(2);
const OFFLINE = argv.includes("--offline");
const MAX = argv.includes("--max") ? Number(argv[argv.indexOf("--max") + 1]) : Infinity;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha1 = (s) => crypto.createHash("sha1").update(s).digest("hex");
const warnings = [];
const skipped = {};
const addSkip = (reason, n = 1) => { skipped[reason] = (skipped[reason] || 0) + n; };
let lastRequestAt = 0;
let netRequests = 0;
let minGap = MIN_GAP_MS;

async function throttle() {
  const wait = lastRequestAt + minGap - Date.now();
  if (wait > 0) await sleep(wait);
  lastRequestAt = Date.now();
}

// Cache-aware fetch keyed by URL. Retries twice with backoff, then records a warning.
async function getResource(url, { binary = false } = {}) {
  fs.mkdirSync(CACHE, { recursive: true });
  const file = path.join(CACHE, sha1(url) + (binary ? ".bin" : ".html"));
  if (fs.existsSync(file) && fs.statSync(file).size > 0) {
    const buf = fs.readFileSync(file);
    return binary ? buf : buf.toString("utf8");
  }
  if (OFFLINE) return null;
  for (let attempt = 1; attempt <= 3; attempt++) {
    await throttle();
    netRequests++;
    try {
      const res = await fetch(url, {
        headers: { "User-Agent": UA, Accept: binary ? "image/*" : "text/html,application/xml;q=0.9,*/*;q=0.8" },
      });
      if (res.status === 404 || res.status === 410) {
        warnings.push(`HTTP ${res.status} for ${url}`);
        return null;
      }
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length === 0) throw new Error("empty body");
      fs.writeFileSync(file, buf);
      return binary ? buf : buf.toString("utf8");
    } catch (err) {
      if (attempt === 3) {
        warnings.push(`Gave up on ${url} after 3 attempts: ${err.message}`);
        return null;
      }
      await sleep(2000 * attempt);
    }
  }
  return null;
}

// ---------- robots.txt ----------
function parseRobots(text) {
  const groups = [];
  let cur = null;
  let lastWasAgent = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, "").trim();
    const m = line.match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const field = m[1].toLowerCase();
    const value = m[2].trim();
    if (field === "user-agent") {
      if (!cur || !lastWasAgent) {
        cur = { agents: [], disallow: [], crawlDelay: null };
        groups.push(cur);
      }
      cur.agents.push(value.toLowerCase());
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if (!cur) continue;
    if (field === "disallow" && value) cur.disallow.push(value);
    if (field === "crawl-delay" && Number(value) > 0) cur.crawlDelay = Number(value);
  }
  return (
    groups.find((g) => g.agents.includes("bookshelfimporter")) ||
    groups.find((g) => g.agents.includes("*")) || { agents: [], disallow: [], crawlDelay: null }
  );
}

// ---------- sitemaps ----------
function sitemapLocs(xml) {
  return [...xml.matchAll(/<loc>\s*([^<]+?)\s*<\/loc>/g)].map((m) => decodeEntities(m[1]));
}

async function collectProductsByCategory(rules) {
  const index = await getResource(`${SHOP}/sitemap.xml`);
  if (!index) throw new Error("sitemap index unavailable");
  const subs = sitemapLocs(index).filter((u) => u.endsWith("/sitemap.xml"));
  const byUuid = new Map();
  for (const sub of subs) {
    const xml = await getResource(sub);
    if (!xml) continue;
    const cat = (sub.match(/\/category\/(\d+)\/sitemap\.xml$/) || [])[1] || "general";
    for (const loc of sitemapLocs(xml)) {
      let u;
      try { u = new URL(loc); } catch { continue; }
      if (rules.disallow.some((d) => u.pathname.startsWith(d))) continue;
      const parts = u.pathname.split("/").filter(Boolean);
      // product pages: /product/<slug>/<uuid>; sub-product pages (/product/<uuid>/<subid>) are not listed
      if (parts[0] !== "product" || parts.length !== 3) continue;
      if (/^\d+$/.test(parts[1]) || !/^\d+$/.test(parts[2])) continue;
      if (!byUuid.has(parts[2])) byUuid.set(parts[2], { uuid: parts[2], url: loc, category: cat });
    }
  }
  const groups = new Map();
  for (const item of byUuid.values()) {
    if (!groups.has(item.category)) groups.set(item.category, []);
    groups.get(item.category).push(item);
  }
  for (const list of groups.values()) list.sort((a, b) => (BigInt(a.uuid) < BigInt(b.uuid) ? -1 : 1));
  return groups;
}

// ---------- LnwX devalue (__NUXT_DATA__) ----------
function devalueResolve(arr) {
  const memo = new Map();
  const special = { "-1": undefined, "-2": NaN, "-3": Infinity, "-4": -Infinity, "-5": -0 };
  const TAGS = new Set(["Reactive", "ShallowReactive", "Ref", "ShallowRef"]);
  function rv(i) {
    if (typeof i !== "number") return i;
    if (i < 0) return special[String(i)];
    if (memo.has(i)) return memo.get(i);
    const v = arr[i];
    if (v === null || typeof v !== "object") { memo.set(i, v); return v; }
    if (Array.isArray(v)) {
      if (typeof v[0] === "string" && TAGS.has(v[0]) && v.length === 2) {
        const r = rv(v[1]); memo.set(i, r); return r;
      }
      const out = [];
      memo.set(i, out);
      for (const x of v) out.push(rv(x));
      return out;
    }
    const out = {};
    memo.set(i, out);
    for (const k of Object.keys(v)) out[k] = rv(v[k]);
    return out;
  }
  return rv(0);
}

function productFromPage(html, uuid) {
  const m = html.match(/<script type="application\/json" data-nuxt-data="nuxt-app"[^>]*id="__NUXT_DATA__"[^>]*>([\s\S]*?)<\/script>/);
  if (!m) return null;
  const data = devalueResolve(JSON.parse(m[1]));
  const products = data?.pinia?.products?.products;
  return products?.[uuid] || null;
}

// ---------- text helpers ----------
const NAMED_ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", ldquo: "“", rdquo: "”", lsquo: "‘", rsquo: "’", hellip: "…", mdash: "—", ndash: "–", bull: "•" };
function decodeEntities(s) {
  return String(s).replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (m, e) => {
    try {
      if (e[0] === "#") return String.fromCodePoint(e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10));
    } catch { return m; }
    return NAMED_ENTITIES[e.toLowerCase()] ?? m;
  });
}

function htmlToLines(html) {
  const text = decodeEntities(
    String(html || "")
      .replace(/<\s*br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h\d|tr|ul|ol)\s*>/gi, "\n")
      .replace(/<li[^>]*>/gi, "\n")
      .replace(/<style[\s\S]*?<\/style>/gi, "")
      .replace(/<script[\s\S]*?<\/script>/gi, "")
      .replace(/<[^>]+>/g, "")
  )
    .replace(/[​-‍﻿]/g, "")
    .replace(/ /g, " ");
  return text.split("\n").map((l) => l.replace(/\s+/g, " ").trim());
}

const stripPictographs = (s) => s.replace(/[\p{Extended_Pictographic}️]/gu, "").replace(/\s+/g, " ").trim();

function cleanText(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

// ---------- title cleaning ----------
const VOLUME_TOKEN = /(?:เล่ม(?:ที่)?|\bvol\.?|\bvolume\b|#)\s*\d+(?:\.\d+)?(?:\s*[-–]\s*\d+(?:\.\d+)?)?/gi;
const EDITION_WORDS = /\b(?:Limited\s*Edition|Pre-?order|Box\s*set|Boxset)\b|ฉบับพิเศษ|ฉบับจำกัด|บ็อกซ์\s*เซ็ต|บ็อกซ์เซ็ต|แพ็คชุด|แพ็กชุด|พรีออเดอร์|ลิมิเต็ด\s*อิดิชั่น|ลิมิเต็ด/gi;
const PUBLISHER_WORDS = /สำนักพิมพ์\s*สยาม\s*อินเตอร์\s*คอมิกส์|สยาม\s*อินเตอร์\s*คอมิกส์|Siam\s*Inter\s*Comics|Siam\s*Inter/gi;
const PREFIX_WORDS = /^(?:(?:นิยาย|การ์ตูน|มังงะ|COMIC|NOVEL|Novel|Comic|Manga|ไลท์โนเวล|ไลท์โนเวลล์|LIGHT NOVEL|Light Novel)\s*[:：]?\s*)+/i;

function cleanSeriesTitle(raw) {
  let t = decodeEntities(String(raw || ""));
  t = t.replace(/\[[^\]]*\]/g, " ").replace(/【[^】]*】/g, " ");
  // drop parenthetical edition notes like (จบ), (แพ็คชุด), (Limited Edition), (รวมเซ็ท)
  t = t.replace(/\(([^)]*)\)/g, (m, inner) =>
    /จบ|แพ็ค|แพ็ก|บ็อกซ์|box|limited|ลิมิเต็ด|special|ฉบับ|pre-?order|พรีออเดอร์|รวมเซ็ท|ชุด|สั่งซื้อ|ไม่ร่วม|แถม/i.test(inner) ? " " : m
  );
  t = t.replace(VOLUME_TOKEN, " ");
  t = t.replace(/เล่มจบ|เล่มเดียวจบ|\s+จบ(?=\s|$)/g, " ");
  t = t.replace(EDITION_WORDS, " ");
  t = t.replace(PUBLISHER_WORDS, " ");
  t = t.replace(PREFIX_WORDS, "");
  t = t.replace(/ฉบับนิยาย|ฉบับการ์ตูน|ฉบับมังงะ/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  t = t.replace(/^[\s.,:;\-–|/+]+|[\s.,:;\-–|/+]+$/g, "");
  // "X X" (the product name repeated inside one title) -> "X"
  const rep = t.match(/^(.{4,}?)\s+\1$/);
  if (rep) t = rep[1];
  return t.replace(/\s+/g, " ").trim();
}

function cleanBookTitle(raw) {
  let t = decodeEntities(String(raw || ""));
  t = t.replace(/\[[^\]]*\]/g, " ").replace(PUBLISHER_WORDS, " ");
  t = t.replace(/\s+/g, " ").trim();
  return t.replace(/^[\s.,:;\-–|/]+|[\s.,:;\-–|/]+$/g, "").replace(/\s+/g, " ").trim();
}

// returns { volume: number|null, range: boolean }
function parseVolume(s) {
  const t = cleanText(s);
  if (/เล่ม(?:ที่)?\s*\d+(?:\.\d+)?\s*[-–]\s*\d+/.test(t)) return { volume: null, range: true };
  const m = t.match(/(?:เล่ม(?:ที่)?|\bvol\.?\s*|\bvolume\s*|#)\s*(\d+(?:\.\d+)?)/i);
  return { volume: m ? Number(m[1]) : null, range: false };
}

function detectEdition(text, { rangeSet = false } = {}) {
  const rules = [
    ["boxset", /แพ็คชุด|แพ็กชุด|บ็อกซ์\s*เซ็ต|บ็อกซ์เซ็ต|box\s*set|boxset|กล่องเซ็ต/i],
    ["limited", /limited\s*edition|ลิมิเต็ด|ฉบับจำกัด/i],
    ["exclusive", /exclusive|เอ็กซ์คลูซีฟ|เอ็กซ์คลูซิฟ/i],
    ["special", /special\s*edition|ฉบับพิเศษ/i],
  ];
  const notes = [];
  let type = null;
  for (const [ty, re] of rules) {
    const m = text.match(re);
    if (m) { notes.push(cleanText(m[0])); if (!type) type = ty; }
  }
  if (rangeSet && !type) type = "boxset";
  return { type: type || "regular", notes: notes.length ? [...new Set(notes)].join(", ") : null };
}

const ITEM_TYPES = ["manga", "light_novel", "novel", "artbook", "other"];
function detectItemType(categoryName, title) {
  const t = `${categoryName} ${title}`;
  if (/ไลท์\s*โนเวล|light\s*novel|\bLN\b/i.test(t)) return "light_novel";
  if (/อาร์ต\s*บุ๊ค|อาร์ตบุ๊ค|artbook|art\s*book|ภาพประกอบ|illustration/i.test(t)) return "artbook";
  if (/นิยาย|novel/i.test(t)) return "novel";
  if (/มังงะ|มังฮวา|มังหวา|manhwa|manhua|การ์ตูน|manga|comic|webtoon|เว็บตูน|คอมิก/i.test(t)) return "manga";
  return "manga";
}

// ---------- merch and skip rules ----------
const MERCH_RULES = [
  ["acrylic_stand", /อะคริลิค|แอคคริลิค|acrylic|standee|ตั้งโต๊ะ/i],
  ["poster", /โปสเตอร์|poster/i],
  ["keychain", /พวงกุญแจ|keychain|key\s*chain|keyring/i],
  ["figure", /ฟิกเกอร์|ฟิกม่า|figure|figma|nendoroid/i],
  ["postcard", /โปสการ์ด|โปสต์การ์ด|postcard/i],
  ["bookmark", /ที่คั่นหนังสือ|ที่คั่น|bookmark/i],
  ["tapestry", /ผ้าแขวน|ทาเปสทรี|tapestry/i],
  ["art_print", /art\s*print|อาร์ตปริ้น|อาร์ตพริ้นท์|ภาพพิมพ์/i],
  ["art_collection", /art\s*collection|อาร์ตคอลเลก/i],
  ["collectible", /badge|บาดจ์|เข็มกลัด|การ์ดสะสม|สติ๊กเกอร์|สติกเกอร์|sticker|ของสะสม|collectible/i],
  // weak: only kept when tied to a series by title match
  ["character_goods", /clear\s*file|เคลียร์ไฟล์|แฟ้มใส|แฟ้ม|mug|แก้ว|กระเป๋า|เสื้อ|t-?shirt|หมวก|ผ้าเช็ดหน้า|ที่ใส่ปากกา|โน้ต|post\s*it/i],
];
const SKIP_RULES = [
  ["empty_box", /กล่องเปล่า|empty\s*box/i],
  ["gift_or_service", /ห่อของขวัญ|ค่าจัดส่ง|ค่าส่ง|gift\s*wrap|shipping|delivery\s*fee|บริการ/i],
  ["non_book_media", /\bCD\b|\bDVD\b|Blu-?ray|บลูเรย์|ซีดี|ดีวีดี|soundtrack|ซาวด์แทร็ก/i],
  ["model_kit", /กันพลา|gunpla|model\s*kit|โมเดลประกอบ/i],
  ["magazine", /นิตยสาร|magazine/i],
  ["kids_book", /นิทาน|หนังสือเด็ก|สำหรับเด็ก/i],
];
const REBUNDLE = /รวมเซ็ท|รวมเซ็ต|เซ็ทคุ้ม|เซตคุ้ม|ชุดคุ้ม|ราคาพิเศษ|ลดราคา|combo|bundle|\+/i;

function merchTypeOf(text) {
  for (const [ty, re] of MERCH_RULES) if (re.test(text)) return ty;
  return null;
}

function skipReasonOf(text) {
  for (const [reason, re] of SKIP_RULES) if (re.test(text)) return reason;
  return null;
}

// ---------- credits, dates, synopsis, bonus ----------
const ROLE_CREDIT = /แปล|translat/i;
const ROLE_ILLUSTRATOR = /วาด|ภาพ|illustrat|artist/i;
const ROLE_AUTHOR = /แต่ง|เขียน|เรื่อง|author|story|ต้นฉบับ|writer|นักเขียน/i;
const ROLE_WORDS = /ผู้แต่ง|ผู้วาด|ผู้เขียน|ผู้แปล|นักแปล|นักเขียน|วาดภาพ|เขียนเรื่อง|เรื่อง|ภาพ|แปล|ต้นฉบับ|ภาพโดย|เรื่องโดย|แปลโดย/g;

function splitNames(value) {
  return value
    .split(/\s*[\/,、]\s*|\s+และ\s+|\s+&\s+/)
    .map((n) => cleanText(n.replace(ROLE_WORDS, " ")).replace(/^[:：\-–]+|[:：\-–]+$/g, "").trim())
    .filter((n) => n && n.length <= 80 && !/^(ไม่ระบุ|-|n\/a)$/i.test(n));
}

function parseCredits(lines) {
  const out = { authors: [], illustrators: [], translators: [] };
  const add = (arr, names) => { for (const n of names) if (!arr.includes(n)) arr.push(n); };
  for (const line of lines) {
    const m = line.match(/^[\p{Extended_Pictographic}\s]*([^:：]{1,40}?)\s*[:：]\s*(.+)$/u);
    if (!m) continue;
    const role = m[1];
    const names = splitNames(m[2]);
    if (ROLE_CREDIT.test(role)) add(out.translators, names);
    else if (ROLE_ILLUSTRATOR.test(role)) add(out.illustrators, names);
    else if (ROLE_AUTHOR.test(role)) add(out.authors, names);
  }
  return out;
}

const THAI_MONTHS = { "มกราคม": 1, "กุมภาพันธ์": 2, "มีนาคม": 3, "เมษายน": 4, "พฤษภาคม": 5, "มิถุนายน": 6, "กรกฎาคม": 7, "สิงหาคม": 8, "กันยายน": 9, "ตุลาคม": 10, "พฤศจิกายน": 11, "ธันวาคม": 12 };
function isoDate(y, mo, d) {
  if (y >= 2400) y -= 543;
  if (y < 1900 || y > 2100 || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  return `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
}
function parsePublicationDate(lines) {
  const relevant = lines.filter((l) => /วางจำหน่าย|วันที่ออก|วันวางขาย|ออกจำหน่าย|วันที่|release|publication/i.test(l));
  for (const line of relevant) {
    let m = line.match(/(\d{1,2})\s*[\/\-.]\s*(\d{1,2})\s*[\/\-.]\s*(\d{4})/);
    if (m) { const d = isoDate(+m[3], +m[2], +m[1]); if (d) return d; }
    m = line.match(/(\d{4})-(\d{2})-(\d{2})/);
    if (m) { const d = isoDate(+m[1], +m[2], +m[3]); if (d) return d; }
    const monthNames = Object.keys(THAI_MONTHS).join("|");
    m = line.match(new RegExp(`(\\d{1,2})\\s*(${monthNames})\\s*(\\d{4})`));
    if (m) { const d = isoDate(+m[3], THAI_MONTHS[m[2]], +m[1]); if (d) return d; }
    m = line.match(new RegExp(`(${monthNames})\\s*(\\d{4})`));
    if (m) { const d = isoDate(+m[2], THAI_MONTHS[m[1]], 1); if (d) return d; }
  }
  return null;
}

const HEADER_LINE = /^[\p{Extended_Pictographic}\s]*(รายละเอียด|ข้อมูล|ผู้แต่ง|ผู้วาด|ผู้เขียน|ผู้แปล|นักแปล|สำนักพิมพ์|ขนาด|จำนวนหน้า|ISBN|ราคา|หมวดหมู่|วันที่|วางจำหน่าย|น้ำหนัก|ของแถม|ของพรีเมียม|หมายเหตุ|สินค้า|เงื่อนไข|สั่งซื้อ|สอบถาม|การจัดส่ง)/iu;

function parseSynopsis(lines) {
  let start = lines.findIndex((l) => /เรื่องย่อ/.test(l));
  let collected = [];
  if (start >= 0) {
    const first = lines[start].replace(/^.*?เรื่องย่อ\s*[:：]?/, "").trim();
    if (first) collected.push(first);
    for (let i = start + 1; i < lines.length; i++) {
      if (HEADER_LINE.test(lines[i])) break;
      collected.push(lines[i]);
    }
  } else {
    collected = lines.filter((l) => l && !HEADER_LINE.test(l) && !/^[\p{Extended_Pictographic}\s]*ของแถม/u.test(l));
  }
  const text = stripPictographs(collected.join("\n").replace(/[ \t]+/g, " "))
    .split("\n").map((l) => l.trim()).join("\n").replace(/\n{3,}/g, "\n\n").trim();
  return text.length >= 5 ? text : null;
}

function parseBonus(lines) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(/^[\p{Extended_Pictographic}\s]*(?:ของแถม|ของพรีเมียม|ของพิเศษ|bonus|premium)\s*[:：]?\s*(.*)$/iu);
    if (!m) continue;
    if (m[1]) out.push(stripPictographs(m[1]));
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j].match(/^(?:[-•*–]|\d+[.)])\s*(.+)$/);
      if (!b) break;
      out.push(stripPictographs(b[1]));
      i = j;
    }
  }
  return [...new Set(out.filter((x) => x && x.length < 300))];
}

// ---------- images ----------
function imageSize(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) {
    return { w: buf.readUInt32BE(16), h: buf.readUInt32BE(20) };
  }
  if (buf.length > 4 && buf[0] === 0xff && buf[1] === 0xd8) {
    let i = 2;
    while (i + 9 < buf.length) {
      if (buf[i] !== 0xff) { i++; continue; }
      const m = buf[i + 1];
      if (m === 0xff) { i++; continue; }
      if (m === 0xd8 || m === 0x01 || (m >= 0xd0 && m <= 0xd7)) { i += 2; continue; }
      const len = buf.readUInt16BE(i + 2);
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) {
        return { w: buf.readUInt16BE(i + 7), h: buf.readUInt16BE(i + 5) };
      }
      i += 2 + len;
    }
    return null;
  }
  if (buf.length > 30 && buf.toString("ascii", 0, 4) === "RIFF" && buf.toString("ascii", 8, 12) === "WEBP") {
    const chunk = buf.toString("ascii", 12, 16);
    if (chunk === "VP8 ") return { w: buf.readUInt16LE(26) & 0x3fff, h: buf.readUInt16LE(28) & 0x3fff };
    if (chunk === "VP8L") { const bits = buf.readUInt32LE(21); return { w: (bits & 0x3fff) + 1, h: ((bits >> 14) & 0x3fff) + 1 }; }
    if (chunk === "VP8X") return { w: 1 + buf.readUIntLE(24, 3), h: 1 + buf.readUIntLE(27, 3) };
  }
  return null;
}

function absUrl(u) {
  if (!u || typeof u !== "string") return null;
  if (u.startsWith("//")) return "https:" + u;
  if (u.startsWith("/")) return SHOP + u;
  return u;
}
function pickImage(x) {
  if (!x) return null;
  if (typeof x === "string") return absUrl(x);
  if (Array.isArray(x)) return pickImage(x[0]);
  if (typeof x === "object") return absUrl(x.url || x.src || x.image || null);
  return null;
}

const coverCache = new Map();
const lowRes = [];
async function checkCover(url, label) {
  if (!url) return { url: null, w: null, h: null };
  if (!coverCache.has(url)) {
    const buf = await getResource(url, { binary: true });
    const size = buf ? imageSize(buf) : null;
    coverCache.set(url, size);
    if (buf && !size) warnings.push(`Could not read image header for ${label}: ${url}`);
  }
  const size = coverCache.get(url);
  if (size && size.w < MIN_COVER_PX) lowRes.push(`${label} (${size.w}px)`);
  return { url, w: size?.w ?? null, h: size?.h ?? null };
}

// ---------- product -> items ----------
function productUrl(p, uuid) {
  if (p.url) return SHOP + p.url;
  return `${SHOP}/product/${encodeURIComponent(p.slug || "product")}/${uuid}`;
}
function regularPrice(p) {
  const price = Number(p.price) || 0;
  const old = Number(p.price_old) || 0;
  return old > 0 && old >= price ? old : price;
}
// Per-volume image from the parent's variant choices, matched by the sub-product's option value.
function optionImage(parent, sub) {
  const wants = [cleanText(sub.name), cleanText(sub.sub_option_values?.name)].filter(Boolean);
  const choices = parent?.sub_options?.name?.choices || [];
  const hit =
    choices.find((c) => wants.some((w) => cleanText(c.key) === w || cleanText(c.text) === w)) ||
    choices.find((c) => wants.some((w) => cleanText(c.key).endsWith(w)));
  return pickImage(hit?.image);
}
function isbnOf(value) {
  const d = String(value ?? "").replace(/\D/g, "");
  return /^97[89]\d{10}$/.test(d) ? d : null;
}
function ldGtin(html) {
  const m = String(html || "").match(/"gtin13"\s*:\s*"?(\d{13})"?/);
  return m ? m[1] : null;
}

// Each item: { kind: 'book'|'merch'|'skip', ... }
function itemsFromProduct(main, html, uuid) {
  const items = [];
  const subs = Array.isArray(main.subproducts) ? main.subproducts : [];
  const split = Boolean(main.has_subproduct) && subs.length > 0;
  const mainDesc = htmlToLines(main.description);
  const mainShort = htmlToLines(main.short_description);
  const attrLines = (Array.isArray(main.attribute_datas) ? main.attribute_datas : [])
    .filter((a) => a && a.name && a.display_value)
    .map((a) => `${a.name}: ${a.display_value}`);
  const synopsis = parseSynopsis(mainDesc);
  const credits = parseCredits([...mainShort, ...attrLines, ...mainDesc]);
  const pubDate = parsePublicationDate([...mainDesc, ...mainShort, ...attrLines]);
  const bonus = parseBonus(mainDesc);
  const categoryName = cleanText(main.category_name);
  const gtinLd = split ? null : ldGtin(html);
  const parentTitle = cleanText(main.name || main.title);
  const seriesTitle = cleanSeriesTitle(parentTitle);

  const sources = split
    ? subs.map((s) => ({ src: s, isSub: true }))
    : [{ src: main, isSub: false }];

  for (const { src, isSub } of sources) {
    const rawName = cleanText(src.name || src.title || parentTitle);
    const fullText = isSub ? `${parentTitle} ${rawName}` : parentTitle;
    const titleForKind = isSub ? rawName : parentTitle;
    const reason = skipReasonOf(fullText);
    if (reason) { items.push({ kind: "skip", reason, title: rawName, id: src.id }); continue; }

    const merch = merchTypeOf(titleForKind);
    const vol = parseVolume(isSub ? rawName : parentTitle);
    const isbn = isbnOf(src.barcode) || (!isSub ? isbnOf(gtinLd) : null);
    const hasVolumeInfo = vol.volume !== null || vol.range;

    if (merch && !hasVolumeInfo && !isbn) {
      items.push({
        kind: "merch", id: src.id, title: cleanBookTitle(rawName), merchType: merch,
        description: mainShort.length ? stripPictographs(mainShort.join("\n")) || null : null,
        image: pickImage(src.images) || pickImage(main.images),
        price: regularPrice(src), productUrl: src.url ? SHOP + src.url : productUrl(main, uuid),
        seriesHint: seriesTitle, weak: merch === "character_goods",
      });
      continue;
    }
    if (REBUNDLE.test(fullText) && !isbn && !split) {
      items.push({ kind: "skip", reason: "discount_rebundle", title: rawName, id: src.id });
      continue;
    }

    const seriesRaw = isSub ? seriesTitle : cleanSeriesTitle(rawName);
    let seriesName = seriesRaw || seriesTitle || cleanBookTitle(parentTitle) || rawName;
    const volumeText = isSub ? rawName : parentTitle;
    const ed = detectEdition(`${parentTitle} ${isSub ? rawName : ""}`, { rangeSet: !isSub && vol.range });
    const itemType = detectItemType(categoryName, `${parentTitle} ${rawName}`);
    let title;
    if (isSub) {
      title = rawName.includes(seriesName) ? rawName : `${seriesName} ${rawName}`;
    } else {
      title = cleanBookTitle(parentTitle);
    }
    items.push({
      kind: "book",
      id: src.id,
      title: cleanBookTitle(title),
      seriesTitle: seriesName,
      volume: isSub ? parseVolume(rawName).volume : (vol.range ? null : vol.volume),
      itemType,
      editionType: ed.type,
      editionNotes: ed.notes,
      isbn,
      price: regularPrice(src),
      productUrl: src.url ? SHOP + src.url : productUrl(main, uuid),
      coverRaw: pickImage(src.images) || (isSub ? optionImage(main, src) : pickImage(main.images)),
      synopsis,
      credits,
      publicationDate: pubDate,
      bonus,
      volumeText,
      categoryName,
      genreTags: tagGenres(main.tags),
    });
  }
  return items;
}

// ---------- assembling output ----------
function slugify(s) {
  return s.toLowerCase().replace(/[^\p{L}\p{M}\p{N}\-]+/gu, "-").replace(/^-+|-+$/g, "");
}
function normKey(s) {
  return s.toLowerCase().replace(/[\s.\-_:'"!?()（）・·]/g, "");
}
const isNovelType = (t) => t === "light_novel" || t === "novel";

async function main() {
  fs.mkdirSync(path.dirname(OUT), { recursive: true });
  let robotsTxt = await getResource(`${SHOP}/robots.txt`);
  const rules = parseRobots(robotsTxt || "");
  if (rules.crawlDelay) minGap = Math.max(MIN_GAP_MS, rules.crawlDelay * 1000);
  const t0 = Date.now();

  const groups = await collectProductsByCategory(rules);
  const totalProducts = [...groups.values()].reduce((n, l) => n + l.length, 0);
  console.log(`Sitemap: ${totalProducts} product URLs in ${groups.size} categories`);

  // Probe each category with its first product to learn the shop category_name.
  const siamProducts = [];
  const categoryReport = [];
  for (const [cat, members] of [...groups.entries()].sort((a, b) => Number(a[0]) - Number(b[0]) || 0)) {
    const probe = members[0];
    const html = await getResource(probe.url);
    const p = html ? productFromPage(html, probe.uuid) : null;
    if (!p) {
      warnings.push(`Category ${cat}: probe page unavailable, ${members.length} products not checked`);
      addSkip("probe_failed", members.length);
      continue;
    }
    const catName = cleanText(p.category_name);
    const isSiam = SIAM_CATEGORY_PREFIXES.some((pre) => catName.startsWith(pre));
    categoryReport.push({ cat, name: catName, products: members.length, siam: isSiam });
    if (isSiam) siamProducts.push(...members);
    else addSkip("not_siam_inter_category", members.length);
  }
  const siamTargets = siamProducts.slice(0, Number.isFinite(MAX) ? MAX : siamProducts.length);
  console.log(`Siam Inter categories: ${siamProducts.length} products; processing ${siamTargets.length}`);

  const allItems = [];
  let done = 0;
  for (const m of siamTargets) {
    done++;
    const html = await getResource(m.url);
    if (!html) { addSkip("page_unavailable"); continue; }
    const p = productFromPage(html, m.uuid);
    if (!p) { addSkip("page_unparsed"); warnings.push(`No product data on ${m.url}`); continue; }
    if (p.status && p.status !== "show") { warnings.push(`Product ${p.id} status "${p.status}" (kept)`); }
    for (const it of itemsFromProduct(p, html, m.uuid)) {
      it.productId = p.id;
      allItems.push(it);
    }
    if (done % 100 === 0) console.log(`  ${done}/${siamTargets.length} pages, ${netRequests} network requests, ${Math.round((Date.now() - t0) / 1000)}s`);
  }

  // Resolve covers and finalize records.
  const books = [];
  const merch = [];
  for (const it of allItems) {
    if (it.kind === "skip") { addSkip(it.reason); continue; }
    if (it.kind === "merch") { merch.push(it); continue; }
    books.push(it);
  }
  // Pixel sizes are checked on a sample (first two volumes of each series, all single-volume books
  // and merchandise) to keep the number of image downloads reasonable. Unsampled covers keep their URL.
  const perSeriesSeen = new Map();
  let sampled = 0;
  const sortedForSample = [...books].sort((a, b) => a.id - b.id);
  for (const b of sortedForSample) {
    const k = `${isNovelType(b.itemType) ? "novel" : "comic"}|${normKey(b.seriesTitle)}`;
    const n = perSeriesSeen.get(k) || 0;
    perSeriesSeen.set(k, n + 1);
    if (n < 2) {
      b.cover = await checkCover(b.coverRaw, `${b.id}`);
      sampled++;
    } else {
      b.cover = { url: b.coverRaw, w: null, h: null };
    }
    if (!b.cover.url) warnings.push(`No cover for product ${b.id} (${b.title})`);
  }
  for (const m of merch) {
    m.cover = await checkCover(m.image, `merch ${m.id}`);
  }
  warnings.push(`Cover pixel sizes checked on a sample of ${sampled} of ${books.length} books (first two volumes per series)`);
  if (lowRes.length) {
    warnings.push(`Low-res covers (<${MIN_COVER_PX}px wide): ${lowRes.length} sampled, e.g. ${lowRes.slice(0, 8).join(", ")}. Per-volume images on "แยกเล่ม" range products are the shop's 290px option thumbnails; the shop offers no larger per-volume scan.`);
  }

  // Group books into series: novel family and comic family stay separate.
  const seriesMap = new Map();
  const bookRefs = new Set();
  for (const b of books) {
    const family = isNovelType(b.itemType) ? "novel" : "comic";
    const key = `${family}|${normKey(b.seriesTitle)}`;
    if (!seriesMap.has(key)) seriesMap.set(key, { family, title: b.seriesTitle, books: [], merchandise: [], categories: new Set() });
    const s = seriesMap.get(key);
    s.books.push(b);
    s.categories.add(b.categoryName);
  }
  // Attach merch by title match (longest series title contained in the merch title).
  const sortedSeries = () => [...seriesMap.values()].sort((a, b) => b.title.length - a.title.length);
  const orphanMerch = [];
  for (const m of merch) {
    const hay = normKey(m.title);
    const match = sortedSeries().find((s) => normKey(s.title).length >= 2 && hay.includes(normKey(s.title)));
    if (match) match.merchandise.push(m);
    else orphanMerch.push(m);
  }
  for (const m of orphanMerch) {
    if (m.weak) { addSkip("unrelated_goods"); continue; }
    const title = cleanSeriesTitle(m.title) || m.title;
    const key = `comic|${normKey(title)}`;
    if (!seriesMap.has(key)) seriesMap.set(key, { family: "comic", title, books: [], merchandise: [], categories: new Set(), merchOnly: true });
    seriesMap.get(key).merchandise.push(m);
  }

  // Novel series get a suffix when the same title also exists as a comic series.
  const comicTitles = new Set([...seriesMap.values()].filter((s) => s.family === "comic").map((s) => normKey(s.title)));
  for (const s of seriesMap.values()) {
    if (s.family === "novel" && comicTitles.has(normKey(s.title))) s.title = `${s.title} (นิยาย)`;
  }

  const usedRefs = new Map();
  const uniqueRef = (base) => {
    const n = (usedRefs.get(base) || 0) + 1;
    usedRefs.set(base, n);
    return n === 1 ? base : `${base}-${n}`;
  };

  const series = [...seriesMap.values()]
    .sort((a, b) => a.title.localeCompare(b.title, "th"))
    .map((s) => {
      const typeCounts = {};
      for (const b of s.books) typeCounts[b.itemType] = (typeCounts[b.itemType] || 0) + 1;
      const seriesType = s.books.length
        ? Object.entries(typeCounts).sort((a, b) => b[1] - a[1])[0][0]
        : (s.family === "novel" ? "novel" : "other");
      const genres = [...new Set(s.books.flatMap((b) => [...categoryGenres(b.categoryName), ...b.genreTags]))];
      const sortedBooks = s.books.sort((a, b) => {
        const va = a.volume ?? Number.MAX_SAFE_INTEGER, vb = b.volume ?? Number.MAX_SAFE_INTEGER;
        return va - vb || a.id - b.id;
      });
      const bookOut = sortedBooks.map((b) => ({
        ref: `${KEY}:${b.id}${b.volume != null ? `:${b.volume}` : ""}`,
        title: b.title,
        volume_number: b.volume,
        item_type: b.itemType,
        edition_type: b.editionType,
        edition_notes: b.editionNotes,
        cover_url: b.cover.url,
        synopsis: b.synopsis,
        price: b.price,
        currency: "THB",
        isbn: b.isbn,
        product_url: b.productUrl,
        publication_date: b.publicationDate,
        authors: b.credits.authors,
        illustrators: b.credits.illustrators,
        translators: b.credits.translators,
        bonus_items: b.bonus,
      }));
      const merchOut = s.merchandise.map((m) => ({
        ref: `${KEY}:${m.id}`,
        title: m.title,
        merch_type: m.merchType,
        description: m.description,
        image_url: m.cover.url,
        price: m.price,
        currency: "THB",
        product_url: m.productUrl,
      }));
      return {
        ref: uniqueRef(`${KEY}:series:${slugify(s.title)}`),
        title: s.title,
        original_title: null,
        series_type: seriesType,
        genres,
        books: bookOut,
        merchandise: merchOut,
      };
    });

  // Identical volumes listed twice in one series: keep the first and warn.
  for (const s of series) {
    const seen = new Map();
    s.books = s.books.filter((b) => {
      if (b.volume_number == null) return true;
      const k = `${b.volume_number}|${b.edition_type}`;
      if (seen.has(k)) { warnings.push(`Duplicate volume ${b.volume_number} (${b.edition_type}) in "${s.title}": kept ${seen.get(k)}, dropped ${b.ref}`); addSkip("duplicate_volume"); return false; }
      seen.set(k, b.ref);
      return true;
    });
  }

  const allBooks = series.flatMap((s) => s.books);
  const allMerch = series.flatMap((s) => s.merchandise);
  const nonIsbnBarcodes = allBooks.filter((b) => !b.isbn).length;
  const out = {
    publisher: PUBLISHER,
    key: KEY,
    source: SHOP,
    generated_at: new Date().toISOString(),
    summary: {
      series: series.length,
      books: allBooks.length,
      merchandise: allMerch.length,
      with_isbn: allBooks.filter((b) => b.isbn).length,
      with_synopsis: allBooks.filter((b) => b.synopsis).length,
      skipped: Object.fromEntries(Object.entries(skipped).sort((a, b) => b[1] - a[1])),
    },
    warnings: [
      ...(nonIsbnBarcodes ? [`${nonIsbnBarcodes} books have no ISBN (barcode missing or not a 978/979 ISBN)`] : []),
      ...warnings,
    ],
    series,
  };
  fs.writeFileSync(OUT, JSON.stringify(out, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(CACHE, "category_report.json"), JSON.stringify(categoryReport, null, 2));
  console.log(`Wrote ${OUT}`);
  console.log(`series ${series.length}, books ${allBooks.length}, merch ${allMerch.length}, with_isbn ${out.summary.with_isbn}, with_synopsis ${out.summary.with_synopsis}`);
  console.log(`network requests this run: ${netRequests}, elapsed ${Math.round((Date.now() - t0) / 1000)}s`);
}

// Genres: the middle segments of the shop category path (e.g. "Dark") plus known genre words in product tags.
const TAG_GENRES = [
  [/โรแมนติก|โรแมนติค|romance/i, "Romance"],
  [/ผจญภัย|adventure/i, "Adventure"],
  [/โชเน็น|shounen|shonen/i, "Shounen"],
  [/โชโจ|shoujo|shojo/i, "Shoujo"],
  [/ตลก|comedy/i, "Comedy"],
  [/สยองขวัญ|horror/i, "Horror"],
  [/แอคชั่น|แอ็คชั่น|action/i, "Action"],
  [/ดราม่า|drama/i, "Drama"],
  [/ไซไฟ|sci-?fi/i, "Sci-Fi"],
  [/แฟนตาซี|fantasy/i, "Fantasy"],
  [/ลึกลับ|mystery/i, "Mystery"],
  [/ระทึกขวัญ|thriller/i, "Thriller"],
  [/ย้อนยุค|historical/i, "Historical"],
  [/ซีเน็น|seinen/i, "Seinen"],
  [/ชุดโรงเรียน|โรงเรียน|school/i, "School"],
];
function categoryGenres(categoryName) {
  const parts = categoryName.split(" / ").map((p) => p.trim());
  return parts.slice(2, -1).filter(Boolean);
}
function tagGenres(tags) {
  const out = [];
  for (const t of tags || []) {
    const name = String(t?.name || "");
    for (const [re, label] of TAG_GENRES) if (re.test(name) && !out.includes(label)) out.push(label);
  }
  return out;
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
