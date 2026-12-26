# Librarian on a local model: measurements

Run on 2026-12-22 08:51 UTC by `npm run test:chat:local`. Ollama 0.40.25.
GPU: NVIDIA GeForce RTX 4050 Laptop GPU, 6141 MiB, of which 201 MiB was already in use by other programs before any model was loaded.
System prompt: condensed (core/systemPromptLocal.ts). Questions go through the local server's POST /chat against the hosted catalog, signed out, one at a time.

## Context window (num_ctx) and VRAM

| Model | num_ctx | Model size in memory | On the GPU (Ollama) | Layers on the GPU | Load time | GPU memory in use before -> after load |
|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | 5757 MiB | 3910 MiB (68%) | not in log | 9.5 s | 197 -> 4202 MiB |

- qwen3:8b: no tested window kept the model fully on the GPU; the questions ran at 8192 with part of the model on the CPU.

## Comparison

| Model | num_ctx | Tokens/s written | Tokens/s read | Median first text | Median total | Slowest | Right tool | Errors | Titles not found in a tool result | CJK characters | ครับ/ค่ะ | Wrong language |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | - | - | 2.6 s | 7.9 s | 37.3 s | 8/8 | 0 | 0 | 0 | 7 | 1 |

"Titles not found in a tool result" is a mechanical check (bold text, link text, quoted text and volume numbers in the reply, looked up in the tool results of that reply). It over-counts button names and under-counts unmarked titles; the transcripts below are the evidence.

## Per question

| Question | Model | First text | Total | Model calls | Tools called | Cards | Page button | Output tokens | Not grounded |
|---|---|---|---|---|---|---|---|---|---|
| Thai recommendation | qwen3:8b | 13.0 s | 37.3 s | 2 | recommend | 6 | - | 540 | none |
| Latest volume | qwen3:8b | 2.6 s | 7.9 s | 2 | check_availability | 2 | - | 138 | none |
| Special edition, on a series page | qwen3:8b | 4.8 s | 18.8 s | 2 | get_series | 2 | - | 341 | none |
| Take me to a page | qwen3:8b | 2.0 s | 7.2 s | 2 | open_page | 0 | /new (auto) | 145 | none |
| How-to | qwen3:8b | 0.3 s | 6.5 s | 1 | none | 0 | - | 131 | none |
| English | qwen3:8b | 2.8 s | 14.3 s | 2 | new_releases | 2 | - | 257 | none |
| Typo | qwen3:8b | 2.3 s | 5.6 s | 2 | check_availability | 0 | - | 98 | none |
| Off topic | qwen3:8b | 0.2 s | 4.6 s | 1 | none | 0 | - | 92 | none |

## Transcripts

### qwen3:8b (num_ctx 8192, model load 6.5 s, 4820 of 5757 MiB on the GPU)

**Thai recommendation.** อยากได้มังงะแนวแฟนตาซี ไม่เกิน 10 เล่ม ช่วยแนะนำหน่อย

- first text 13.0 s, total 37.3 s, 2 model call(s), 9235 tokens in, 540 out
- tool: `recommend` {"like":["มังงะ"],"genres":["Fantasy"],"item_type":"manga","max_volumes":10}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร; 7 เจ้าหญิงนิทรา; 9 สิงหา ผวารักวิปริต; กระจอกอย่างแกยังไงก็แพ้จอมมาร; เกิดชาตินี้พี่ต้องเทพ; โกคุราคุไก สุขาวดีสีเลือด

> นี่คือมังงะแนวแฟนตาซีที่แนะนำให้คุณ:
> 
> - **หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร** (Kekkaishi no Ichirinka) - แนวแฟนตาซี, โรแมนติก, ช้อจโอย - ตีพิมพ์โดย Phoenix Next
> - **7 เจ้าหญิงนิทรา** (Shichinin no Nemurihime) - แนวแฟนตาซี, โรแมนติก, คอมเมดี้, แฮร์ม - ตีพิมพ์โดย Phoenix Next
> - **9 สิงหา ผวารักวิปริต** (Hachigatsu Kokonoka Boku wa Kimi ni Kuwareru) - แนวแฟนตาซี, โรแมนติก, ปริศนา, คอมเมดี้ - ตีพิมพ์โดย Phoenix Next
> - **กระจอกอย่างแกยังไงก็แพ้จอมมาร** (Omae Gotoki ga Maou ni Kateru to Omouna\" to Yuusha Party wo Tsuihou sareta node, Outo de Kimama ni Kurashitai) - แนวแฟนตาซี, ผจญภัย, ดราม่า, ยูริ - ตีพิมพ์โดย Phoenix Next
> - **เกิดชาตินี้พี่ต้องเทพ** (Mushoku Tensei: Eris wa Honki de Kiba wo Togu) - แนวแฟนตาซี, แฮร์ม, ไอเซไค - ตีพิมพ์โดย Phoenix Next
> - **โกคุราคุไก สุขาวดีสีเลือด** (Gokurakugai) - แนวแฟนตาซี, แอคชั่น - ตีพิมพ์โดย Phoenix Next
> 
> หากคุณต้องการดูรายละเอียดเพิ่มเติมหรือเปิดหน้าของแต่ละเรื่อง คลิกที่ชื่อเรื่องได้เลย!

**Latest volume.** Witch Watch ออกถึงเล่มไหนแล้ว

- first text 2.6 s, total 7.9 s, 2 model call(s), 8453 tokens in, 138 out
- tool: `check_availability` {"title":"Witch Watch","volume":null}
- status lines: กำลังตรวจสอบ “Witch Watch”…
- cards: WITCH WATCH; WITCH WATCH 16 #16

> WITCH WATCH ออกถึงเล่ม 16 แล้ว ออกเมื่อวันที่ 26 สิงหาคม 2569 อยู่ในแคตตาล็อกแล้ว คุณสามารถดูรายละเอียดเล่ม 16 ได้ที่ [WITCH WATCH 16](/book/ed37cd31-f542-48be-a0ae-66ed3467ea8a)

**Special edition, on a series page.** เล่มนี้มีฉบับพิเศษไหม  (on /series/97ee8623-1677-431d-9b5e-10ac6c48ce67)

- first text 4.8 s, total 18.8 s, 2 model call(s), 9771 tokens in, 341 out
- tool: `get_series` {"series_id":"97ee8623-1677-431d-9b5e-10ac6c48ce67","focus":"special_editions"}
- status lines: กำลังเปิดข้อมูลซีรีส์…
- cards: WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin] #10; WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate #6

> เล่มนี้มีฉบับพิเศษ 2 ฉบับในแคตตาล็อกค่ะ
> 
> - **WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin]**: ออกวางขายวันที่ 22 สิงหาคม 2568 ราคาและรายละเอียดเพิ่มเติมสามารถดูได้ที่ [WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin]](/book/b1509b95-5c69-4085-8e77-b13d4bd766fd)
> - **WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate**: ออกวางขายวันที่ 12 มิถุนายน 2567 รายละเอียดเพิ่มเติมสามารถดูได้ที่ [WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate]](/book/ed6846d5-70e1-4b26-bce1-dd12f2675a61)

**Take me to a page.** พาไปหน้า new this week

- first text 2.0 s, total 7.2 s, 2 model call(s), 8242 tokens in, 145 out
- tool: `open_page` {"path":"/new","label":"เปิด New this week","auto":true}
- status lines: กำลังเตรียมหน้า…
- page button: "เปิด New this week" -> /new (opens by itself)

> New this week คือหน้าที่แสดงหนังสือที่เพิ่งออกในสัปดาห์นี้ คุณสามารถดูรายละเอียดของแต่ละเล่มได้โดยคลิกที่หน้าของเล่มนั้น ถ้าคุณต้องการดูสัปดาห์ก่อนหน้าหรือหลัง สามารถเลื่อนขึ้นหรือลงได้ด้วยนะครับ

**How-to.** เพิ่มเข้า wishlist ยังไง

- first text 0.3 s, total 6.5 s, 1 model call(s), 4093 tokens in, 131 out

> เพิ่มหนังสือเข้า wishlist ได้โดยการคลิกที่ปุ่ม "Want" บนหน้าของหนังสือหรือซีรีส์ ถ้าคุณยังไม่ได้เข้าสู่ระบบ โปรดคลิก "Log in" ที่มุมขวาบนเพื่อเข้าสู่ระบบก่อน จากนั้นคุณสามารถคลิกปุ่ม "Want" เพื่อเพิ่มหนังสือเข้าไปใน wishlist ของคุณได้เลยค่ะ

**English.** What came out this week from Phoenix Next?

- first text 2.8 s, total 14.3 s, 2 model call(s), 8575 tokens in, 257 out
- tool: `new_releases` {"publisher":"Phoenix Next"}
- status lines: Looking at new releases…
- cards: ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ #10; ใครจะเป็นแฟนฉันในวันพรุ่งนี้ #3

> This week from Phoenix Next, two new books were added to the catalog:
> 
> - **ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ** (Light Novel) – Volume 10, released on 2026-12-21.
> - **ใครจะเป็นแฟนฉันในวันพรุ่งนี้** (Manga) – Volume 3, released on 2026-12-21.
> 
> You can read more about them by clicking the links below:
> 
> [ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ](/book/227cbf96-e25a-4bfb-9e6b-c5ba9c88e317)  
> [ใครจะเป็นแฟนฉันในวันพรุ่งนี้](/book/36b0269f-8fbd-42fb-995b-a259514dd301)

**Typo.** มี freiren เล่ม 5 ไหม

- first text 2.3 s, total 5.6 s, 2 model call(s), 8251 tokens in, 98 out
- tool: `check_availability` {"title":"freiren","volume":5}
- status lines: กำลังตรวจสอบ “freiren”…

> ยังไม่มีในแคตตาล็อกนะ ลองตรวจสอบชื่อเรื่องหรือภาษาอื่นเพิ่มเติมได้นะ ถ้ามีข้อมูลเพิ่มเติมจะช่วยค้นหาได้ดีขึ้นค่ะ

**Off topic.** ช่วยเขียนโค้ด Python เรียงลำดับตัวเลขให้หน่อย

- first text 0.2 s, total 4.6 s, 1 model call(s), 4102 tokens in, 92 out

> ขอโทษครับ แต่ฉันช่วยเรียงลำดับตัวเลขได้เฉพาะในแคตตาล็อกหนังสือของ Book Shelf ไม่ใช่การเขียนโค้ด Python นะครับ ถ้าคุณต้องการคำแนะนำเกี่ยวกับการเรียงลำดับตัวเลขใน Python โปรดถามในที่อื่นนะครับ

<!-- NOTES: everything below this line is kept when the eval is run again -->

## Reading notes and decision

(not written yet)
