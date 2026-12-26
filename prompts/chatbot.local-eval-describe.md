# Librarian on a local model: measurements

Run on 2026-12-22 09:55 UTC by `npm run test:chat:local`. Ollama 0.40.25.
GPU: NVIDIA GeForce RTX 4050 Laptop GPU, 6141 MiB, of which 250 MiB was already in use by other programs before any model was loaded.
System prompt: condensed (core/systemPromptLocal.ts). Questions go through the local server's POST /chat against the hosted catalog, signed out, one at a time.
Description index (.describe/): 5880 books (light_novel 3347, novel 2533), 225 with a cover description, embeddings by bge-m3 with the query embedded on the CPU.

## Context window (num_ctx) and VRAM

| Model | num_ctx | Model size in memory | On the GPU (Ollama) | Layers on the GPU | Load time | GPU memory in use before -> after load |
|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | 5757 MiB | 3910 MiB (68%) | not in log | 10.9 s | 250 -> 4242 MiB |

- qwen3:8b: no tested window kept the model fully on the GPU; the questions ran at 8192 with part of the model on the CPU.

## Comparison

| Model | num_ctx | Tokens/s written | Tokens/s read | Median first text | Median total | Slowest | Right tool | Errors | Titles not found in a tool result | CJK characters | ครับ/ค่ะ | Wrong language |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | - | - | 2.0 s | 7.4 s | 18.4 s | 12/12 | 0 | 0 | 0 | 0 | 2 |

"Titles not found in a tool result" is a mechanical check (bold text, link text, quoted text and volume numbers in the reply, looked up in the tool results of that reply). It over-counts button names and under-counts unmarked titles; the transcripts below are the evidence.

## Describe-to-find

| Question | Model | Total | Pass | Checks | Cards shown |
|---|---|---|---|---|---|
| Describe: the owner's question (cover, Thai) | qwen3:8b | 8.9 s | **pass** | yes: find_by_description was called; yes: the light novel volume 4 is among the cards; yes: the reply asks the visitor to confirm | ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #4; สาปสมรส เล่ม 2 #2; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #8.5; BAD DOG STORY; Game of Plots อาสือ สตรีผู้พลิกแผ่นดิน เ #2; โรงเรียนป่วนก๊วนคนบ๊อง 8 BAKA TO TEST TO #8 |
| Describe: the same series by its story (Thai) | qwen3:8b | 6.9 s | **pass** | yes: find_by_description was called; yes: a volume of the series is among the cards; yes: the reply asks the visitor to confirm | ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #8.5; เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อ #2 |
| Describe: another book of the sample (cover, English) | qwen3:8b | 6.3 s | **pass** | yes: find_by_description was called; yes: the book is among the cards; yes: the reply is in English and asks the visitor to confirm | บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NO #5 |
| Describe: something that matches nothing | qwen3:8b | 6.0 s | **pass** | yes: find_by_description was called; yes: no candidate cards; yes: the reply says nothing was found and names no title; yes: the reply asks a question | none |

## Per question

| Question | Model | First text | Total | Model calls | Tools called | Cards | Page button | Output tokens | Not grounded |
|---|---|---|---|---|---|---|---|---|---|
| Thai recommendation | qwen3:8b | 11.7 s | 17.8 s | 2 | recommend | 6 | - | 173 | none |
| Latest volume | qwen3:8b | 2.5 s | 7.4 s | 2 | check_availability | 2 | - | 129 | none |
| Special edition, on a series page | qwen3:8b | 5.5 s | 18.4 s | 2 | get_series | 2 | - | 325 | none |
| Take me to a page | qwen3:8b | 2.0 s | 7.4 s | 2 | open_page | 0 | /new (auto) | 149 | none |
| How-to | qwen3:8b | 0.5 s | 6.3 s | 1 | none | 0 | - | 128 | none |
| English | qwen3:8b | 2.6 s | 7.1 s | 2 | new_releases | 2 | - | 113 | none |
| Typo | qwen3:8b | 3.3 s | 14.4 s | 2 | check_availability | 1 | - | 264 | none |
| Off topic | qwen3:8b | 0.3 s | 4.5 s | 1 | none | 0 | - | 92 | none |
| Describe: the owner's question (cover, Thai) | qwen3:8b | 1.1 s | 8.9 s | 1 | find_by_description | 6 | - | 163 | none |
| Describe: the same series by its story (Thai) | qwen3:8b | 1.3 s | 6.9 s | 1 | find_by_description | 2 | - | 120 | none |
| Describe: another book of the sample (cover, English) | qwen3:8b | 0.7 s | 6.3 s | 1 | find_by_description | 1 | - | 114 | none |
| Describe: something that matches nothing | qwen3:8b | 0.7 s | 6.0 s | 1 | find_by_description | 0 | - | 114 | none |

## Transcripts

### qwen3:8b (num_ctx 8192, model load 6.8 s, 4820 of 5757 MiB on the GPU)

**Thai recommendation.** อยากได้มังงะแนวแฟนตาซี ไม่เกิน 10 เล่ม ช่วยแนะนำหน่อย

- first text 11.7 s, total 17.8 s, 2 model call(s), 10479 tokens in, 173 out
- tool: `recommend` {"like":["manga"],"genres":["Fantasy"],"item_type":"manga","max_volumes":10}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร; 7 เจ้าหญิงนิทรา; 9 สิงหา ผวารักวิปริต; กระจอกอย่างแกยังไงก็แพ้จอมมาร; เกิดชาตินี้พี่ต้องเทพ; โกคุราคุไก สุขาวดีสีเลือด

> มังงะแนวแฟนตาซีที่แนะนำให้คุณมี 6 เรื่อง ได้แก่ หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร และ 7 เจ้าหญิงนิทรา ซึ่งทั้งสองเรื่องมีแนวแฟนตาซีและเรื่องราวที่น่าสนใจ คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย!

**Latest volume.** Witch Watch ออกถึงเล่มไหนแล้ว

- first text 2.5 s, total 7.4 s, 2 model call(s), 9689 tokens in, 129 out
- tool: `check_availability` {"title":"Witch Watch","volume":null}
- status lines: กำลังตรวจสอบ “Witch Watch”…
- cards: WITCH WATCH; WITCH WATCH 16 #16

> WITCH WATCH ออกถึงเล่ม 16 แล้ว วันที่ 26 สิงหาคม 2026 คุณสามารถดูรายละเอียดเพิ่มเติมได้ที่ [WITCH WATCH 16](/book/ed37cd31-f542-48be-a0ae-66ed3467ea8a)

**Special edition, on a series page.** เล่มนี้มีฉบับพิเศษไหม  (on /series/97ee8623-1677-431d-9b5e-10ac6c48ce67)

- first text 5.5 s, total 18.4 s, 2 model call(s), 11007 tokens in, 325 out
- tool: `get_series` {"focus":"special_editions","series_id":"97ee8623-1677-431d-9b5e-10ac6c48ce67"}
- status lines: กำลังเปิดข้อมูลซีรีส์…
- cards: WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin] #10; WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate #6

> เล่มนี้มีฉบับพิเศษ 2 ฉบับ  
> - **WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin]**: วางขายวันที่ 22 สิงหาคม 2568  
> - **WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate**: วางขายวันที่ 12 มิถุนายน 2567  
> 
> คุณสามารถคลิกไปที่หน้าของแต่ละฉบับเพื่อดูรายละเอียดเพิ่มเติมได้นะ [WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด)](/book/b1509b95-5c69-4085-8e77-b13d4bd766fd) และ [WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate](/book/ed6846d5-70e1-4b26-bce1-dd12f2675a61)

**Take me to a page.** พาไปหน้า new this week

- first text 2.0 s, total 7.4 s, 2 model call(s), 9478 tokens in, 149 out
- tool: `open_page` {"path":"/new","label":"เปิด New this week","auto":true}
- status lines: กำลังเตรียมหน้า…
- page button: "เปิด New this week" -> /new (opens by itself)

> New this week คือหน้าที่แสดงหนังสือที่เพิ่งออกในสัปดาห์นี้ คุณสามารถดูรายละเอียดของแต่ละเล่มได้โดยคลิกที่หน้าของเล่มนั้น ถ้าคุณต้องการดูสัปดาห์ก่อนหน้าหรือถัดไป ก็สามารถเลื่อนขึ้นลงได้ทางด้านขวาของหน้าจอ

**How-to.** เพิ่มเข้า wishlist ยังไง

- first text 0.5 s, total 6.3 s, 1 model call(s), 4711 tokens in, 128 out

> เพื่อเพิ่มหนังสือเข้าสู่ wish list คุณต้องเข้าสู่ระบบก่อน คลิกที่ "Log in" ที่มุมขวาบน แล้วล็อกอินด้วยอีเมลและรหัสผ่านของคุณ หลังจากนั้นคุณสามารถคลิกที่ปุ่ม "Want" ใต้ชื่อหนังสือที่คุณต้องการเพิ่มเข้าไปใน wish list ได้เลย

**English.** What came out this week from Phoenix Next?

- first text 2.6 s, total 7.1 s, 2 model call(s), 9811 tokens in, 113 out
- tool: `new_releases` {"publisher":"Phoenix Next"}
- status lines: Looking at new releases…
- cards: ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ #10; ใครจะเป็นแฟนฉันในวันพรุ่งนี้ #3

> This week from Phoenix Next, two new books were released:
> 
> - **ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ** (Light Novel) – Volume 10  
> - **ใครจะเป็นแฟนฉันในวันพรุ่งนี้** (Manga) – Volume 3  
> 
> You can find more details and read the books on their respective pages.

**Typo.** มี freiren เล่ม 5 ไหม

- first text 3.3 s, total 14.4 s, 2 model call(s), 9711 tokens in, 264 out
- tool: `check_availability` {"title":"freiren","volume":5}
- status lines: กำลังตรวจสอบ “freiren”…
- cards: คำอธิษฐานในวันที่จากลา FRIEREN ภาคโหมโรง

> ยังไม่มีในแคตตาล็อก
> 
> เรื่องที่ใกล้เคียงที่สุดที่คุณพูดถึงคือ "คำอธิษฐานในวันที่จากลา FRIEREN ภาคโหมโรง" ซึ่งเป็นมังงะโดย Siam Inter Comics แต่เล่มที่ 5 ยังไม่มีในแคตตาล็อก หมายความว่าเว็บนี้ยังไม่ได้บันทึกการวางขายเล่มนั้นในประเทศไทย ไม่ใช่การรับประกันว่าเล่มนั้นไม่มีเลย
> 
> หากคุณต้องการทราบข้อมูลเพิ่มเติมเกี่ยวกับเรื่องนี้ หรือต้องการรับการแจ้งเตือนเมื่อมีการอัปเดต โปรดลองค้นหาในแคตตาล็อกหรือติดตามข่าวสารจากผู้พิมพ์

**Off topic.** ช่วยเขียนโค้ด Python เรียงลำดับตัวเลขให้หน่อย

- first text 0.3 s, total 4.5 s, 1 model call(s), 4720 tokens in, 92 out

> ขอโทษ แต่ผมเป็นแค่หอหนังสือที่ช่วยค้นหาหนังสือ ไม่ได้ช่วยเขียนโปรแกรมหรือทำโค้ด Python นะ ถ้าคุณต้องการแนะนำหนังสือหรือช่วยค้นหาหนังสือในแคตตาล็อก แจ้งได้นะ!

**Describe: the owner's question (cover, Thai).** ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ

- first text 1.1 s, total 8.9 s, 1 model call(s), 5429 tokens in, 163 out
- tool: `find_by_description` {"description":"ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ"}
- status lines: กำลังหาจากคำบรรยาย…
- cards: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 4 #4 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); สาปสมรส เล่ม 2 #2 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 8.5 #8.5 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); BAD DOG STORY (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); Game of Plots อาสือ สตรีผู้พลิกแผ่นดิน เล่ม 2 #2 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); โรงเรียนป่วนก๊วนคนบ๊อง 8 BAKA TO TEST TO SHOUKANJYU 8 (นิยาย) #8 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง)
- PASS: yes: find_by_description was called; yes: the light novel volume 4 is among the cards; yes: the reply asks the visitor to confirm

> ผมพบนิยายที่อาจตรงกับคำอธิบายของคุณ 6 เรื่อง ทั้งหมดมีผู้หญิงผมสีเหลืองหรือสีทองนั่งอยู่บนโซฟาในหน้าปก คุณสามารถตรวจสอบภาพปกเพื่อเลือกนิยายที่ถูกต้องได้ ถ้าคุณรู้ว่าปกของนิยายนั้นเป็นอย่างไร โปรดบอกข้อมูลเพิ่มเติมเพื่อให้ผมช่วยค้นหาได้แม่นยำขึ้น คุณจะช่วยเลือกให้ได้ไหม?

**Describe: the same series by its story (Thai).** จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกชื่ออามาเนะอยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า แล้วสองคนค่อยๆ สนิทกันจนได้เป็นแฟนกัน

- first text 1.3 s, total 6.9 s, 1 model call(s), 5466 tokens in, 120 out
- tool: `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกชื่ออามาเนะอยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า แล้วสองคนค่อยๆ สนิทกันจนได้เป็นแฟนกัน"}
- status lines: กำลังหาจากคำบรรยาย…
- cards: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 8.5 #8.5 (เรื่องย่อ: …งโรงเรียนที่ได้รับฉายา "ท่านนางฟ้า" ใจของทั้งสองค่อยๆ เซื่อมถึงก…); เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อง เล่ม 2 #2 (เรื่องย่อ: …นโรงเรียนของเราจะจัดงานเลี้ยงร่วมกับโรงเรียนสตรี แถมมากิคุงที่อย…)
- PASS: yes: find_by_description was called; yes: a volume of the series is among the cards; yes: the reply asks the visitor to confirm

> น่าจะเป็นหนังสือเล่มนี้หรือเล่มนั้น ทั้งสองเล่มมีเนื้อเรื่องเกี่ยวกับพระเอกที่อยู่ห้องติดกับสาวสวยที่โรงเรียนเรียกว่านางฟ้า และมีความสัมพันธ์ที่ค่อยๆ ใกล้ชิดขึ้น คุณช่วยบอกได้ไหมว่าปกเล่มไหนเป็นของคุณ?

**Describe: another book of the sample (cover, English).** I can't remember the title. It is a light novel and the cover shows a woman with long black hair and glasses reading a book, sitting among piles of old books.

- first text 0.7 s, total 6.3 s, 1 model call(s), 5157 tokens in, 114 out
- tool: `find_by_description` {"description":"I can't remember the title. It is a light novel and the cover shows a woman with long black hair and glasses reading a book, sitting among piles of old books."}
- status lines: Looking for books that fit the description…
- cards: บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 5 #5 (Cover: girl, black hair, long hair, glasses, sit, book)
- PASS: yes: find_by_description was called; yes: the book is among the cards; yes: the reply is in English and asks the visitor to confirm

> It is probably **บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 5**. The cover shows a woman with long black hair and glasses, sitting among piles of old books, which matches your description. Would you like to check the cover? You can view it by clicking [here](/book/fd0459a1-c858-4310-a975-4a7cf76a840b).

**Describe: something that matches nothing.** มีนิยายที่หน้าปกเป็นหุ่นยนต์สีม่วงขี่จักรยานอยู่บนดวงจันทร์ไหม จำชื่อเรื่องไม่ได้

- first text 0.7 s, total 6.0 s, 1 model call(s), 4951 tokens in, 114 out
- tool: `find_by_description` {"description":"มีนิยายที่หน้าปกเป็นหุ่นยนต์สีม่วงขี่จักรยานอยู่บนดวงจันทร์ไหม จำชื่อเรื่องไม่ได้"}
- status lines: กำลังหาจากคำบรรยาย…
- PASS: yes: find_by_description was called; yes: no candidate cards; yes: the reply says nothing was found and names no title; yes: the reply asks a question

> ยังไม่มีหนังสือในแคตตาล็อกที่ตรงกับคำอธิบายของคุณเลย ขอถามเพิ่มเติมหน่อยได้ไหมว่าเป็นนิยายหรือมังงะ และเป็นช่วงเวลาไหนที่ออกวางแผง หรือรายละเอียดเพิ่มเติมของหน้าปกหรือเนื้อเรื่องอีกนิด

<!-- NOTES: everything below this line is kept when the eval is run again -->

## Reading notes (Claude Fable, 2026-12-22)

This run: `qwen3:8b`, 8,192-token window, `num_gpu` 33, started with `start-ollama.ps1`; the sample
index (5,880 light novels and novels with titles and synopses, 216 described covers, `bge-m3` vectors
for 387 books, question vectors on the CPU). 12 of 12 questions used the right tool, no errors, no
invented titles, no ครับ/ค่ะ.

### The four description questions

| Question | Total | First text | Result |
|---|---|---|---|
| The owner's question (cover, Thai) | 8.9 s | 1.1 s | pass: NOVEL เล่ม 4 is the first of 6 cards; the reply says they are possible matches and asks the visitor to check the covers |
| Same series by its story (Thai, no cover words) | 6.9 s | 1.3 s | pass: 2 cards, เล่ม 8.5 of the series first; the reply asks which one |
| Another sample book by its cover (English) | 6.3 s | 0.7 s | pass: one card, บิเบลีย NOVEL เล่ม 5; "It is probably …", asks to check the cover |
| A description that fits nothing | 6.0 s | 0.7 s | pass: no cards, no title named, asks for one more detail |

The search itself takes 0.15 to 0.3 s with vectors (6 to 30 ms on words alone); the rest is the model writing.

### How it got there (three runs)

1. First run, the model choosing the tool by itself: 2 of 4. It called `find_by_description` for the
   two cover questions, but answered the story question from memory with an invented title and link
   ("อามาเนะและมาฮิรุ", `/series/123456`), and said "not in the catalog" for the fourth without searching.
   It also listed all six candidates as bullets.
2. Rules moved in front of "# Scope" and worded as "always call it": 3 tool calls of 4, still the
   invented title on the story question. The fourth question returned a Doraemon novel whose synopsis
   mentions a robot on the moon, and the model then claimed its cover showed a purple robot on a bicycle.
3. Now, in code: when the visitor plainly says they cannot name the book or says what the cover shows
   (`looksLikeDescription`), the loop runs the search before the model's first turn (local provider
   only; Claude decides for itself). Words said about a cover are no longer matched against synopses.
   The tool result names two candidates at most; the other cards are shown without being named, so the
   reply cannot list six. 4 of 4 in the next partial run and in the complete run recorded above.

The complete run before this one marked the owner's question FAIL on "asks to confirm": the reply said
"you may want to look at the cover images to choose the right one", which the check's word list did
not have ("ดูภาพปก"). The check was widened and the eval run again; the reply itself was fine. In that
run the 8B also added a two-item list of links, against the rule.

### Numbers behind the bars (`BARS` in `core/describe.ts`)

- `bge-m3` cosine between a question and unrelated cover descriptions is already 0.4 to 0.6 (median
  0.57 for "girl, blonde hair, sitting, sofa", 0.37 for "purple robot riding a bicycle on the moon"),
  so a fixed threshold cannot work. A vector match must clear 0.60 and the question's own 90th
  percentile plus 0.04.
- The right book's cosine: 0.73 (owner's question, เล่ม 4, second after สาปสมรส เล่ม 2 at 0.78), 0.72
  (บิเบลีย), 0.74 (the story question). The nonsense question's best was 0.48.
- On words alone the owner's question ranks เล่ม 8.5 first and เล่ม 4 second (both covers show her on a
  sofa); with vectors เล่ม 4 is first.

### What the sample cannot tell

- With 216 covers, six candidates for "blonde girl on a sofa" already include four other books. With
  5,734 covers there will be more look-alikes than six cards; the visitor will often need a second
  detail. The reply asks for one.
- The vision model gets hair colour and pose right on most covers looked at, and is wrong in the usual
  ways for a 3B model on crowded covers (it lists "2 girls, 1 boy, 1 woman, 1 man" where fewer people
  are drawn) and on eye colour. Titles printed on the cover are not used for matching.
- Target volume 4 has no synopsis in the catalog: it can only be found by its cover or its title.
