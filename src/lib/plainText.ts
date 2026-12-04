import { splitParagraphs } from '@/lib/utils'

/**
 * Catalog synopses sometimes arrive as HTML (`<p>`, `<br>`, `&nbsp;`, `&#3648;` ...). This turns them into plain
 * text with the line and paragraph breaks kept.
 *
 * The SQL twin is `public.html_to_plain_text()` (migration 20261204000100_clean_synopsis_html.sql). The two must
 * stay in sync: same rules, same order, same regular expressions.
 */

const NAMED_ENTITIES: Record<string, number> = {
  nbsp: 160, amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, hellip: 8230, mdash: 8212, ndash: 8211,
  lsquo: 8216, rsquo: 8217, ldquo: 8220, rdquo: 8221, bull: 8226, middot: 183, laquo: 171, raquo: 187,
  copy: 169, reg: 174, trade: 8482, times: 215,
}

const ENTITY = /&(#[0-9]+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/g

function decodeEntity(whole: string, body: string): string {
  if (body.charCodeAt(0) !== 35 /* # */) {
    // Own-property guard: `&constructor;` must stay as typed.
    return Object.prototype.hasOwnProperty.call(NAMED_ENTITIES, body) ? String.fromCodePoint(NAMED_ENTITIES[body]) : whole
  }
  const hex = body.charCodeAt(1) === 120 || body.charCodeAt(1) === 88 // x / X
  const digits = body.slice(hex ? 2 : 1).replace(/^0+/, '')
  if (digits.length > (hex ? 6 : 7)) return '' // far beyond U+10FFFF
  const cp = digits ? parseInt(digits, hex ? 16 : 10) : 0
  // Dropped: NUL, C0 controls other than tab/newline, surrogates, beyond Unicode.
  if (cp === 0 || (cp < 32 && cp !== 9 && cp !== 10) || (cp >= 0xd800 && cp <= 0xdfff) || cp > 0x10ffff) return ''
  return String.fromCodePoint(cp)
}

/** Tags -> breaks / nothing, then entities -> characters. One round. */
function stripAndDecode(s: string): string {
  s = s
    .replace(/<script[\s\S]*?<\/script\s*>/gi, '')
    .replace(/<style[\s\S]*?<\/style\s*>/gi, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<br(?:\s[^<>]*)?\/?>/gi, '\n')
    .replace(/<\/(?:p|div|li|h[1-6]|tr|blockquote)\s*>/gi, '\n\n')
    .replace(/<li(?:\s[^<>]*)?>/gi, '\n• ')
    // Only real HTML element names with real name=value attributes: "<Edinburgh at Night>", "<I love you>" and
    // "<Re:Zero>" are text, not tags, and are kept.
    .replace(/<\/?(?:a|abbr|b|big|blockquote|body|br|center|cite|code|col|colgroup|dd|del|dfn|div|dl|dt|em|figcaption|figure|font|h[1-6]|head|hr|html|i|img|ins|kbd|li|mark|meta|o:p|ol|p|pre|q|s|small|span|strike|strong|sub|sup|table|tbody|td|tfoot|th|thead|tr|tt|u|ul|wbr)(?:\s+[a-zA-Z_:][-a-zA-Z0-9_:.]*\s*=\s*(?:"[^"<>]*"|'[^'<>]*'|[^\s"'<>=]+))*\s*\/?>/gi, '')
  return s.includes('&') ? s.replace(ENTITY, decodeEntity) : s
}

export function htmlToPlainText(input: string | null | undefined): string {
  if (!input) return ''
  let s = input.replace(/\r\n?/g, '\n')
  if (/[<&]/.test(s)) {
    // Two rounds so double-encoded text (`&amp;nbsp;`, `&lt;br&gt;`) is fixed, but nothing deeper than that.
    s = stripAndDecode(stripAndDecode(s))
  }
  return s
    .replace(/ /g, ' ')
    .replace(/﻿/g, '') // U+200B is kept on purpose: Thai text uses it as a line-break hint
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^[ \n]+|[ \n]+$/g, '')
}

/** Clean text split into paragraphs, ready to render with `whitespace-pre-line`. */
export function synopsisParagraphs(text: string | null | undefined): string[] {
  return splitParagraphs(htmlToPlainText(text))
}
