/**
 * Does the typed text read like a sentence or a question rather than a title? ("witch watch 3" is a title;
 * "อยากได้มังงะแนวแฟนตาซีจบแล้ว" is not, and neither is "is volume 5 out yet" nor anything with a question mark.)
 */
const THAI_QUESTION = /ไหม|มั้ย|หรือยัง|หรือเปล่า|อะไร|ยังไง|อย่างไร|ที่ไหน|เมื่อไหร่|ทำไม|แนะนำ/

export function looksLikeQuestion(text: string): boolean {
  const t = text.trim()
  if (t.length < 4) return false
  if (/[?？]/.test(t)) return true
  if (THAI_QUESTION.test(t)) return true
  return t.split(/\s+/).length >= 5
}
