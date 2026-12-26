# Workflow: บรรณารักษ์ AI v2 (Librarian v2)

## Owner decision, 2026-12-26: the assistant is called "Booky"

This was decided by the owner after the workflow started. It applies to W4, W5, W6, W8 and W9, and wins over "Librarian" / "บรรณารักษ์" in any older brief.

- Every name a visitor or admin can read becomes **Booky**, spelled that way in Thai and English: panel and /ask titles, buttons ("Ask Booky", "ถาม Booky"), placeholders, tooltips, aria-labels, screen-reader text, empty states, error and queue messages, the document title, the admin feedback view.
- Both system prompts: it introduces itself as Booky, the assistant of Book Shelf. Voice and truth rules stay the same, and it does not repeat its name in every reply. Asked who it is, it says Booky, an AI assistant for this site.
- Short labels where space is tight (the phone tab bar) may stay "Ask", with Booky in the accessible name.
- Internal names stay: file names, function names, CSS classes, the branch, and above all the localStorage keys (`librarian.history.v1.*`, `librarian.current.v1`), or visitors would lose their saved conversations.
- W4 owns the change in src/, W6 in supabase/functions/chat/ and scripts/chat-local/. W8 checks that no visible "Librarian" or "บรรณารักษ์" is left. W9 fixes what remains and updates tests that assert the old text.

## Decisions for W9, 2026-12-26 (W7 and W8: check these too)

1. Undo must reach the server. Add a delete function to the feedback migration (the owner of a row only, same ownership rule as chat_feedback_save) and call it from src/api/chatFeedback.ts when a vote that was already sent is undone. The migration is not applied anywhere yet, so edit it in place. Test it, including that nobody can delete another person's row.
2. The reason not_the_one says nothing about the book: leave it out of shared learning, as already_read and wrong_info are, and correct the text in ChatFeedbackAdmin.tsx.
3. The check "chat_usage and series_popularity are the last two migrations" in supabase/tests/chat.mjs is out of date because of the feedback migration: make it state what it is really about.
4. Do not start describe:full. It runs after the workflow.

## Context

AI แชทในเว็บ (โค้ดหลักที่ `supabase/functions/chat/core/`, รันด้วย `qwen3:8b` บนโน้ตบุ๊กผ่าน `scripts/chat-local/`) แนะนำซ้ำเดิม ไม่มีคะแนนให้เห็น เอียงไปบางสำนักพิมพ์ และหน้าแชทเล็ก/หายาก เป้าหมายคือแก้ทั้ง 7 ข้อ โดยมีตัวเลขก่อน/หลังพิสูจน์

### ต้นเหตุที่พบ

| ปัญหา | ต้นเหตุ |
| --- | --- |
| 1. ไม่มีคะแนนชัดเจน | มีคะแนนภายใน (`recommendScore.ts`) แต่ไม่ส่งออกมาที่การ์ด และวัด "ข้อมูลในแคตตาล็อก" มากกว่า "ตรงกับที่ขอ" |
| 2. บอกว่าไม่ใช่ก็ตอบเดิม | เบราว์เซอร์ส่งกลับไปแค่ข้อความ **ไม่ส่งว่าเคยโชว์เล่มไหน** (`chatSession.ts` `turnsBefore`), `recommend` ไม่มีช่อง "ไม่เอา" และเรียงแบบตายตัว ถามเหมือนเดิมจึงได้ชุดเดิม |
| 3. อ่านเรื่องย่อ/ปกไม่ดี | อ่านปกไปราว 220 จาก 5,734 ปก (นิยาย/ไลท์โนเวล) และ **มังงะ 0 ปก**; โมเดลดูภาพอ่านผิดบ้าง (ปก Oshi no Ko อ่านตัวหนังสือเป็น "Berserk"); Luckpim มีเรื่องย่อแค่ 36/230 เล่ม, JBOOK 0/133 (นับเฉพาะนิยาย/ไลท์โนเวล) |
| 4. เรื่องเก่า/สำนักพิมพ์อื่นหาย | ฉบับพิเศษมีน้ำหนักมากสุด (0.40) แต่ Phoenix Next + Luckpim มี **59% ของฉบับพิเศษ ทั้งที่มีแค่ 13% ของซีรีส์** (Bongkoch มี 4,118 ซีรีส์ ฉบับพิเศษ 245); และ "ออกใน 12 เดือน" กดเรื่องเก่ากับเล่มที่ไม่มีวันที่ |
| 5. วิธีคิด | โมเดล 8B ต้องตีความ เลือกเครื่องมือ และเรียบเรียงเองในรอบเดียว |
| 6. ไม่มีฟีดแบ็ก | ยังไม่มีทั้งปุ่ม ตาราง และการนำไปใช้ |
| 7. หน้าแชทเล็ก | แผงกว้าง 400px, ไม่มีหน้าของตัวเอง, ปุ่ม "Ask" สีจางอยู่บน navbar |

## แบบที่เลือก

**วิธีคิดใหม่: โค้ดค้นและให้คะแนน โมเดลตีความและอธิบาย**

```
ข้อความ → 1 ตีความ (JSON) → 2 ค้นกว้าง → 3 ตัดเล่มที่ปฏิเสธ + ให้คะแนน → 4 กระจายสำนักพิมพ์ → 5 โมเดลอธิบาย
             ↑________________________ ฟีดแบ็ก / "ไม่ใช่" _______________________|
```

**A. คะแนนความตรง 0–100**: แสดงบนการ์ดเป็น "ตรง 82%" กดดูที่มาได้

| ส่วน | เต็ม | วัดจาก |
| --- | --- | --- |
| ตรงกับที่ขอ | 60 | แนว (แนวหายากมีน้ำหนักกว่า), ผู้แต่ง, ประเภท, ความใกล้ของเรื่องย่อ/ปก (`bge-m3` ที่มีอยู่) |
| ตรงรสนิยม | 20 | ชั้นหนังสือ + ฟีดแบ็กของคนนั้น |
| ข้อมูลเล่ม | 10 | สัญญาณเดิม แต่ **เทียบอันดับภายในสำนักพิมพ์เดียวกัน** |
| ความสดใหม่ของคำแนะนำ | 10 | ยังไม่เคยโชว์ให้คนนี้ |

- ส่วนที่ไม่มีข้อมูลให้ตัดออกแล้วคิดสัดส่วนใหม่; ถ้าขอ "อะไรก็ได้" ไม่โชว์เปอร์เซ็นต์ เพราะไม่มีอะไรให้เทียบ
- คำอธิบายบอกชัดว่าเป็นความตรงกับคำขอ ไม่ใช่เรตติ้งหนังสือ

**B. เลิกจมกับคำตอบเดิม**: เพิ่ม `shown` / `rejected` ใน `ChatRequest` แล้ว**ให้โค้ดตัดออก ไม่ใช่ขอให้โมเดลจำ**
- จับ "ไม่ใช่ / ไม่เอา / เคยอ่านแล้ว / เอาเรื่องอื่น" ก่อนถึงโมเดล (ต่อยอดจาก `routed` ใน `loop.ts`) แล้วค้นใหม่ด้วยคำใบ้เดิม + คำใบ้ใหม่
- ปฏิเสธ 2 ครั้งติด: ต้องถามคำถามแยกแยะ 1 ข้อ ห้ามเดาต่อ
- ถ้าผู้ใช้พิมพ์ชื่อเรื่องเอง ยังค้นเจอเสมอแม้เคยปฏิเสธ

**C. เรื่องย่อและปก**
- ทำชุดเฉลย 40 ปก เทียบ prompt/ขนาดภาพ แล้วใช้แบบที่แม่นสุด ก่อนรันเต็ม
- มังงะอ่าน **ปกเล่มแรกของแต่ละซีรีส์ก่อน** (ไม่เกิน ~9 ชม. แทน ~32 ชม.)
- เล่มที่ไม่มีเรื่องย่อ ใช้ของเล่มอื่นในซีรีส์เดียวกัน; ใช้เวกเตอร์นี้กับ "คล้ายเรื่อง X" ด้วย

**D. กระจายสำนักพิมพ์และเรื่องเก่า**: จาก 6 เล่ม ต้องมีอย่างน้อย 3 สำนักพิมพ์ และ 1 ช่องสำหรับเรื่องเก่า/เรื่องที่ไม่ค่อยถูกโชว์ที่ยังตรงคำขอ ยกเว้นผู้ใช้ระบุสำนักพิมพ์ หรือมีเล่มที่ตรงไม่พอ

**E. ฟีดแบ็กและการเรียนรู้**
- ใต้คำตอบ: "ตรง" / "ไม่ตรง"; บนการ์ด: "ไม่ใช่เล่มนี้"
- กดไม่ตรง: มีตัวเลือกเร็ว (เคยอ่านแล้ว, คนละแนว, ไม่ใช่เล่มที่หา, ข้อมูลผิด) และช่องเหตุผล **ไม่บังคับทั้งคู่** แล้วมีปุ่ม "หาใหม่ให้"
- เรียนรู้ 3 ระดับ: (1) ทันทีในบทสนทนา (2) รสนิยมของคนนั้น (3) ภาพรวม เมื่อผู้ใช้ล็อกอิน ≥5 คนเห็นตรงกัน และปรับได้ไม่เกิน ±5 คะแนน
- นี่คือการปรับคะแนน **ไม่ใช่การเทรนโมเดลใหม่** ซึ่งเครื่อง 6 GB และจำนวนข้อมูลยังไม่พอ
- เหตุผลที่พิมพ์มาไม่ถูกใส่ใน prompt ของคนอื่น (กันปั่น) และแจ้งในฟอร์มว่าคำถาม/คำตอบจะถูกส่งไปด้วย; เก็บ 180 วัน

**F. หน้าพูดคุยใหม่ `/ask`**
- เต็มหน้า: ประวัติ (ซ้าย) บทสนทนา (กลาง) ชั้นหนังสือผลลัพธ์พร้อมคะแนน (ขวา); มือถือเป็นคอลัมน์เดียว
- ทางเข้า: ช่องบนหน้าแรก, เมนูหลัก, ปุ่ม Ask แบบเด่น, แท็บ Ask บนมือถือ; แผงเดิมกว้างขึ้นเป็น 480px และมีปุ่มขยายเป็นเต็มหน้า
- ใช้บทสนทนาชุดเดียวกัน (`chatSession.ts`) และสี/ฟอนต์เดิมใน `src/index.css`; ช่องค้นหายังเป็นตัวหลักของหน้าแรกตาม `PRODUCT.md`

**โมเดล**: ใช้ `qwen3:8b` ต่อ ทุกอย่างอยู่ใน `core/` จึงใช้กับ Claude Haiku ได้ถ้าภายหลังมี API key

## Workflow (9 agents, skill บังคับทุกงาน)

| ขั้น | งาน | ไฟล์ที่ถือ | Skill บังคับ |
| --- | --- | --- | --- |
| 0 เตรียม (ผมทำเอง) | แตก branch `librarian-v2`, commit งานแชทที่ค้างเป็นจุดย้อนกลับในเครื่อง, แก้สัญญาข้อมูล 2 ไฟล์ให้ตรงกัน, บันทึก workflow นี้ที่ `prompts/chatbot-v2.workflow.md` | `src/types/chat.ts`, `_shared/chat-contract.ts` | `workflow-authoring` |
| 1 วัดก่อนแก้ | W1 ชุดทดสอบ 40 คำถาม + ค่าเริ่มต้น | `supabase/tests/chat-v2-eval.mjs` | `run` |
| 2 สร้าง (ขนาน) | W2 คะแนน + กระจายสำนักพิมพ์: แยก `recommend()` ออกจาก `tools.ts` | `core/recommend.ts`, `recommendScore.ts`, `tools.ts` | `claude-api` |
| | W3 อ่านปก/เรื่องย่อ + ชุดเฉลย | `scripts/describe/**`, `core/describe.ts` | `claude-api` |
| | W4 หน้า `/ask` + ปุ่มฟีดแบ็ก + คะแนนบนการ์ด | `src/components/chat/**`, `src/pages/AskPage.tsx`, `src/lib/chat*.ts`, layout, `App.tsx`, `HomePage.tsx` | `impeccable`, `frontend-design`, `emil-design-eng`, `ui-ux-pro-max`, `vercel-react-best-practices` |
| | W5 เก็บฟีดแบ็ก: migration (RLS, จำกัดความถี่), API, สรุปหน้าแอดมิน | `supabase/migrations/*_chat_feedback.sql`, `src/api/chatFeedback.ts`, `src/components/admin/` | `security-review`, `dataviz` |
| 3 รวม | W6 ขั้นตีความ, การปฏิเสธ, ฟีดแบ็กเข้าคะแนน, prompt ทั้งสองชุด, คู่มือเว็บใน prompt | `core/intent.ts`, `loop.ts`, `validate.ts`, `supabaseDb.ts`, `systemPrompt*.ts`, `routes.ts`, `tools.ts` | `claude-api` |
| 4 ตรวจ (ขนาน) | W7 รันชุดทดสอบซ้ำ + ตรวจบั๊ก | อ่านอย่างเดียว | `code-review` |
| | W8 ตรวจหน้าจอ, การเข้าถึง, ความเร็ว | อ่านอย่างเดียว | `web-design-guidelines`, `web-performance-optimization`, `built-in-browser` |
| 5 แก้ | W9 แก้ตามผลตรวจ แล้วเก็บงาน | ตามรายการที่ยืนยันแล้ว | `simplify` |

```js
export const meta = { name: 'librarian-v2', description: 'Score, rejection memory, cover index, feedback and /ask page for the Librarian',
  phases: [{title:'Baseline'},{title:'Build'},{title:'Integrate'},{title:'Verify'},{title:'Fix'}] }
// brief(id) = งาน + ไฟล์ที่ถือ + skill บังคับ + เกณฑ์ผ่าน จากตารางนี้; REPORT บังคับให้รายงาน skills_used
phase('Baseline');  const base  = await agent(brief('W1'), {schema: REPORT})
phase('Build');     const built = await parallel(['W2','W3','W4','W5'].map(id => () => agent(brief(id, base), {label: id, phase: 'Build', schema: REPORT})))
if (built.some(r => !r?.ok)) return {stopped: 'Build', base, built}
phase('Integrate'); const core  = await agent(brief('W6', built), {schema: REPORT})
if (!core?.ok) return {stopped: 'Integrate', base, built, core}
phase('Verify');    const found = await parallel(['W7','W8'].map(id => () => agent(brief(id, base), {label: id, phase: 'Verify', schema: FINDINGS})))
phase('Fix');       const fixed = await agent(brief('W9', found), {schema: REPORT})
return {base, built, core, found, fixed}
```

- ไม่ใช้ worktree แยก เพราะไฟล์แชทยังไม่ถูก commit บน `main`; ใช้การแบ่งไฟล์ไม่ให้ทับกันแทน
- W1, W3, W7 ใช้ GPU ตัวเดียวกัน จึงไม่ให้รันพร้อมกัน
- **หลัง workflow**: รันอ่านปกเต็มข้ามคืนเบื้องหลัง (นิยาย ~6 ชม. แล้วมังงะเล่มแรก ~9 ชม. รวมเวกเตอร์เพิ่มจากนี้) หยุดและทำต่อได้

**Skill เพิ่ม**: ไม่จำเป็นต้องลง ที่มีอยู่ครอบคลุม ช่องว่างเดียวคือ skill เฉพาะ Postgres/Supabase สำหรับ W5 ถ้าอยากได้บอกผม ผมจะใช้ `find-skills` หาให้เลือก

## สิ่งที่ต้องให้คุณอนุมัติแยก (กระทบเว็บจริง)

1. รัน migration ฟีดแบ็กบน Supabase จริง: ก่อนหน้านั้นฟีดแบ็กยังใช้ได้ แต่เก็บเฉพาะในเครื่องของผู้ใช้
2. push / merge เข้า `main` เพื่อขึ้นเว็บ
3. เติมเรื่องย่อที่ขาดลงฐานข้อมูลจริง (ไม่อยู่ในรอบนี้)

## Verification

| ปัญหา | เกณฑ์ผ่าน (เทียบค่าที่ W1 วัดได้) |
| --- | --- |
| คะแนน | การ์ดแนะนำที่มีเงื่อนไขมีคะแนน 100% และผลบวกย่อยตรงกับยอดรวม |
| ตอบเดิม | 10 บทสนทนาที่ปฏิเสธต่อเนื่อง: เล่มที่ถูกปฏิเสธกลับมา **0 ครั้ง** |
| ปก/เรื่องย่อ | เล่มที่ถูกอยู่ใน 6 อันดับแรก ≥80% ของชุดเฉลยที่อยู่ในดัชนี |
| สำนักพิมพ์ | Phoenix Next + Luckpim ≤35% ของการ์ด และรวมทุกคำถามมี ≥12 สำนักพิมพ์ |
| วิธีคิด | เลือกเครื่องมือถูก ≥95%, ชื่อที่แต่งขึ้น 0, เวลากลาง ≤12 วินาที |
| ฟีดแบ็ก | กดได้โดยไม่ใส่เหตุผล, มีผลในคำตอบถัดไป, ผู้ใช้อ่านของคนอื่นไม่ได้ |
| หน้าแชท | ผ่านที่ 375 / 768 / 1280px ทั้งสว่างและมืด, คีย์บอร์ดใช้ได้, เปิดได้ใน 1 แตะจากหน้าแรก |

คำสั่ง: `npm run test:chat`, `npm run test:db`, `npm run test:chat:local`, `npm run typecheck`, `npm run build`, `npm run check:bundle` แล้วลองจริงในเบราว์เซอร์กับ `npm run chat:local` + `npm run dev` ถ้าเกณฑ์ไหนไม่ผ่านจะรายงานตัวเลขจริง ไม่ปรับเกณฑ์ลงเอง
