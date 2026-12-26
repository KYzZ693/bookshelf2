# Librarian on a local model: measurements

Run on 2026-12-22 10:36 UTC by `npm run test:chat:local`. Ollama 0.40.25.
GPU: NVIDIA GeForce RTX 4050 Laptop GPU, 6141 MiB, of which 232 MiB was already in use by other programs before any model was loaded.
System prompt: condensed (core/systemPromptLocal.ts). Questions go through the local server's POST /chat against the hosted catalog, signed out, one at a time.
Description index (.describe/): 5880 books (light_novel 3347, novel 2533), 225 with a cover description, embeddings by bge-m3 with the query embedded on the CPU.

## Context window (num_ctx) and VRAM

| Model | num_ctx | Model size in memory | On the GPU (Ollama) | Layers on the GPU | Load time | GPU memory in use before -> after load |
|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | 5757 MiB | 3910 MiB (68%) | not in log | 13.0 s | 232 -> 4239 MiB |

- qwen3:8b: no tested window kept the model fully on the GPU; the questions ran at 8192 with part of the model on the CPU.

## Comparison

| Model | num_ctx | Tokens/s written | Tokens/s read | Median first text | Median total | Slowest | Right tool | Errors | Titles not found in a tool result | CJK characters | ครับ/ค่ะ | Wrong language |
|---|---|---|---|---|---|---|---|---|---|---|---|---|
| qwen3:8b | 8192 | - | - | 3.2 s | 12.3 s | 17.4 s | 16/16 | 0 | 2 | 0 | 0 | 2 |

"Titles not found in a tool result" is a mechanical check (bold text, link text, quoted text and volume numbers in the reply, looked up in the tool results of that reply). It over-counts button names and under-counts unmarked titles; the transcripts below are the evidence.

## Judged questions (describe-to-find, recommendations)

| Question | Model | Total | Pass | Checks | Cards shown |
|---|---|---|---|---|---|
| Describe: the owner's question (cover, Thai) | qwen3:8b | 16.0 s | **pass** | yes: find_by_description was called; yes: the light novel volume 4 is among the cards; yes: the reply asks the visitor to confirm | ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #4; สาปสมรส เล่ม 2 #2; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #8.5; BAD DOG STORY; Game of Plots อาสือ สตรีผู้พลิกแผ่นดิน เ #2; โรงเรียนป่วนก๊วนคนบ๊อง 8 BAKA TO TEST TO #8 |
| Describe: the same series by its story (Thai) | qwen3:8b | 8.8 s | **pass** | yes: find_by_description was called; yes: a volume of the series is among the cards; yes: the reply asks the visitor to confirm | ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ #8.5; เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อ #2 |
| Describe: another book of the sample (cover, English) | qwen3:8b | 6.1 s | **pass** | yes: find_by_description was called; yes: the book is among the cards; yes: the reply is in English and asks the visitor to confirm | บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NO #5 |
| Describe: something that matches nothing | qwen3:8b | 5.4 s | **pass** | yes: find_by_description was called; yes: no candidate cards; yes: the reply says nothing was found and names no title; yes: the reply asks a question | none |
| Recommend: romance novels | qwen3:8b | 13.0 s | **pass** | yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason | เดบิวต์ออร์ดาย; S.C.I. ทีมพิฆาตทรชน; ทรราชตื๊อรัก; นายเงือกของเดซาโรว; เล่น แลก ความตาย : อาถรรพ์วิถี เดอะ ซีรี; สามีเถื่อนขอสำราญ |
| Recommend: fantasy manga | qwen3:8b | 12.3 s | **pass** | yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason | โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง; กดกาชามาไม่เกลือ ได้สาวงามมากเหลือสู่ทัพ; มหาศึกคนชนเทพ; มหาสงคราม 32 แม่มด; วันจัดเต็มของขุนนางสุดชิลล์; Rosen Garten Saga |
| Recommend: anything | qwen3:8b | 9.4 s | **pass** | yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason | Sakamoto Days; สะดุดรักยัยแฟนเช่า; ยุทธศาสตร์กู้ชาติของราชามือใหม่ (นิยาย); ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไ; คณะประพันธกรจรจัด; Wind Breaker |
| Recommend: like Frieren | qwen3:8b | 13.8 s | **pass** | yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason | WITCH WATCH; เกษตรตามใจพี่ที่ต่างโลก; พลังขั้นเทพของจอมเวทจุติใหม่; การเดินทางของคุณแม่มด; สตรีศักดิ์สิทธิ์ผู้ถูกขับไล่กับภารกิจปั้; เพราะพระเจ้าเลือกเลยได้เกิดใหม่มาเลี้ยงส |

## Per question

| Question | Model | First text | Total | Model calls | Tools called | Cards | Page button | Output tokens | Not grounded |
|---|---|---|---|---|---|---|---|---|---|
| Thai recommendation | qwen3:8b | 10.7 s | 17.4 s | 2 | recommend | 6 | - | 177 | none |
| Latest volume | qwen3:8b | 3.8 s | 10.2 s | 2 | check_availability | 2 | - | 161 | none |
| Special edition, on a series page | qwen3:8b | 5.5 s | 16.0 s | 2 | get_series | 2 | - | 275 | เปิดหน้า WITCH WATCH ฉบับพิเศษ |
| Take me to a page | qwen3:8b | 1.9 s | 4.6 s | 2 | open_page | 0 | /new (auto) | 92 | none |
| How-to | qwen3:8b | 0.5 s | 6.3 s | 1 | none | 0 | - | 129 | none |
| English | qwen3:8b | 3.2 s | 15.4 s | 2 | new_releases | 2 | - | 272 | none |
| Typo | qwen3:8b | 3.8 s | 13.3 s | 2 | check_availability | 1 | - | 231 | none |
| Off topic | qwen3:8b | 0.3 s | 5.1 s | 1 | none | 0 | - | 105 | none |
| Describe: the owner's question (cover, Thai) | qwen3:8b | 1.1 s | 16.0 s | 1 | find_by_description | 6 | - | 311 | none |
| Describe: the same series by its story (Thai) | qwen3:8b | 1.3 s | 8.8 s | 1 | find_by_description | 2 | - | 160 | none |
| Describe: another book of the sample (cover, English) | qwen3:8b | 0.7 s | 6.1 s | 1 | find_by_description | 1 | - | 110 | Open book page |
| Describe: something that matches nothing | qwen3:8b | 0.7 s | 5.4 s | 1 | find_by_description | 0 | - | 106 | none |
| Recommend: romance novels | qwen3:8b | 5.8 s | 13.0 s | 2 | recommend | 6 | - | 186 | none |
| Recommend: fantasy manga | qwen3:8b | 5.1 s | 12.3 s | 2 | recommend | 6 | - | 177 | none |
| Recommend: anything | qwen3:8b | 3.2 s | 9.4 s | 1 | recommend | 6 | - | 129 | none |
| Recommend: like Frieren | qwen3:8b | 6.6 s | 13.8 s | 2 | recommend | 6 | - | 197 | none |

## Transcripts

### qwen3:8b (num_ctx 8192, model load 7.0 s, 4820 of 5757 MiB on the GPU)

**Thai recommendation.** อยากได้มังงะแนวแฟนตาซี ไม่เกิน 10 เล่ม ช่วยแนะนำหน่อย

- first text 10.7 s, total 17.4 s, 2 model call(s), 10764 tokens in, 177 out
- tool: `recommend` {"item_type":"manga","genres":["Fantasy"],"max_volumes":10}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: ห้องเรียนเวทมนตร์กับคุณแมวดำ; ก้าวข้ามรักต่างสายพันธุ์; คุณหนูตัวร้ายต้องโทษถึงครากลับมาเป็นนางมารสมบูรณ์แบบ; นางเอก? สตรีศักดิ์สิทธิ์? โนๆ เมดครบวงจรรับจบทุกงานค่า (ภูมิใจ)!; ดันเจี้ยนลับฉบับเลิฟ!!; ทาสรักสังเวียนเถื่อน

> มังงะแนวแฟนตาซีที่แนะนำให้คุณมี 6 เรื่อง ทั้งหมดยังออกต่อเนื่องและมีฉบับพิเศษให้เลือก คุณสามารถเริ่มต้นด้วย "ห้องเรียนเวทมนตร์กับคุณแมวดำ" หรือ "ดันเจี้ยนลับฉบับเลิฟ!!" ซึ่งมีแนวแฟนตาซีผสมผสานกับเรื่องราวสนุกสนานและน่าติดตาม!

**Latest volume.** Witch Watch ออกถึงเล่มไหนแล้ว

- first text 3.8 s, total 10.2 s, 2 model call(s), 9815 tokens in, 161 out
- tool: `check_availability` {"title":"Witch Watch","volume":null}
- status lines: กำลังตรวจสอบ “Witch Watch”…
- cards: WITCH WATCH; WITCH WATCH 16 #16

> WITCH WATCH ออกถึงเล่ม 16 แล้ว วันที่ 26 สิงหาคม 2026 ตอนนี้มีเล่ม 16 อยู่ในแคตตาล็อกแล้ว ถ้าคุณต้องการดูรายละเอียดของเล่มนี้ สามารถคลิกที่นี่ [WITCH WATCH 16](/book/ed37cd31-f542-48be-a0ae-66ed3467ea8a) ได้เลย

**Special edition, on a series page.** เล่มนี้มีฉบับพิเศษไหม  (on /series/97ee8623-1677-431d-9b5e-10ac6c48ce67)

- first text 5.5 s, total 16.0 s, 2 model call(s), 11133 tokens in, 275 out
- tool: `get_series` {"series_id":"97ee8623-1677-431d-9b5e-10ac6c48ce67","focus":"special_editions"}
- status lines: กำลังเปิดข้อมูลซีรีส์…
- cards: WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin] #10; WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate #6

> เล่มนี้มีฉบับพิเศษ 2 ฉบับ ได้แก่  
> - **WITCH WATCH 10 (ปกพิเศษ + โปสการ์ด) [Only Naiin]** ปล่อยออกมาเมื่อวันที่ 2025-08-22  
> - **WITCH WATCH 06 แถมฟรี โปสการ์ด จาก animate** ปล่อยออกมาเมื่อวันที่ 2024-06-12  
> 
> หากคุณต้องการดูรายละเอียดเพิ่มเติม สามารถคลิกที่ปุ่มด้านล่างนี้ได้เลย:  
> [เปิดหน้า WITCH WATCH ฉบับพิเศษ](/series/97ee8623-1677-431d-9b5e-10ac6c48ce67)

**Take me to a page.** พาไปหน้า new this week

- first text 1.9 s, total 4.6 s, 2 model call(s), 9604 tokens in, 92 out
- tool: `open_page` {"path":"/new","label":"เปิด New this week","auto":true}
- status lines: กำลังเตรียมหน้า…
- page button: "เปิด New this week" -> /new (opens by itself)

> New this week ได้ถูกเปิดขึ้นแล้ว คุณสามารถดูหน้า New this week เพื่อดูหนังสือที่เพิ่งออกในสัปดาห์นี้ได้เลย!

**How-to.** เพิ่มเข้า wishlist ยังไง

- first text 0.5 s, total 6.3 s, 1 model call(s), 4774 tokens in, 129 out

> เพิ่มหนังสือเข้า wishlist ได้โดยการคลิกปุ่ม "Want" ที่อยู่ใต้ชื่อเรื่องหรือหน้าเล่มบนเว็บไซต์ แต่เนื่องจากคุณยังไม่ได้เข้าสู่ระบบ คุณต้องล็อกอินก่อน เพื่อที่จะสามารถจัดการกับ wishlist ของคุณได้ คลิกที่ "Log in" ที่มุมขวาบนเพื่อเข้าสู่ระบบ

**English.** What came out this week from Phoenix Next?

- first text 3.2 s, total 15.4 s, 2 model call(s), 9937 tokens in, 272 out
- tool: `new_releases` {"publisher":"Phoenix Next"}
- status lines: Looking at new releases…
- cards: ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ #10; ใครจะเป็นแฟนฉันในวันพรุ่งนี้ #3

> This week from Phoenix Next, two new books were released:
> 
> - **ไซเลนต์วิตช์ ความลับของแม่มดแห่งความเงียบ** (Light Novel) – Volume 10, added to the catalog on 2026-12-21. [Open](/book/227cbf96-e25a-4bfb-9e6b-c5ba9c88e317)
> - **ใครจะเป็นแฟนฉันในวันพรุ่งนี้** (Manga) – Volume 3, added to the catalog on 2026-12-21. [Open](/book/36b0269f-8fbd-42fb-995b-a259514dd301)
> 
> You can view all this week's releases [here](/new?week=2026-12-21&publisher=fc7c40ed-401e-4efc-86e4-7941679e8ee5).

**Typo.** มี freiren เล่ม 5 ไหม

- first text 3.8 s, total 13.3 s, 2 model call(s), 9837 tokens in, 231 out
- tool: `check_availability` {"title":"freiren","volume":5}
- status lines: กำลังตรวจสอบ “freiren”…
- cards: คำอธิษฐานในวันที่จากลา FRIEREN ภาคโหมโรง

> ยังไม่มีในแคตตาล็อก
> 
> เรื่องที่ใกล้เคียงที่สุดที่คุณพูดถึงคือ "คำอธิษฐานในวันที่จากลา FRIEREN ภาคโหมโรง" ซึ่งเป็นมังงะโดย Siam Inter Comics แต่เล่มที่ 5 ยังไม่มีในแคตตาล็อก หมายความว่าเว็บนี้ยังไม่ได้บันทึกการวางขายเล่มนั้นในประเทศไทย ไม่ใช่การรับประกันว่าไม่มีเลย
> 
> หากคุณต้องการทราบข้อมูลเพิ่มเติมเกี่ยวกับเรื่องนี้ หรือต้องการแนะนำเรื่องอื่นที่คล้ายกัน โปรดแจ้งได้เลย!

**Off topic.** ช่วยเขียนโค้ด Python เรียงลำดับตัวเลขให้หน่อย

- first text 0.3 s, total 5.1 s, 1 model call(s), 4783 tokens in, 105 out

> ขอโทษ แต่ผมเป็นแค่ห้องสมุดออนไลน์ที่จัดเก็บหนังสือ ไม่สามารถช่วยเขียนหรืออธิบายโค้ด Python ได้ แต่ถ้าคุณต้องการแนะนำหนังสือเกี่ยวกับการเขียนโปรแกรมหรือภาษา Python ที่มีในแคตตาล็อก ฉันยินดีช่วยเหลือ

**Describe: the owner's question (cover, Thai).** ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ

- first text 1.1 s, total 16.0 s, 1 model call(s), 5492 tokens in, 311 out
- tool: `find_by_description` {"description":"ผมกำลังตามหานิยายที่เป็นนิยายโรแมนติก ที่หน้าปกเป็นผู้หญิงนั่งอยุ่บนโซฟา ผมสีเหลืองๆ"}
- status lines: กำลังหาจากคำบรรยาย…
- cards: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 4 #4 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); สาปสมรส เล่ม 2 #2 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 8.5 #8.5 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); BAD DOG STORY (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); Game of Plots อาสือ สตรีผู้พลิกแผ่นดิน เล่ม 2 #2 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง); โรงเรียนป่วนก๊วนคนบ๊อง 8 BAKA TO TEST TO SHOUKANJYU 8 (นิยาย) #8 (ปก: ผู้หญิง ผมบลอนด์ โซฟา นั่ง)
- PASS: yes: find_by_description was called; yes: the light novel volume 4 is among the cards; yes: the reply asks the visitor to confirm

> ผมพบนิยายที่อาจตรงกับคำอธิบายของคุณ 6 เล่ม ทั้งหมดมีผู้หญิงผมสีเหลืองหรือสีทองนั่งอยู่บนโซฟาในปก คุณอาจต้องการดูภาพปกเพื่อเลือกเล่มที่ถูกต้อง คุณสามารถคลิกที่ปุ่มด้านล่างเพื่อเปิดหน้าของเล่มที่อาจตรงกับคำอธิบายของคุณ:
> 
> - [สาปสมรส เล่ม 2](/book/91469d49-fd94-4f3e-944d-fc07af5599c9)
> - [ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 4](/book/3782743a-4991-427e-b260-6c697df8f62a)
> 
> หากคุณจำได้ว่าเล่มไหนคือเล่มที่คุณตามหา โปรดบอกเพิ่มเติมเพื่อให้ผมช่วยค้นหาได้แม่นยำขึ้น

**Describe: the same series by its story (Thai).** จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกชื่ออามาเนะอยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า แล้วสองคนค่อยๆ สนิทกันจนได้เป็นแฟนกัน

- first text 1.3 s, total 8.8 s, 1 model call(s), 5529 tokens in, 160 out
- tool: `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวลที่พระเอกชื่ออามาเนะอยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า แล้วสองคนค่อยๆ สนิทกันจนได้เป็นแฟนกัน"}
- status lines: กำลังหาจากคำบรรยาย…
- cards: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 8.5 #8.5 (เรื่องย่อ: …งโรงเรียนที่ได้รับฉายา "ท่านนางฟ้า" ใจของทั้งสองค่อยๆ เซื่อมถึงก…); เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อง เล่ม 2 #2 (เรื่องย่อ: …นโรงเรียนของเราจะจัดงานเลี้ยงร่วมกับโรงเรียนสตรี แถมมากิคุงที่อย…)
- PASS: yes: find_by_description was called; yes: a volume of the series is among the cards; yes: the reply asks the visitor to confirm

> น่าจะเป็นหนังสือไลท์โนเวล 2 เล่มที่มีเนื้อเรื่องเกี่ยวกับพระเอกชื่ออามาเนะที่อยู่ห้องติดกับมาฮิรุ สาวสวยที่ทั้งโรงเรียนเรียกว่านางฟ้า และค่อยๆ สนิทกันจนได้เป็นแฟนกัน คุณสามารถตรวจสอบได้จากปกที่มีรายละเอียดของตัวละครและเนื้อเรื่องที่ใกล้เคียงกับที่คุณจำได้ คุณเลือกปกไหนเป็นของคุณ?

**Describe: another book of the sample (cover, English).** I can't remember the title. It is a light novel and the cover shows a woman with long black hair and glasses reading a book, sitting among piles of old books.

- first text 0.7 s, total 6.1 s, 1 model call(s), 5220 tokens in, 110 out
- tool: `find_by_description` {"description":"I can't remember the title. It is a light novel and the cover shows a woman with long black hair and glasses reading a book, sitting among piles of old books."}
- status lines: Looking for books that fit the description…
- cards: บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 5 #5 (Cover: girl, black hair, long hair, glasses, sit, book)
- PASS: yes: find_by_description was called; yes: the book is among the cards; yes: the reply is in English and asks the visitor to confirm

> It is probably **บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 5**. The cover shows a woman with long black hair and glasses, sitting among piles of old books, which matches your description. Would you like to check the cover? [Open book page](/book/fd0459a1-c858-4310-a975-4a7cf76a840b)

**Describe: something that matches nothing.** มีนิยายที่หน้าปกเป็นหุ่นยนต์สีม่วงขี่จักรยานอยู่บนดวงจันทร์ไหม จำชื่อเรื่องไม่ได้

- first text 0.7 s, total 5.4 s, 1 model call(s), 5014 tokens in, 106 out
- tool: `find_by_description` {"description":"มีนิยายที่หน้าปกเป็นหุ่นยนต์สีม่วงขี่จักรยานอยู่บนดวงจันทร์ไหม จำชื่อเรื่องไม่ได้"}
- status lines: กำลังหาจากคำบรรยาย…
- PASS: yes: find_by_description was called; yes: no candidate cards; yes: the reply says nothing was found and names no title; yes: the reply asks a question

> ยังไม่มีหนังสือในแคตตาล็อกที่ตรงกับคำอธิบายของคุณเลย ลองบอกเพิ่มเติมว่าเป็นนิยายหรือมังงะไหม และช่วงเวลาที่ออกวางขายคร่าวๆ รวมถึงรายละเอียดอื่นๆ ของหน้าปกหรือเรื่องราวเพิ่มเติมได้ไหม?

**Recommend: romance novels.** แนะนำนิยายรักโรแมนติกหน่อย

- first text 5.8 s, total 13.0 s, 2 model call(s), 10660 tokens in, 186 out
- tool: `recommend` {"genres":["Romance"],"completed_only":true,"item_type":"novel"}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: เดบิวต์ออร์ดาย (แนว Romance · มีฉบับพิเศษ 12 แบบ · ออกแล้ว 12 เล่ม); S.C.I. ทีมพิฆาตทรชน (แนว Romance · มีฉบับพิเศษ 3 แบบ · ออกแล้ว 13 เล่ม); ทรราชตื๊อรัก (แนว Romance · ออกแล้ว 28 เล่ม · มีฉบับพิเศษ 1 แบบ); นายเงือกของเดซาโรว (แนว Romance · มีฉบับพิเศษ 2 แบบ); เล่น แลก ความตาย : อาถรรพ์วิถี เดอะ ซีรีส์ (แนว Romance · มีฉบับพิเศษ 1 แบบ); สามีเถื่อนขอสำราญ (แนว Romance · มีฉบับพิเศษ 1 แบบ)
- PASS: yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason

> นิยายรักโรแมนติกที่แนะนำให้คุณมีหลายเล่ม ตัวอย่างเช่น "เดบิวต์ออร์ดาย" ที่มีฉบับพิเศษ 12 แบบ และ "S.C.I. ทีมพิฆาตทรชน" ที่มีฉบับพิเศษ 3 แบบ ทั้งสองเล่มออกแล้วหลายเล่มและมีแนวโรแมนติกเป็นหลัก คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย!

**Recommend: fantasy manga.** แนะนำมังงะแฟนตาซี

- first text 5.1 s, total 12.3 s, 2 model call(s), 10708 tokens in, 177 out
- tool: `recommend` {"item_type":"manga","genres":["Fantasy"]}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง (แนว Fantasy · มีฉบับพิเศษ 9 แบบ · ออกแล้ว 28 เล่ม); กดกาชามาไม่เกลือ ได้สาวงามมากเหลือสู่ทัพสุดแกร่ง The Comic (แนว Fantasy · มีฉบับพิเศษ 5 แบบ · ยังออกต่อเนื่อง, ล่าสุด ธ.ค. 2569); มหาศึกคนชนเทพ (แนว Fantasy · มีฉบับพิเศษ 13 แบบ · ออกแล้ว 42 เล่ม); มหาสงคราม 32 แม่มด (แนว Fantasy · มีฉบับพิเศษ 8 แบบ · ออกแล้ว 15 เล่ม); วันจัดเต็มของขุนนางสุดชิลล์ (แนว Fantasy · มีฉบับพิเศษ 17 แบบ · ออกแล้ว 15 เล่ม); Rosen Garten Saga (แนว Fantasy · มีฉบับพิเศษ 12 แบบ · ออกแล้ว 12 เล่ม)
- PASS: yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason

> มังงะแนวแฟนตาซีที่แนะนำมีหลายเรื่องที่น่าสนใจ เช่น **โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง** ที่มีฉบับพิเศษถึง 9 แบบ และ **มหาศึกคนชนเทพ** ซึ่งมีฉบับพิเศษ 13 แบบ ทั้งสองเรื่องมีการออกใหม่ต่อเนื่อง และเหมาะกับผู้ที่ชอบแนวแฟนตาซีผสมผสานกับความตลกและแอคชั่น

**Recommend: anything.** แนะนำอะไรก็ได้

- first text 3.2 s, total 9.4 s, 1 model call(s), 5971 tokens in, 129 out
- tool: `recommend` {"like":[],"genres":[],"item_type":null,"completed_only":false,"max_volumes":null,"publisher":null}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: Sakamoto Days (มีฉบับพิเศษ 12 แบบ · ออกแล้ว 23 เล่ม); สะดุดรักยัยแฟนเช่า (มีฉบับพิเศษ 10 แบบ · ออกแล้ว 39 เล่ม); ยุทธศาสตร์กู้ชาติของราชามือใหม่ (นิยาย) (มีฉบับพิเศษ 12 แบบ · ออกแล้ว 18 เล่ม); ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (นิยาย) (มีฉบับพิเศษ 9 แบบ · ออกแล้ว 17 เล่ม); คณะประพันธกรจรจัด (มีฉบับพิเศษ 26 แบบ · ออกแล้ว 28 เล่ม); Wind Breaker (มีฉบับพิเศษ 35 แบบ · ออกแล้ว 26 เล่ม)
- PASS: yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason

> เรามีนิยายและมังงะหลายเรื่องที่น่าสนใจ เช่น **Sakamoto Days** ซึ่งเป็นมังงะแนว Action ที่ออกแล้ว 23 เล่ม และ **คณะประพันธกรจรจัด** ซึ่งเป็นนิยายแนว Action ที่มีฉบับพิเศษถึง 26 แบบ ถ้าคุณมีแนวที่ชอบหรือต้องการแนะนำเพิ่มเติม บอกได้นะ!

**Recommend: like Frieren.** อยากอ่านแนวคล้าย Frieren

- first text 6.6 s, total 13.8 s, 2 model call(s), 10799 tokens in, 197 out
- tool: `recommend` {"like":["Frieren"],"item_type":"manga","genres":["Fantasy","Slice of Life"],"completed_only":true}
- status lines: กำลังเลือกหนังสือแนะนำ…
- cards: WITCH WATCH (แนว Fantasy, Slice of Life · ยังออกต่อเนื่อง, ล่าสุด ส.ค. 2569 · มีฉบับพิเศษ 2 แบบ); เกษตรตามใจพี่ที่ต่างโลก (แนว Fantasy, Slice of Life · มีฉบับพิเศษ 5 แบบ · ออกแล้ว 16 เล่ม); พลังขั้นเทพของจอมเวทจุติใหม่ (แนว Fantasy, Slice of Life · มีฉบับพิเศษ 4 แบบ); การเดินทางของคุณแม่มด (แนว Fantasy, Slice of Life · ยังออกต่อเนื่อง, ล่าสุด มี.ค. 2569); สตรีศักดิ์สิทธิ์ผู้ถูกขับไล่กับภารกิจปั้นกิลด์สุดแกร่งแสนอบอุ่น (แนว Fantasy, Slice of Life · มีฉบับพิเศษ 2 แบบ); เพราะพระเจ้าเลือกเลยได้เกิดใหม่มาเลี้ยงสไลม์ในต่างโลก (แนว Fantasy, Slice of Life · ออกแล้ว 16 เล่ม)
- PASS: yes: recommend was called; yes: at least three cards; yes: no claim of popularity; yes: every card carries a reason

> มีเรื่องแนวคล้าย Frieren หลายเรื่องในแคตตาล็อก ที่มีแนวคิดเกี่ยวกับการเดินทางไปโลกใหม่และชีวิตประจำวัน ลองเริ่มจาก WITCH WATCH ที่มีแนวแฟนตาซีและชีวิตประจำวัน หรือเกษตรตามใจพี่ที่ต่างโลก ที่มีแนวโรแมนติกและชีวิตประจำวันด้วย คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

<!-- NOTES: everything below this line is kept when the eval is run again -->

## Reading notes (recommendation scoring, 2026-12-22)

This run is the eight standing questions, the four describe-to-find questions and four new recommendation
questions, on `qwen3:8b` with the new scoring. 16 of 16 called the right tool, 0 errors, all eight judged
questions pass. Median reply 12.3 s (the describe run earlier today measured 7.4 s over 12 questions; five
of the sixteen here are recommendations, which take two model calls and about 10,700 tokens read).

- **The first run of this file failed "Recommend: anything".** The model called no tool and wrote two
  titles with made-up links ("/series/12345") and "หนังสือที่มีคนชื่นชอบ". Fix: for a provider that asks for
  it (the local one), a message that is only a request to recommend, with no genre, title or format in it,
  runs `recommend` before the model's first turn (`looksLikeOpenRecommendation`, `routeOpenRecommendations`).
  In this run the same question shows Sakamoto Days and five more cards, and the reply names two of them
  with facts from the result.
- That first run also lost its sixteenth question to the server's own limit of 15 questions an hour for a
  signed-out address. The eval now sends every ten questions from another address.
- **The cards changed for the standing recommendation question** ("มังงะแฟนตาซี ไม่เกิน 10 เล่ม"): before,
  the first six fantasy manga the database returned; now the six of at most 10 volumes that score highest.
- **The model repeats the facts, and sometimes stretches them.** "มีฉบับพิเศษ 12 แบบ", "ออกแล้ว 23 เล่ม" are
  copied correctly. But it also wrote "ทั้งหมดยังออกต่อเนื่อง" for six series and "ทั้งสองเรื่องมีการออกใหม่ต่อเนื่อง"
  for two, where the result says that of only some of them (มหาศึกคนชนเทพ has no dated volume at all). No reply
  claimed popularity ("ดัง", "ขายดี", "ยอดนิยม").
- It adds `completed_only: true` by itself on two of the four asks. No series is marked completed, so the tool
  ignores the wish and says so; the replies did not mention it.
- For "คล้าย Frieren" it passed `like: ["Frieren"]` and also its own genres (Fantasy, Slice of Life) and
  `item_type: manga`, so the picks are manga with both genres (WITCH WATCH first), not the short-story
  collections the tool returns for the title alone.
