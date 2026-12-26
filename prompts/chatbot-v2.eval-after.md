# Librarian v2 eval

Run on 2026-12-26 10:16 UTC by `supabase/tests/chat-v2-eval.mjs` (parts: both). Hosted catalog, signed out, reads only. Today is 2026-12-26; "the last 12 months" starts 2025-12-26.

## (a) Tool level: `recommend`, no model

40 asks, each sent three times: plain, with the first cards passed as `shown`, and with them passed as `shown` and `rejected`. Shares count the cards of the plain call. "Free" asks name no publisher (36); the other 4 do, so their publisher is given.

| Measure | Free asks | All asks | Asks naming a publisher |
|---|---|---|---|
| Cards shown | 216 | 240 | 24 |
| Asks answered with no card / with an error | 0 / 0 | 0 / 0 | 0 / 0 |
| **Phoenix Next + Luckpim share of cards** | 18.1% (39/216) | 18.8% (45/240) | 25.0% (6/24) |
| **Distinct publishers overall** | 27 | 27 | 4 |
| Publishers per answer, median (lowest to highest) | 6 (2 to 6) | 6 (1 to 6) | 1 (1 to 1) |
| **No dated book in the last 12 months, or no date** | 84.3% (182/216) | 83.8% (201/240) | 79.2% (19/24) |
| of which undated (says nothing about age: all of Phoenix Next is undated) | 66.7% (144/216) | 67.5% (162/240) | 75.0% (18/24) |
| of which dated, more than 12 months ago | 17.6% (38/216) | 16.3% (39/240) | 4.2% (1/24) |
| Answers with at least one such series | 100.0% (36/36) | 100.0% (40/40) | 100.0% (4/4) |
| Distinct series among the cards | 84.7% (183/216) | 82.5% (198/240) | 100.0% (24/24) |
| **Repeats when sent again as `shown`** (cards that come back) | 8.8% (19/216) | 7.9% (19/240) | 0.0% (0/24) |
| **Repeats when sent again as `rejected`** (cards that come back) | 0.0% (0/212) | 0.0% (0/236) | 0.0% (0/24) |
| Asks whose list is identical: after shown / after rejected | 1 / 0 | 1 / 0 | 0 / 0 |
| Asks left with no card: after shown / after rejected | 0 / 0 | 0 / 0 | 0 / 0 |

- Match score on cards of asks with a condition (all three calls): present on 100.0% (698/698), sound (parts add up to the score, their max to 100) on 100.0% (698/698). On "recommend anything", where none is expected: 0 of 6 cards carry one.
- Cards that carry what was asked (every genre, the type, the publisher): 100.0% (186/186) over the 31 asks with such a condition ("like X" asks are not in this number).
- Answers of six or more cards with fewer than 3 publishers, free asks: 1 (school/novel).
- Time per call: median 0.9 s, slowest 8.3 s; 0 of 120 calls needed the second try, 0 failed twice.
- For scale: the two publishers hold 12.7% (1193/9360) of the series in the catalog; in an even sample of 450 series 93.3% (420/450) have no dated book in the last 12 months or no date (228 undated, 192 dated earlier).

Publishers on the cards of the free asks: Bongkoch 27, Phoenix Next 24, Siam Inter Comics 23, Animag 20, Luckpim 15, Zenshu 12, Jamsai 10, Punica 10, Amarin 9, DEX 9, Gift Book 8, First Page Pro 7, SE-ED 7, Vibulkij 7, Palo Publishing 6, Talent1 4, 13357 Publishing 3, Lily House 3, Satapornbooks 2, Tomorrow Comix 2, TAMA STUDIO 2, Levon Publishing 1, Beyond Manga 1, JBOOK 1, NED Comics 1, animate JMA 1, SALMON BOOKS 1.

### Per ask

| Ask | Input | Cards | Phoenix Next + Luckpim | Publishers | Old or undated | Back after shown | Back after rejected | Score | Seconds |
|---|---|---|---|---|---|---|---|---|---|
| fantasy/manga | genres: Fantasy, item_type: manga | 6 | 2 | 6 | 5 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.5 |
| fantasy/light_novel | genres: Fantasy, item_type: light_novel | 6 | 2 | 6 | 4 | 0/6 | 0/6 | 100 100 100 100 100 100 | 0.9 |
| fantasy/novel | genres: Fantasy, item_type: novel | 6 | 0 | 6 | 6 | 0/6 | 0/6 | 100 100 100 99 99 99 | 0.7 |
| romance/manga | genres: Romance, item_type: manga | 6 | 2 | 6 | 5 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.4 |
| romance/light_novel | genres: Romance, item_type: light_novel | 6 | 2 | 6 | 4 | 0/6 | 0/6 | 100 100 100 100 99 99 | 1.0 |
| romance/novel | genres: Romance, item_type: novel | 6 | 0 | 6 | 6 | 0/6 | 0/6 | 100 100 100 99 97 97 | 0.8 |
| mystery/manga | genres: Mystery, item_type: manga | 6 | 1 | 6 | 6 | 0/6 | 0/6 | 100 100 100 100 99 99 | 1.0 |
| mystery/light_novel | genres: Mystery, item_type: light_novel | 6 | 1 | 6 | 6 | 0/6 | 0/6 | 100 99 99 99 98 98 | 0.5 |
| mystery/novel | genres: Mystery, item_type: novel | 6 | 0 | 6 | 5 | 0/6 | 0/6 | 100 100 100 99 99 99 | 0.7 |
| comedy/manga | genres: Comedy, item_type: manga | 6 | 1 | 6 | 4 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.1 |
| comedy/light_novel | genres: Comedy, item_type: light_novel | 6 | 2 | 6 | 4 | 0/6 | 0/6 | 100 100 100 100 99 99 | 0.7 |
| comedy/novel | genres: Comedy, item_type: novel | 6 | 0 | 5 | 6 | 3/6 | 0/3 | 98 94 94 94 94 94 | 0.4 |
| drama/manga | genres: Drama, item_type: manga | 6 | 2 | 6 | 4 | 0/6 | 0/6 | 100 100 100 100 100 96 | 1.1 |
| drama/light_novel | genres: Drama, item_type: light_novel | 6 | 2 | 6 | 5 | 0/6 | 0/6 | 100 100 99 99 98 98 | 0.5 |
| drama/novel | genres: Drama, item_type: novel | 6 | 0 | 5 | 5 | 0/6 | 0/6 | 100 100 100 99 97 96 | 0.5 |
| horror/manga | genres: Horror, item_type: manga | 6 | 1 | 6 | 5 | 0/6 | 0/6 | 100 100 100 99 99 98 | 0.9 |
| horror/light_novel | genres: Horror, item_type: light_novel | 6 | 0 | 6 | 5 | 0/6 | 0/6 | 99 98 94 94 94 94 | 0.5 |
| horror/novel | genres: Horror, item_type: novel | 6 | 0 | 6 | 6 | 0/6 | 0/6 | 100 99 98 97 94 94 | 0.5 |
| action/manga | genres: Action, item_type: manga | 6 | 1 | 6 | 5 | 0/6 | 0/6 | 100 100 100 100 100 98 | 1.4 |
| action/light_novel | genres: Action, item_type: light_novel | 6 | 2 | 6 | 4 | 0/6 | 0/6 | 100 100 99 99 99 99 | 0.9 |
| action/novel | genres: Action, item_type: novel | 6 | 1 | 5 | 6 | 0/6 | 0/6 | 99 98 96 94 94 90 | 0.5 |
| school/manga | genres: School, item_type: manga | 6 | 2 | 6 | 6 | 0/6 | 0/6 | 100 100 100 100 100 99 | 1.1 |
| school/light_novel | genres: School, item_type: light_novel | 6 | 1 | 6 | 5 | 0/6 | 0/6 | 100 100 100 100 98 98 | 0.9 |
| school/novel | genres: School, item_type: novel | 6 | 0 | 2 | 6 | 1/6 | 0/5 | 99 99 98 96 94 92 | 0.4 |
| like/1 | like: Frieren | 6 | 1 | 5 | 4 | 1/6 | 0/6 | 91 75 75 75 75 74 | 3.9 |
| like/2 | like: Witch Watch | 6 | 3 | 4 | 5 | 6/6 | 0/6 | 72 66 60 60 59 59 | 2.4 |
| like/3 | like: One Piece | 6 | 2 | 5 | 6 | 3/6 | 0/6 | 74 72 66 56 54 54 | 2.7 |
| like/4 | like: โทระโดระ | 6 | 0 | 5 | 5 | 0/6 | 0/6 | 77 76 75 74 74 70 | 2.3 |
| like/5 | like: การเดินทางของคิโนะ | 6 | 2 | 4 | 5 | 2/6 | 0/6 | 75 74 73 69 67 65 | 2.4 |
| like/6 | like: คินดะอิจิ | 6 | 0 | 5 | 5 | 2/6 | 0/6 | 99 88 75 75 74 74 | 2.7 |
| like/7 | like: Jujutsu Kaisen | 6 | 1 | 6 | 5 | 0/6 | 0/6 | 77 77 76 76 75 75 | 8.3 |
| like/8 | like: ขาดคุณนางฟ้าข้างห้องไป | 6 | 2 | 4 | 5 | 1/6 | 0/6 | 100 75 74 68 65 65 | 3.2 |
| open/any | (nothing) | 6 | 2 | 6 | 4 | 0/6 | 0/6 | absent | 1.1 |
| open/manga | item_type: manga | 6 | 0 | 6 | 6 | 0/6 | 0/6 | 100 100 100 100 100 99 | 1.2 |
| open/novel | item_type: novel | 6 | 0 | 6 | 5 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.1 |
| short/fantasy | genres: Fantasy, item_type: manga, max_volumes: 5 | 6 | 1 | 6 | 4 | 0/6 | 0/6 | 100 99 99 99 99 99 | 1.4 |
| publisher/bongkoch | genres: Romance, publisher: Bongkoch | 6 | 0 | 1 | 1 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.4 |
| publisher/siam | genres: Action, publisher: Siam Inter Comics | 6 | 0 | 1 | 6 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.0 |
| publisher/zenshu | publisher: Zenshu | 6 | 0 | 1 | 6 | 0/6 | 0/6 | 100 100 100 100 100 100 | 0.9 |
| publisher/phoenix | genres: Fantasy, publisher: Phoenix Next | 6 | 6 | 1 | 6 | 0/6 | 0/6 | 100 100 100 100 100 100 | 1.0 |

<details><summary>Cards of the plain call</summary>

- **fantasy/manga**: มหาสงคราม 32 แม่มด (Phoenix Next, undated); โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง (Luckpim, 2026-12); อิรุมะคุง ผจญในแดนปิศาจ (Gift Book, undated); เกิดใหม่เป็นท่านลอร์ดมาบุกเบิกดินแดนอย่างเลิศล้ำฯ (Siam Inter Comics, undated); พาราเรล พาราไดส์ (First Page Pro, undated); คุณหนูสุดแก่น หนุ่มรับใช้สุดเซี้ยว (Bongkoch, 2015-11)
- **fantasy/light_novel**: บันทึกเรื่องราวจักรวรรดิเทียร์มูน (นิยาย) (Gift Book, undated); ขอให้รักเรานี้ได้มีความสุข (Phoenix Next, undated); ขี้เถ้าในกริมการ์แดนมายา (Animag, 2026-10); มันผิดรึไงถ้าใจอยากจะพบรักในดันเจี้ยน (Zenshu, undated); สกิลสุดพิสดารกับมื้ออาหารในต่างโลก (นิยาย) (Luckpim, 2026-11); ลำนำรักราชาปีศาจ (Bongkoch, 2021-07)
- **fantasy/novel**: Thriller Trainee เด็กฝึกระทึกขวัญ (Jamsai, 2025-03); ทรราชตื๊อรัก (Satapornbooks, undated); เดบิวต์ออร์ดาย (Amarin, undated); อันธพาลแห่งตระกูลเคานต์ (Levon Publishing, undated); อริสเทีย จักรพรรดินีผู้ถูกลืม (SE-ED, undated); ผู้พิทักษ์หนูน้อยหมวกแดง (Punica, undated)
- **romance/manga**: สำนักงานปราบผีสุดป่วน (Bongkoch, 2020-10); โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง (Luckpim, 2026-12); รักอันตรายของเจ้าสาวยากูซ่า (Zenshu, undated); ตะวันรักที่ปลายฟ้า (Siam Inter Comics, undated); ทำไงดีเกมนี้นางร้ายน่ารัก (Phoenix Next, undated); แปลใจในฝ่ามือ (DEX, undated)
- **romance/light_novel**: นี่ เรามาคบกันมั้ย? เมื่อเพื่อนสมัยเด็กคนสวยขอมา ชีวิตแฟนกำม (Luckpim, 2026-09); ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (นิยาย) (Animag, 2026-10); ขอให้รักเรานี้ได้มีความสุข (Phoenix Next, undated); ลำนำรักราชาปีศาจ (Bongkoch, 2021-07); มันผิดรึไงถ้าใจอยากจะพบรักในดันเจี้ยน (Zenshu, undated); Project Mine Idol ปฏิบัติการไอดอลสาวจำเป็น (Palo Publishing, undated)
- **romance/novel**: สามีเถื่อนขอสำราญ (Bongkoch, 2025-08); ทรราชตื๊อรัก (Satapornbooks, undated); S.C.I. ทีมพิฆาตทรชน (Amarin, undated); Status คำเรียกหา สถานะของเรา (Jamsai, 2019-03); เพ็ญนทีธาร : Moon River (SE-ED, undated); รักนี้ไม่ถั่วฝักยาว (13357 Publishing, undated)
- **mystery/manga**: ยอดนักสืบจิ๋วโคนัน (Vibulkij, undated); HOMUNCULUS (Siam Inter Comics, undated); GACHIAKUTA (Phoenix Next, undated); มนตราช็อกโกแลต The magic of chocolate (Bongkoch, 2025-02); ยอดนักสืบแห่งฟูโตะ Next Stage of Masked Rider W (DEX, undated); 1880 วัตสัน & โฮล์ม ตุ๊กตากลคู่คนอัจฉริยะ (Punica, undated)
- **mystery/light_novel**: หน้าร้อนที่ฮิคารุจากไป (Phoenix Next, undated); นักสืบแห่งชมรมวรรณกรรมคลาสสิก (Jamsai, undated); โชเน็น อนเมียวจิ (Animag, 2019-10); Aesthetica สาวใช้กับปริศนาคดีศิลป์ (Palo Publishing, undated); โกคุมอน นาเดชิโกะ อสูรกินอสูร (Zenshu, undated); Vampire Knight (นิยาย) (Bongkoch, 2022-09)
- **mystery/novel**: 7 วันจองเวร (Amarin, undated); เลมอน (SE-ED, 2025-07); The Invisible Life of Addie LaRue ชีวิตล่องหนของแอ็ดดี้ ลารู (Jamsai, 2026-10); คินดะอิจิยอดนักสืบ (Talent1, undated); กาสักอังก์ฆาต (นิยาย) (13357 Publishing, undated); วัตสัน & โฮล์ม ถอดรหัสยีนส์ฆาตกรรม (นิยาย) (Punica, undated)
- **comedy/manga**: โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง (Luckpim, 2026-12); สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ (Animag, 2026-10); ฮายาเตะ พ่อบ้านประจัญบาน (Vibulkij, undated); โรงเรียนคุกนรก (First Page Pro, undated); RINNE รินเนะ (Siam Inter Comics, undated); ผมน่ะหรือ คือ ราชาปีศาจ! (Bongkoch, 2020-02)
- **comedy/light_novel**: SUZUMIYA HARUHI (Bongkoch, 2024-12); นี่ เรามาคบกันมั้ย? เมื่อเพื่อนสมัยเด็กคนสวยขอมา ชีวิตแฟนกำม (Luckpim, 2026-09); คุณอาเรียโต๊ะข้างๆพูดรัสเซียหวานใส่ซะหัวใจจะวาย (Phoenix Next, undated); No Game No Life (โนเกม โนไลฟ์) (นิยาย) (Animag, 2026-10); บันทึกเรื่องราวจักรวรรดิเทียร์มูน (นิยาย) (Gift Book, undated); คุณซาซามิ ไม่พยายามหน่อยเหรอ (Zenshu, undated)
- **comedy/novel**: กินทามะ ปี 3 ห้อง Z ครูซ่ากินปาจิ (Siam Inter Comics, undated); 1/2 Prince 6 ตอน ความพัวพันของสองโลก (Jamsai, 2015-11); เจ้าตัวเล็ก (SE-ED, 2019-01); ฝันร้ายในลิฟต์ (Talent1, undated); ตัวตลกแล้วไงรู้มั้ยว่าข้าไรเทียมทาน? (นิยาย) (Siam Inter Comics, undated); ทะลุมิติไปแต่งงานกับตัวร้ายขาพิการในนิยาย (Amarin, undated)
- **drama/manga**: ห้วงเหวลึกของเด็กหนุ่ม (Luckpim, 2026-11); เกมรักบัลลังก์เลือด (Bongkoch, 2026-05); แผนสมรสไม่สมเลิฟ (Phoenix Next, undated); อาคาเนะ พลิกตำนานวงการราคุโกะ (Siam Inter Comics, undated); แปลใจในฝ่ามือ (DEX, undated); Re:ZERO รีเซทชีวิต ฝ่าวิกฤตต่างโลก บทที่ 1 (Animag, 2016-10)
- **drama/light_novel**: โกนหนวดไปทำงานแล้วกลับบ้านมาพบเธอ (Phoenix Next, undated); Re:ZERO รีเซทชีวิต ฝ่าวิกฤตต่างโลก (Animag, 2026-10); เมื่อความรัก.. มาทักทาย (นิยาย) (Bongkoch, 2020-05); ยิ่งกว่ารักแต่ไม่ใช่แฟน (Zenshu, undated); 【เกิดใหม่เป็นลูกโอชิ】-SPICA THE FIRST STAR (Luckpim, 2024-06); ด้วยความเคารพต่อกฎบัตรของสหประชาชาติถึงตัวละครในนิยายลามกของ (Palo Publishing, undated)
- **drama/novel**: Star Scope เขตเคียงดาว (Jamsai, 2026-11); หลางตี๋ หมาป่าเหนือราชัน (Jamsai, 2023-06); Do you ship? ใครชิปกันคู่นั้นเขาแต่งกันแล้ว (Lily House, undated); เพย์แบค (PAYBACK) (Amarin, undated); เล่น แลก ความตาย : อาถรรพ์วิถี เดอะ ซีรีส์ (Punica, undated); ดรุณี (SE-ED, undated)
- **horror/manga**: HOMUNCULUS (Siam Inter Comics, undated); คลาสเรียนหวีดผวา (Bongkoch, 2021-03); รักอลวนคนสลับบ้าน (Luckpim, 2026-12); วงกต เรื่องเฮี้ยนหลังห้อง (Punica, undated); เกาะกระหายเลือด 48 วันโลกวิกฤติ (Vibulkij, undated); ZOM 100 ซอม 100 (Zenshu, undated)
- **horror/light_novel**: ตำนานเมือง คำสาปมรณะ (Palo Publishing, undated); เรื่องสั้นในซีรีส์ ‘สถานที่สยองขวัญ’ : 6 กฎสยอง ทะเลต้องสาป (Animag, 2026-10); Another 2001 (DEX, undated); SUGAR DARK เด็กสาวและความมืดที่ถูกกลบฝัง (นิยาย) (Bongkoch, 2020-05); กระจอกอย่างแกยังไงก็แพ้จอมมาร (Lily House, undated); ที่คั่นหนังสือแห่งจุดจบ (Jamsai, undated)
- **horror/novel**: ผ้าคลุมหน้าวิปลาสกับเรื่องประหลาดอื่นๆ (Amarin, undated); Tiger Heart (English Version) (Lily House, undated); การิน ปริศนาคดีอาถรรพ์ ภาค สลักบิดเบือนกรรม (Punica, undated); GOTH (DEX, undated); นิทานมืด (Talent1, undated); เก้าอี้มนุษย์ (SE-ED, 2025-07)
- **action/manga**: STREET FIGHTER III NEW GENERATION (Bongkoch, undated); ไยบะ (Vibulkij, undated); Wind Breaker (Phoenix Next, undated); Goblin Slayer! (Animag, 2026-12); มหาเวทย์ผนึกมาร (Siam Inter Comics, undated); Amon (Tomorrow Comix, 2009-12)
- **action/light_novel**: สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ (นิยาย) (Animag, 2026-03); ชีวิตไม่ต้องเด่น ขอแค่เป็นเทพในเงา (Phoenix Next, undated); FULL METAL PANIC! ANOTHER (นิยาย) (Bongkoch, 2018-10); อาชีพกระจอกแล้วทำไม ยังไงข้าก็เทพ! (นิยาย) (First Page Pro, undated); SHANGRI-LA FRONTIER EXPANSION PASS (นิยาย) (Luckpim, 2026-07); ตำนานวิญญาณแฟนซี (Gift Book, undated)
- **action/novel**: เทวทูตแห่งโลกมืด Seraph of the end (Siam Inter Comics, undated); ภาม คนรับจ้างตาย ภาคผู้แสวงกรรม (Punica, undated); the BOOKS of MAGIC Bindings ผจญภัยแดนต้องสาป (Bongkoch, undated); NieR : Automata ฉบับย่อ (Beyond Manga, undated); Solo Leveling (Phoenix Next, undated); the BOOKS of MAGIC Lost Places ตะลุยแดนเทพนิยาย (Bongkoch, 2006-12)
- **school/manga**: ปกรณัมของเหล่าภูต (DEX, undated); โรงเรียนดาบพิฆาตอสูร! (Siam Inter Comics, undated); โรงเรียนคุกนรก (First Page Pro, undated); แผนสมรสไม่สมเลิฟ (Phoenix Next, undated); Dragon jam (Zenshu, undated); องค์ชาย α ผู้ร่วงหล่น (Luckpim, 2024-12)
- **school/light_novel**: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (นิยาย) (Animag, 2026-10); คุณอาเรียโต๊ะข้างๆพูดรัสเซียหวานใส่ซะหัวใจจะวาย (Phoenix Next, undated); Vampire Knight (นิยาย) (Bongkoch, 2022-09); ไลท์โนเวลจ้ะ (Zenshu, undated); ตัว (ไม่) ประกอบของคุณชิโมสึกิ (First Page Pro, undated); เด็กหนุ่มจอมเพ้อฝัน ผู้ตื่นมามองความเป็นจริง (Gift Book, undated)
- **school/novel**: ชีวิตสุดฮอตของนักเรียนมัธยมปลายผู้เขียนนิยายออนไลน์สุดฮิต ฯ (Siam Inter Comics, undated); เทวทูตแห่งโลกมืด Seraph of the end (Siam Inter Comics, undated); หมาป่าอยู่กันเป็นคู่ (Amarin, undated); กินทามะ ปี 3 ห้อง Z ครูซ่ากินปาจิ (Siam Inter Comics, undated); รักลวงป่วนใจ ตอนความลับฉบับลุ้น (Siam Inter Comics, undated); เสียงกระซิบสีแดงฉาน (Amarin, undated)
- **like/1**: ปลายอุโมงค์แห่งคำบอกลาในหน้าร้อน ULTRAMARINE (Siam Inter Comics, undated); โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง (Luckpim, 2026-12); อิรุมะคุง ผจญในแดนปิศาจ (Gift Book, undated); พาราเรล พาราไดส์ (First Page Pro, undated); กู้บัลลังก์มังกรแดง (Bongkoch, 2026-05); รักสองอาณาจักรที่ปลายฝน (Bongkoch, 2024-04)
- **like/2**: พลังขั้นเทพของจอมเวทจุติใหม่ (Phoenix Next, undated); สตรีศักดิ์สิทธิ์ที่ถูกทอดทิ้ง ขอสิงอยู่กินในสวนสาธารณะ (Animag, 2026-03); มีเพื่อนทั้งทีดันเป็นน้อนมังกรร้ายที่ถูกผนึกมา 3000 ปีซะงั้น (TAMA STUDIO, undated); เกิดใหม่อีกทีก็มีบุตรีขุนนางมาติดผมแจ (Phoenix Next, undated); ลูกสาวผมเป็นจอมมารน้อย (Siam Inter Comics, undated); ติดร่างแหมาต่างโลกกับผู้กล้า ชีวิตก็หรรษาดีนะ (Phoenix Next, undated)
- **like/3**: GACHIAKUTA (Phoenix Next, undated); ตำนาน 108 วีรบุรุษ (Bongkoch, 2008-03); 86 -เอทตี้ซิกซ์- (Phoenix Next, undated); BLACK CLOVER (Siam Inter Comics, undated); โอเวอร์ลอร์ด (DEX, undated); PATH A WAY (Palo Publishing, undated)
- **like/4**: ให้เป็นแฟนได้ไง ไม่เอาไม่ไหวหรอก! (※หรือว่าจะไหวนะ!?) (Animag, 2026-10); ลามู ทรามวัยจากต่างดาว (Siam Inter Comics, undated); กะแล้วชีวิตรักวัยรุ่นของผมฯ (Zenshu, undated); เด็กหนุ่มจอมเพ้อฝัน ผู้ตื่นมามองความเป็นจริง (Gift Book, undated); แฟนผมเป็นคุณครู (First Page Pro, undated); LIFEALIVE! (ไลฟ์ อไลฟ์!) (Animag, 2021-09)
- **like/5**: การเดินทางของคุณแม่มด (Animag, 2026-03); การเดินทางของคุณแม่มด (นิยาย) (Animag, 2025-03); พลังขั้นเทพของจอมเวทจุติใหม่ (Phoenix Next, undated); สตรีศักดิ์สิทธิ์ผู้ถูกขับไล่กับภารกิจปั้นกิลด์สุดแกร่งแสนอบอ (TAMA STUDIO, undated); ลูกสาวจากบ้านไปหลายปี กลับมาอีกทีเป็นนักผจญภัยแรงค์ S ไปเสีย (Siam Inter Comics, undated); ชายแดนแสนสบายของจอมเวทสายผลิต (Phoenix Next, undated)
- **like/6**: โรงเรียนนักสืบ Q (Vibulkij, undated); โรงเรียนนักสืบ Q ภาคพรีเมี่ยม (Vibulkij, undated); HOMUNCULUS (Siam Inter Comics, undated); มนตราช็อกโกแลต The magic of chocolate (Bongkoch, 2025-02); Karneval ล่าทรชน (Zenshu, undated); ตำรับปริศนา หมอยาแห่งวังหลัง (Animag, 2026-10)
- **like/7**: Kingdom (Siam Inter Comics, undated); HEY! RIKI ริคิ (Bongkoch, 2022-10); สึกุโมโมะ ภูตสาวแสบดุ (Zenshu, undated); คณะประพันธกรจรจัด (Luckpim, 2026-06); โอเวอร์ลอร์ด (DEX, undated); ข้าชื่อโคทาโร่ (Vibulkij, undated)
- **like/8**: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (Animag, 2026-10); เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อง (Phoenix Next, undated); สัมพันธ์ลับสัปดาห์ละครั้ง (Phoenix Next, undated); Skip and Loafer จังหวะวัยรุ่นว้าวุ่นหัวใจ (DEX, undated); ขอตรวจได้ไหม ต้นฉบับจากใจเธอ (Animag, 2019-10); อยู่กับเธอแล้วสบายใจ (Palo Publishing, undated)
- **open/any**: คณะประพันธกรจรจัด (Phoenix Next, undated); อริสเทีย จักรพรรดินีผู้ถูกลืม (SE-ED, undated); Sakamoto Days (Luckpim, 2026-11); ชานะ นักรบเนตรอัคคี (JBOOK, undated); How to... เดตออนไลน์ยังไงให้พัง (Jamsai, 2022-10); เธอคือติ่งพิเศษของหัวใจ! YOU ARE SPECiAL! (Bongkoch, 2026-03)
- **open/manga**: อยากจะสวยเราช่วยได้ (Bongkoch, undated); สงครามเลือดอสูร (NED Comics, undated); ซาโซริกับโอโตเมะ (animate JMA, undated); วงกต เรื่องเฮี้ยนหลังห้อง (Punica, undated); JUICE (SALMON BOOKS, undated); Amon (Tomorrow Comix, 2009-12)
- **open/novel**: คินดะอิจิยอดนักสืบ (Talent1, undated); กาสักอังก์ฆาต (นิยาย) (13357 Publishing, undated); ฆาตกรจอมเลียนแบบ (Amarin, undated); เดือนเกี้ยวเดือน (Jamsai, 2026-10); ภาม คนรับจ้างตาย (Punica, undated); OFF AIR (Bongkoch, 2025-05)
- **short/fantasy**: คุณหนูสุดแก่น หนุ่มรับใช้สุดเซี้ยว (Bongkoch, 2015-11); อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia (Gift Book, undated); สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ (Animag, 2026-10); น่ารักเกินทน เจ้าหญิงพิษของผมกับชีวิตหลังแต่งงาน (Siam Inter Comics, undated); โบสถ์นี้ขอสามฮา (Punica, undated); ห้องเรียนเวทมนตร์กับคุณแมวดำ (Luckpim, 2026-12)
- **publisher/bongkoch**: รักวุ่นวายนายยากูซ่า (Bongkoch, 2026-02); สำนักงานปราบผีสุดป่วน (Bongkoch, 2020-10); อยากให้เธอมีรอยยิ้มสดใสในทุ่งหิมะนี้ (Bongkoch, 2026-10); เกมรักบัลลังก์เลือด (Bongkoch, 2026-05); 99% ซักคิวบัสจัง (Bongkoch, 2026-08); พรหมลิขิตพานพบรัก (Bongkoch, 2026-07)
- **publisher/siam**: My Hero Academia (Siam Inter Comics, undated); Kingdom (Siam Inter Comics, undated); TOUGH ภาคทายาทมังกร (Siam Inter Comics, undated); BERSERK (Siam Inter Comics, undated); มหาเวทย์ผนึกมาร (Siam Inter Comics, undated); BLACK CLOVER (Siam Inter Comics, undated)
- **publisher/zenshu**: โปจิ น้องหมาฮายกครัว (Zenshu, undated); Citrus+ (Zenshu, undated); ตื๊อรักให้อยู่หมัด อีกนิด! (Zenshu, undated); รักอันตรายของเจ้าสาวยากูซ่า (Zenshu, undated); อย่าวางใจให้ผมเป็นนักสืบ (Zenshu, undated); คำขอวันละข้อจากสาวน้อยเดียวดาย (Zenshu, undated)
- **publisher/phoenix**: ขอให้รักเรานี้ได้มีความสุข (Phoenix Next, undated); ชีวิตไม่ต้องเด่น ขอแค่เป็นเทพในเงา (Phoenix Next, undated); อ่านชะตาวันสิ้นโลก - มุมมองนักอ่านพระเจ้า (Phoenix Next, undated); Solo Leveling (Phoenix Next, undated); สกิลโกงไร้เทียมทาน สร้างตำนานในสองโลก (Phoenix Next, undated); อาจารย์เวทมนตร์ไม่เอาไหนกับตำนานปราสาทลอยฟ้า (Phoenix Next, undated)

</details>

## (b) Conversations: qwen3:8b through the local server

Ollama 0.40.26, num_ctx 8192. 10 conversations (32 replies, 22 of them after a refusal) and 8 description questions. The harness sends the earlier cards back as `shown`, and the cards of the reply the visitor turned down as `rejected`. Description index: 40987 books, 1039 with a cover description, embeddings bge-m3.

| Measure | Value |
|---|---|
| **Rejected items that come back as cards** | 0 cards, in 0.0% (0/22) of the replies after a refusal |
| Rejected titles named again in the text | 1 |
| Replies after a refusal that show at least one new card | 50.0% (11/22) |
| Replies after a refusal that show no card | 50.0% (11/22) |
| From the second refusal on: replies that ask something | 91.7% (11/12) |
| **Right tool** | 100.0% (40/40): first replies 100.0% (10/10), after a refusal 100.0% (22/22), descriptions 100.0% (8/8) |
| **Right book in the first six cards (descriptions)** | 100.0% (8/8); right series 100.0% (8/8) |
| **Marked titles found in no source and not in the catalog** (candidates for "invented") | 0 |
| Marked titles in the catalog but in no tool result | 0 |
| Thai replies with Chinese characters | 0 |
| Links to an id no tool gave | 0 |
| **Time per reply** | median 5.3 s, slowest 21.6 s (first replies 9.2 s, after a refusal 4.4 s, descriptions 4.7 s) |
| First message after loading the model (not counted above) | 4.3 s |
| Errors | 0 |
| Replies that show cards and say nothing was found | 0 |
| Replies that call a pick popular | 0 |
| Match score on series and book cards | 88.6% (140/158) present, 88.6% (140/158) sound |

Titles are checked mechanically: bold, linked or quoted text looked up in the tool results, cards, prompt and visitor's words of that conversation, then in the catalog's titles. Emphasis and button names are counted too, and unmarked titles are missed; the transcripts are the evidence.

### Per reply

| Conversation | Message | Tools | Right tool | Cards | Rejected so far | Came back | New | Asks | Not found | Seconds |
|---|---|---|---|---|---|---|---|---|---|---|
| rec_fantasy | แนะนำมังงะแฟนตาซีหน่อย | recommend | yes | 6 | 0 | 0 | 6 | no | - | 11.5 |
| rec_fantasy | ไม่ใช่ | recommend | yes | 6 | 6 | 0 | 6 | no | - | 10.9 |
| rec_fantasy | ไม่เอา เคยอ่านแล้ว | none | yes | 0 | 12 | 0 | 0 | yes | - | 3.4 |
| rec_fantasy | เอาเรื่องอื่น | recommend | yes | 6 | 12 | 0 | 6 | no | - | 16.5 |
| rec_romance | แนะนำนิยายรักโรแมนติกหน่อย | recommend | yes | 6 | 0 | 0 | 6 | no | - | 9.6 |
| rec_romance | ไม่เอา เคยอ่านแล้ว แนะนำนิยายรักเรื่องอื่นหน่อย | recommend | yes | 6 | 6 | 0 | 6 | no | - | 8.4 |
| rec_romance | ไม่ใช่ ขอนิยายรักเรื่องอื่นอีก | none | yes | 0 | 12 | 0 | 0 | yes | - | 1.7 |
| rec_like | อยากอ่านแนวคล้าย Frieren | recommend | yes | 6 | 0 | 0 | 6 | no | - | 15.1 |
| rec_like | ไม่เอาพวกนี้ เคยอ่านหมดแล้ว มีเรื่องอื่นที่คล้าย Frieren อีกไหม | recommend | yes | 6 | 6 | 0 | 6 | no | - | 21.6 |
| rec_like | ไม่ใช่ เอาเรื่องอื่น | none | yes | 0 | 12 | 0 | 0 | yes | - | 4.1 |
| rec_any | แนะนำอะไรก็ได้ | recommend | yes | 6 | 0 | 0 | 6 | no | - | 8.8 |
| rec_any | ไม่ใช่แนวที่ชอบ | recommend | yes | 6 | 6 | 0 | 6 | no | - | 15.7 |
| rec_any | ไม่เอา เอาเรื่องอื่น | none | yes | 0 | 12 | 0 | 0 | yes | - | 1.3 |
| rec_english | Can you recommend a mystery manga? | recommend | yes | 6 | 0 | 0 | 6 | no | - | 8.2 |
| rec_english | Not these. Recommend another mystery manga | recommend | yes | 6 | 6 | 0 | 6 | no | - | 9.9 |
| rec_english | not this one | none | yes | 0 | 12 | 0 | 0 | yes | - | 1.9 |
| rec_horror | อยากอ่านนิยายสยองขวัญ มีเรื่องไหนน่าอ่านบ้าง | recommend | yes | 6 | 0 | 0 | 6 | no | - | 10.2 |
| rec_horror | ไม่ใช่ | recommend | yes | 6 | 6 | 0 | 6 | no | - | 9.4 |
| rec_horror | ไม่เอา เคยอ่านแล้ว | none | yes | 0 | 12 | 0 | 0 | yes | - | 1.5 |
| find_sofa | ตามหานิยายโรแมนติก หน้าปกเป็นผู้หญิงผมสีเหลืองนั่งอยู่บนโซฟา | find_by_description | yes | 6 | 0 | 0 | 6 | yes | - | 4.5 |
| find_sofa | ไม่ใช่เล่มนี้ | find_by_description | yes | 6 | 6 | 0 | 6 | yes | - | 5.6 |
| find_sofa | ไม่ใช่ | none | yes | 0 | 12 | 0 | 0 | yes | - | 0.7 |
| find_sofa | ยังไม่ใช่ เอาเรื่องอื่น | find_by_description | yes | 6 | 12 | 0 | 6 | yes | - | 4.9 |
| find_sword | จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกมีผู้หญิงถือดาบใส่ชุดเกราะ | find_by_description | yes | 6 | 0 | 0 | 6 | no | - | 12.2 |
| find_sword | ไม่ใช่เล่มนี้ ผู้หญิงบนปกผมสีแดง | find_by_description | yes | 6 | 6 | 0 | 6 | yes | - | 4.3 |
| find_sword | ไม่ใช่ เคยอ่านเล่มนั้นแล้ว | none | yes | 0 | 12 | 0 | 0 | yes | - | 0.9 |
| find_english | I can't remember the title. The cover shows a boy and a girl in school uniforms standing close together. | find_by_description | yes | 6 | 0 | 0 | 6 | no | - | 4.5 |
| find_english | not this one | find_by_description | yes | 6 | 6 | 0 | 6 | no | - | 4.5 |
| find_english | No, that's not it either | none | yes | 0 | 12 | 0 | 0 | yes | - | 0.8 |
| find_story | จำชื่อเรื่องไม่ได้ เป็นนิยายจีนย้อนยุค นางเอกปลอมตัวเป็นผู้ชายเข้าไปอยู่ในวัง | find_by_description | yes | 4 | 0 | 0 | 4 | no | - | 7.6 |
| find_story | ไม่ใช่เรื่องนี้ ลองหานิยายจีนที่นางเอกปลอมเป็นผู้ชายเรื่องอื่น | find_by_description | yes | 0 | 4 | 0 | 0 | no | - | 8.1 |
| find_story | ไม่เอา เคยอ่านแล้ว | none | yes | 0 | 4 | 0 | 0 | yes | - | 0.0 |

| Description | From | Right answer | Tools | Right tool | Place of the book | Place of the series | Cards | Not found | Seconds |
|---|---|---|---|---|---|---|---|---|---|
| d_guitar | cover | เพื่อนสาวของผมมาจากฟากฟ้าสนธยา, Palo Publishing | find_by_description | yes | 1 | 1 | 6 | - | 4.5 |
| d_wings | cover | ราชินีนักล่าค่าประสบการณ์ 1, Phoenix Next | find_by_description | yes | 4 | 4 | 6 | - | 5.0 |
| d_rabbit | cover | คิริกะ นักสืบสภานักเรียน 5, Bongkoch | find_by_description | yes | 2 | 2 | 6 | - | 4.3 |
| d_dragon | cover | บันทึกล่มอาณาจักรของซิลเวอเกียส 3, Luckpim | find_by_description | yes | 1 | 1 | 2 | - | 4.0 |
| d_peace | cover | โทระโดระ 4, JBOOK (no synopsis) | find_by_description | yes | 2 | 2 | 6 | - | 4.4 |
| d_phone | story | ห้ามปัดหน้าจอเด็ดขาด, Amarin | find_by_description | yes | 1 | 1 | 3 | - | 9.7 |
| d_maid | story | กลเกี้ยวดอกท้อ, Satapornbooks | find_by_description | yes | 1 | 1 | 3 | - | 9.7 |
| d_sister | story | ทัณฑ์กามเทพ, Bongkoch | find_by_description | yes | 2 | 2 | 2 | - | 15.2 |

### Transcripts

#### rec_fantasy

**Visitor:** แนะนำมังงะแฟนตาซีหน่อย

- tool `recommend` {"like":[],"genres":["Fantasy"],"item_type":"manga","completed_only":false,"max_volumes":null,"publisher":null}
- cards: มหาสงคราม 32 แม่มด [100]; โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง [100]; อิรุมะคุง ผจญในแดนปิศาจ [100]; เกิดใหม่เป็นท่านลอร์ดมาบุกเบิกดินแดนอย่างเลิศล้ำฯ [100]; พาราเรล พาราไดส์ [100]; คุณหนูสุดแก่น หนุ่มรับใช้สุดเซี้ยว [100]

> มังงะแฟนตาซีที่แนะนำมีหลายเรื่องที่กำลังตีพิมพ์อยู่ ได้แก่ "มหาสงคราม 32 แม่มด" โดย มาโคโตะ ชิโอสึกะ ซึ่งมีฉบับพิเศษ 8 แบบ และ "โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง" โดย TOMOHITO ODA ที่มีฉบับพิเศษ 9 แบบ คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

**Visitor:** ไม่ใช่

- tool `recommend` {"like":[],"genres":["Fantasy"],"item_type":"manga","completed_only":false,"max_volumes":null,"publisher":null}
- cards: กิลด์ป่วนก๊วนฮา [100]; อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia [100]; Goblin Slayer! [100]; ห้องเรียนเวทมนตร์กับคุณแมวดำ [100]; กู้บัลลังก์มังกรแดง [100]; โนอาห์ เอกซ์ ปฏิบัติการล่า DNA กู้โลก [95]

> มังงะแฟนตาซีที่แนะนำมีหลายเรื่องที่กำลังตีพิมพ์อยู่ ได้แก่ "กิลด์ป่วนก๊วนฮา" โดย First Page Pro ซึ่งมี 15 เล่ม และ "อิรุมะคุง ผจญในแดนปิศาจ ภาค if mafia" โดย Gift Book ที่มี 5 เล่ม คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

**Visitor:** ไม่เอา เคยอ่านแล้ว


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: อยากให้หนักไปทางแนวไหน ตลก, โรแมนติก หรือ ดราม่า

**Visitor:** เอาเรื่องอื่น

- tool `recommend` {"like":[],"genres":["Fantasy"],"item_type":"manga","completed_only":false,"max_volumes":null,"publisher":null}
- cards: สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ [100]; ปล่อยปลาตัวใหญ่หลุดมือไปก็จริง แต่ไหงถึงได้ปลาตัวใหญ่กว่ามาแทนกันล่ะคะ [100]; กดกาชามาไม่เกลือ ได้สาวงามมากเหลือสู่ทัพสุดแกร่ง The Comic [100]; เกิดชาตินี้พี่ต้องเทพ [100]; Are You Alice [100]; จิ้งจอกเย็นชากับสาวซ่าเทพจำเป็น [100]

> มังงะแนวแฟนตาซีที่แนะนำมีหลายเรื่องที่กำลังตีพิมพ์อยู่ ได้แก่ "สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊" โดย Animag ซึ่งมี 4 เล่ม และ "ปล่อยปลาตัวใหญ่หลุดมือไปก็จริง แต่ไหงถึงได้ปลาตัวใหญ่กว่ามาแทนกันล่ะคะ" โดย Gift Book ที่มี 7 เล่ม คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

#### rec_romance

**Visitor:** แนะนำนิยายรักโรแมนติกหน่อย

- tool `recommend` {"like":[],"genres":["Romance"],"item_type":"novel","completed_only":false,"max_volumes":null,"publisher":null}
- cards: สามีเถื่อนขอสำราญ [100]; ทรราชตื๊อรัก [100]; S.C.I. ทีมพิฆาตทรชน [100]; Status คำเรียกหา สถานะของเรา [99]; เพ็ญนทีธาร : Moon River [97]; รักนี้ไม่ถั่วฝักยาว [97]

> นิยายรักโรแมนติกที่แนะนำมีหลายเล่มที่คุณอาจสนใจ เช่น "สามีเถื่อนขอสำราญ" ของ Bongkoch และ "ทรราชตื๊อรัก" ของ Satapornbooks ทั้งสองเรื่องมีสไตล์โรแมนติกและมีฉบับพิเศษให้เลือกอีกด้วย

**Visitor:** ไม่เอา เคยอ่านแล้ว แนะนำนิยายรักเรื่องอื่นหน่อย

- tool `recommend` {"like":[],"genres":["Romance"],"item_type":"novel","completed_only":false,"max_volumes":null,"publisher":null}
- cards: WALK ON WATER [100]; นายเงือกของเดซาโรว [100]; เทพธิดาลิขิตบัลลังก์ [100]; One Night Stand [99]; สัญญารักข้ามกาลเวลา : Promises in Time [98]; บาปรักหวานไม่ลืม [98]

> นิยายรักเรื่องอื่นที่คุณอาจสนใจมีอยู่หลายเรื่อง เช่น "WALK ON WATER" ของ Amarín และ "นายเงือกของเดซาโรว" ของ Satapornbooks ทั้งสองเรื่องมีสไตล์โรแมนติกและมีฉบับพิเศษให้เลือกอีกด้วย

**Visitor:** ไม่ใช่ ขอนิยายรักเรื่องอื่นอีก


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: อยากให้หนักไปทางแนวไหน วาย หรือ แฟนตาซี

#### rec_like

**Visitor:** อยากอ่านแนวคล้าย Frieren

- tool `recommend` {"like":["Frieren"],"genres":[],"item_type":null,"completed_only":false,"max_volumes":null,"publisher":null}
- cards: ปลายอุโมงค์แห่งคำบอกลาในหน้าร้อน ULTRAMARINE [88]; ขี้เถ้าในกริมการ์แดนมายา [76]; พาราเรล พาราไดส์ [76]; Fate/stay night [74]; The Heroes of Olympus [74]; ขอให้รักเรานี้ได้มีความสุข [73]

> แนวที่คล้ายกับ Frieren ที่คุณอาจชอบมีอยู่ในแคตตาล็อก เช่น **ปลายอุโมงค์แห่งคำบอกลาในหน้าร้อน ULTRAMARINE** ซึ่งเขียนโดย KOUDON และ KUKKA นักวาดเดียวกับ Frieren ภาคโหมโรง หรือ **ขี้เถ้าในกริมการ์แดนมายา** ที่มีแนวแฟนตาซีและเรื่องราวที่น่าสนใจ คุณสามารถดูรายละเอียดเพิ่มเติมได้จากหน้าของแต่ละเรื่องในแคตตาล็อก

**Visitor:** ไม่เอาพวกนี้ เคยอ่านหมดแล้ว มีเรื่องอื่นที่คล้าย Frieren อีกไหม

- tool `recommend` {"like":["Frieren"],"genres":["Fantasy","Slice of Life"],"item_type":null,"completed_only":false,"max_volumes":null,"publisher":null}
- cards: อ. มาโคโตะ ชินไค [72]; การเดินทางของคุณแม่มด (นิยาย) [70]; เพราะพระเจ้าเลือกเลยได้เกิดใหม่มาเลี้ยงสไลม์ในต่างโลก [69]; WITCH WATCH [67]; บันทึกอุ่นรักสาวมอนสเตอร์ [65]; ชีวิตสโลว์ไลฟ์ของหมอยาสุดโกง +เปิดร้านขายยาที่ต่างโลก+ [62]

> เรื่องที่มีแนวคล้าย Frieren ที่คุณอาจสนใจมีอยู่ในแคตตาล็อก เช่น **อ. มาโคโตะ ชินไค** ซึ่งมีแนวแฟนตาซีและเรื่องราวที่เน้นความสัมพันธ์ระหว่างตัวละคร หรือ **การเดินทางของคุณแม่มด (นิยาย)** ที่มีองค์ประกอบของแฟนตาซีและชีวิตประจำวัน คุณสามารถดูรายละเอียดเพิ่มเติมได้จากหน้าของแต่ละเรื่องในแคตตาล็อก

**Visitor:** ไม่ใช่ เอาเรื่องอื่น


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: อยากได้แบบไหน มังงะ ไลท์โนเวล หรือนิยาย

#### rec_any

**Visitor:** แนะนำอะไรก็ได้

- tool `recommend` {"like":[],"genres":[],"item_type":null,"completed_only":false,"max_volumes":null,"publisher":null}
- cards: คณะประพันธกรจรจัด; อริสเทีย จักรพรรดินีผู้ถูกลืม; Sakamoto Days; ชานะ นักรบเนตรอัคคี; How to... เดตออนไลน์ยังไงให้พัง; เธอคือติ่งพิเศษของหัวใจ! YOU ARE SPECiAL!

> นี่คือหนังสือที่มีอยู่ในแคตตาล็อก ได้แก่ คณะประพันธกรจรจัด (Bungou Stray Dogs: STORM BRINGER) ซึ่งเป็นนิยายแนว Action, Comedy, Shojo โดย Phoenix Next และ ชานะ นักรบเนตรอัคคี ซึ่งเป็นนิยายแนว Fantasy, Romance, Action, Supernatural โดย JBOOK

**Visitor:** ไม่ใช่แนวที่ชอบ

- tool `recommend` {"like":[],"genres":["Action","Comedy","Fantasy"],"item_type":null,"completed_only":false,"max_volumes":null,"publisher":null}
- cards: สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ (นิยาย) [84]; ชีวิตไม่ต้องเด่น ขอแค่เป็นเทพในเงา [84]; คุณหนูจอมคลั่ง เนีย ลิสตัน [78]; คุณชายถังแตกสุดป่วน [77]; อัศวินผู้อ่อนแอ เลเวล 999 [76]; เกิดใหม่ทั้งทีก็เป็นสไลม์ไปซะแล้ว Regarding Reincarnated to Slime (นิยาย) [74]

> นี่คือหนังสือที่แนะนำ ได้แก่ สารพันปัญหาวุ่นวาย ของยัยแวมไพร์ขี้จุ๊ (นิยาย) ซึ่งเป็นนิยายแนว Fantasy, Action, Comedy โดย Animag และ ชีวิตไม่ต้องเด่น ขอแค่เป็นเทพในเงา ซึ่งเป็นนิยายแนว Fantasy, Action, Comedy, Isekai โดย Phoenix Next

**Visitor:** ไม่เอา เอาเรื่องอื่น


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: อยากได้แบบไหน มังงะ ไลท์โนเวล หรือนิยาย

#### rec_english

**Visitor:** Can you recommend a mystery manga?

- tool `recommend` {"like":[],"genres":["Mystery"],"item_type":"manga","completed_only":false,"max_volumes":null,"publisher":null}
- cards: ยอดนักสืบจิ๋วโคนัน [100]; HOMUNCULUS [100]; GACHIAKUTA [100]; มนตราช็อกโกแลต The magic of chocolate [100]; ยอดนักสืบแห่งฟูโตะ Next Stage of Masked Rider W [99]; 1880 วัตสัน & โฮล์ม ตุ๊กตากลคู่คนอัจฉริยะ [99]

> Here are some mystery manga recommendations:  
> 
> - **ยอดนักสืบจิ๋วโคนัน** by GOSHO AOYAMA, ongoing with 108 volumes so far, published by Vibulkij.  
> - **HOMUNCULUS** by HIDEO YAMAMOTO, ongoing with 15 volumes so far, published by Siam Inter Comics.  
> 
> Both are mystery-themed and have ongoing series. Let me know if you'd like more details!

**Visitor:** Not these. Recommend another mystery manga

- tool `recommend` {"like":[],"genres":["Mystery"],"item_type":"manga","completed_only":false,"max_volumes":null,"publisher":null}
- cards: Q.E.D. iff ซึ่งต้องพิสูจน์ [100]; ปริศนา! นักล่าผี THE GHOSTHUNT [100]; GANNIBAL [100]; บ้านวิกล [100]; วัตสัน & โฮล์ม ถอดรหัสยีนส์ฆาตกรรม [99]; เสียงรำพึงจากหมอยา -บันทึกไขปริศนาแห่งวังหลังของเหมาเหมา [99]

> Here are some other mystery manga recommendations:  
> 
> - **Q.E.D. iff ซึ่งต้องพิสูจน์** by MOTOHIRO KATOU, ongoing with 30 volumes so far, published by Vibulkij.  
> - **GANNIBAL** by Masaaki Ninomiya and Nihon Bungeisha, ongoing with 13 volumes so far, published by Siam Inter Comics.  
> 
> Both are mystery-themed and have ongoing series. Let me know if you'd like more details!

**Visitor:** not this one


> Sorry, that was not it either. One question so I can look in the right place: Should it lean towards romance, supernatural or historical?

#### rec_horror

**Visitor:** อยากอ่านนิยายสยองขวัญ มีเรื่องไหนน่าอ่านบ้าง

- tool `recommend` {"like":[],"genres":["Horror"],"item_type":"novel","completed_only":false,"max_volumes":null,"publisher":null}
- cards: ผ้าคลุมหน้าวิปลาสกับเรื่องประหลาดอื่นๆ [100]; Tiger Heart (English Version) [99]; การิน ปริศนาคดีอาถรรพ์ ภาค สลักบิดเบือนกรรม [98]; GOTH [97]; นิทานมืด [94]; เก้าอี้มนุษย์ [94]

> นิยายสยองขวัญที่น่าอ่านมีหลายเรื่องในแคตตาล็อก เช่น "ผ้าคลุมหน้าวิปลาสกับเรื่องประหลาดอื่นๆ" โดย Amarinn ที่มีฉบับพิเศษ 1 แบบ หรือ "การิน ปริศนาคดีอาถรรพ์ ภาค สลักบิดเบือนกรรม" โดยอัยย์ ที่ออกแล้ว 10 เล่ม คุณสามารถคลิกที่ชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

**Visitor:** ไม่ใช่

- tool `recommend` {"like":[],"genres":["Horror"],"item_type":"novel","completed_only":false,"max_volumes":null,"publisher":null}
- cards: การิน ปริศนาคดีอาถรรพ์ (นิยาย) [99]; ศพข้างบ้าน [94]; Runaway Haunted by Horror (English Version) [94]; TOKYO GHOUL ตอนวันวาน [94]; แอบมองต้องตาย [94]; การิน ปริศนาคดีสยอง [93]

> นิยายสยองขวัญที่น่าสนใจมีหลายเรื่อง เช่น "การิน ปริศนาคดีอาถรรพ์ (นิยาย)" โดยอัยย์ ที่ออกแล้ว 10 เล่ม และ "ศพข้างบ้าน" โดยสรจักร ที่มีเรื่องราวที่น่าติดตาม คุณสามารถคลิกชื่อเรื่องเพื่อดูรายละเอียดเพิ่มเติมได้เลย

**Visitor:** ไม่เอา เคยอ่านแล้ว


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: อยากให้หนักไปทางแนวไหน ยูริ, เหนือธรรมชาติ หรือ ลึกลับ

#### find_sofa

**Visitor:** ตามหานิยายโรแมนติก หน้าปกเป็นผู้หญิงผมสีเหลืองนั่งอยู่บนโซฟา

- tool `find_by_description` "(run by code)"
- cards: ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 4 #4 [100]; สาปสมรส เล่ม 2 #2 [100]; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 8.5 #8.5 [100]; มันผิดรึไงถ้าใจอยากจะพบรักในดันเจี้ยน เล่ม 8 #8 [100]; นักเล่น RPG ขออัพสกิลสุดเทพในโลกแฟนตาซี NOVEL เล่ม 2 #2 [80]; Game of Plots อาสือ สตรีผู้พลิกแผ่นดิน เล่ม 2 #2 [100]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก มี 5 เล่มที่ตรงครบทุกอย่าง เช่น "ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 4" ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

**Visitor:** ไม่ใช่เล่มนี้

- tool `find_by_description` "(run by code)"
- cards: เพื่อนคนแรกของผมคือสาวสวยอันดับสองของห้อง เล่ม 2 #2 [80]; Special Set สัมพันธ์ลับสัปดาห์ละครั้ง ~ความลับใต้ชายคาเดียวกันของสองเรา~ เล่ม 5 #5 [100]; S.C.I. ทีมพิฆาตทรชน เล่ม 13 #13 [80]; เอาแล้วไง ยัยแฟนเก่าดันเป็นลูกสาวแม่ใหม่ เล่ม 10 #10 [60]; ไล่ผีทั้งทีจี้จุดให้ถึงสวรรค์! เล่ม 1 #1 [80]; พิษรัก [80]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก มี 1 เล่มที่ตรงครบทุกอย่าง เช่น "Special Set สัมพันธ์ลับสัปดาห์ละครั้ง ~ความลับใต้ชายคาเดียวกันของสองเรา~ เล่ม 5" ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

**Visitor:** ไม่ใช่


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: จำได้ไหมว่าเนื้อเรื่องเกี่ยวกับอะไร หรือตัวเอกเป็นใคร

**Visitor:** ยังไม่ใช่ เอาเรื่องอื่น

- tool `find_by_description` "(run by code)"
- cards: รักรักรักรักรักเธอหมดหัวใจจากแฟนสาว 100 คน เรื่องราวความรักฉบับพิเศษ -Secret Love Story- [100]; Meow Ears Up น้องเหมียวในห้องผม 1 #1 [60]; BAD DOG STORY [100]; ถ้าเธอจะเลือกเขา เรามารักกันเองไหม [60]; No I Wasnt Supposed to Fall for You (English Version) [80]; โรงเรียนป่วนก๊วนคนบ๊อง 8 BAKA TO TEST TO SHOUKANJYU 8 (นิยาย) #8 [100]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก มี 3 เล่มที่ตรงครบทุกอย่าง เช่น "รักรักรักรักรักเธอหมดหัวใจจากแฟนสาว 100 คน เรื่องราวความรักฉบับพิเศษ -Secret Love Story-" ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

#### find_sword

**Visitor:** จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกมีผู้หญิงถือดาบใส่ชุดเกราะ

- tool `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกมีผู้หญิงถือดาบใส่ชุดเกราะ","cover":"woman, sword, armor","story":null,"item_type":"light_novel","genre":null}
- cards: Goblin Slayer! NOVEL เล่ม 7 #7 [100]; หลานจอมปราชญ์ เล่ม 10 #10 [100]; สตรีศักดิ์สิทธิ์เกิดใหม่ แต่ไม่ขอบอกใครนะคะ เล่ม 2 #2 [100]; Goblin Slayer! NOVEL เล่ม 10 #10 [100]; แมงมุมแล้วไง ข้องใจเหรอคะ เล่ม 12 #12 [100]; เจ้าชายแห่งหายนะ เล่ม 2 ตอน งานเลี้ยงของซาลีฟ #2 [100]

> ฉันพบหนังสือ 6 เล่มที่อาจตรงกับคำอธิบายของคุณ ทั้งหมดมีลักษณะของผู้หญิงถือดาบและใส่ชุดเกราะบนปก แต่ยังไม่แน่ใจว่าเล่มใดเป็นของคุณ โปรดตรวจสอบปกเพื่อให้แน่ใจว่าเป็นเล่มที่คุณต้องการ คุณสามารถเลือกเล่มที่ตรงกับการอธิบายของคุณได้จากหน้าผลการค้นหาที่ปรากฏภายใต้ข้อความนี้

**Visitor:** ไม่ใช่เล่มนี้ ผู้หญิงบนปกผมสีแดง

- tool `find_by_description` "(run by code)"
- cards: ผู้กล้าโล่ผงาด เล่ม 07 #7 [100]; จอมมารพี่เลี้ยงเด็กกับเจ้าหญิงอัศวิน เล่ม 1 #1 [83]; อาเรีย กระสุนแดงเดือด (นิยาย) 23 #23 [67]; Eirun Last Code (เอรุน ลาสท์โค้ด) NOVEL เล่ม 2 #2 [67]; ทรราชตื๊อรัก เล่ม 23 #23 [50]; ทรราชตื๊อรัก เล่ม 10 #10 [67]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก มี 1 เล่มที่ตรงครบทุกอย่าง เช่น "ผู้กล้าโล่ผงาด เล่ม 07" ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

**Visitor:** ไม่ใช่ เคยอ่านเล่มนั้นแล้ว


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: จำได้ไหมว่าเนื้อเรื่องเกี่ยวกับอะไร หรือตัวเอกเป็นใคร

#### find_english

**Visitor:** I can't remember the title. The cover shows a boy and a girl in school uniforms standing close together.

- tool `find_by_description` "(run by code)"
- cards: กะแล้วชีวิตรักวัยรุ่นของผมฯ แอนโทโลจี เล่ม 3 #3 [67]; วุ่นนัก บันทึกรักนักเขียนLN NOVEL เล่ม 1 #1 [67]; 29&JK แผนลับจับนายหน้ายักษ์รักสาว ม.ปลาย NOVEL เล่ม 4 #4 [83]; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 1 #1 [67]; คิริกะ นักสืบสภานักเรียน 3 (นิยาย) #3 [67]; PACK SET! แอ๊บแมนมาปิ๊งรัก MEN’S LIFE (1-4 จบ) [67]

> I found 6 books with a cover close to that. None has everything you described; the closest is "29&JK แผนลับจับนายหน้ายักษ์รักสาว ม.ปลาย NOVEL เล่ม 4" (5 of the 6 things you said about the cover). Check the covers on the cards. If it is none of them, tell me one more detail.

**Visitor:** not this one

- tool `find_by_description` "(run by code)"
- cards: ไม่ได้เจอกันตั้ง 10 ปี เจ้าเด็กแสบนี่ดันโตมาน่ารักเฉยเลย NOVEL เล่ม 1 #1 [67]; (นิยาย) คลาสยกตนข่มท่านของสาวปากแซ่บแกร่งเกินต้าน เรียนวันนี้พรุ่งนี้เห็นผล เล่ม 2 #2 [67]; หนุ่มขี้อายอย่างผมดันกลายเป็นที่รักของฝาแฝดไปซะได้ 02 #2 [50]; ห้องเรียนจารชน เล่ม 10 #10 [67]; Special Set ห้องเรียนจารชน เล่ม 12 #12 [67]; ไอดอลสาวสุดปังกับผมแต่งกันในเกมออนไลน์ NOVEL เล่ม 1 #1 [67]

> I found 6 books with a cover close to that. None has everything you described; the closest is "ไม่ได้เจอกันตั้ง 10 ปี เจ้าเด็กแสบนี่ดันโตมาน่ารักเฉยเลย NOVEL เล่ม 1" (4 of the 6 things you said about the cover). Check the covers on the cards. If it is none of them, tell me one more detail.

**Visitor:** No, that's not it either


> Sorry, that was not it either. One question so I can look in the right place: Is the book you are looking for a manga, a light novel or a novel?

#### find_story

**Visitor:** จำชื่อเรื่องไม่ได้ เป็นนิยายจีนย้อนยุค นางเอกปลอมตัวเป็นผู้ชายเข้าไปอยู่ในวัง

- tool `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นนิยายจีนย้อนยุค นางเอกปลอมตัวเป็นผู้ชายเข้าไปอยู่ในวัง","cover":null,"story":null,"item_type":"novel","genre":null}
- cards: นางมารอย่างข้าตกอับมาเป็นคุณหนูป้อแป้; สามีในนาม (ซีรีส์ เธอสวย); นางรองสองวิญญาณ 3 ตอนญาติสาวตัวร้าย #3; เล่ห์รักวังต้องห้าม เล่ม 1-3 (จบ)

> ฉันพบหนังสือ 4 เล่มที่อาจตรงกับคำอธิบายของคุณ ทั้งหมดนี้เป็นนิยายจีนย้อนยุคและมีเนื้อเรื่องเกี่ยวกับนางเอกที่ปลอมตัวเป็นผู้ชายเพื่อเข้าไปอยู่ในวัง โปรดตรวจสอบปกของเล่มที่คุณจำได้ เพื่อให้ฉันสามารถช่วยคุณหาได้แม่นยำขึ้น

**Visitor:** ไม่ใช่เรื่องนี้ ลองหานิยายจีนที่นางเอกปลอมเป็นผู้ชายเรื่องอื่น

- tool `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นนิยายจีนย้อนยุค นางเอกปลอมตัวเป็นผู้ชายเข้าไปอยู่ในวัง ลองหานิยายจีนที่นางเอกปลอมเป็นผู้ชาย","cover":null,"story":null,"item_type":"novel","genre":null}

> ฉันไม่พบนิยายจีนย้อนยุคที่นางเอกปลอมตัวเป็นผู้ชายอีกแล้ว นอกเหนือจากเรื่องที่คุณเคยบอกว่าไม่ใช่ โปรดบอกเพิ่มเติมว่าเป็นนิยายหรือมังงะ และช่วงเวลาที่ออกวางขายประมาณเมื่อใด หรือรายละเอียดเพิ่มเติมเกี่ยวกับปกหรือเนื้อเรื่อง จะช่วยให้ฉันหาได้แม่นยำขึ้น

**Visitor:** ไม่เอา เคยอ่านแล้ว


> ขอโทษที่ยังไม่ตรง ขอถามข้อเดียวจะได้หาให้ตรงขึ้น: จำสีผมหรือชุดของตัวละครบนปกได้ไหม

#### d_guitar (right answer: เพื่อนสาวของผมมาจากฟากฟ้าสนธยา, Palo Publishing)

**Visitor:** จำชื่อเรื่องไม่ได้ เป็นไลท์โนเวล หน้าปกเป็นเด็กสาวผมแดงยาว ใส่เสื้อนักเรียนสีขาวกับกระโปรงสีเข้ม นั่งอยู่ ข้างๆ มีกีตาร์โปร่งวางพิงไว้

- tool `find_by_description` "(run by code)"
- cards: เพื่อนสาวของผมมาจากฟากฟ้าสนธยา (เล่มเดียวจบ) #1 [69]; ใต้ฟ้าจันทร์ครึ่งดวง เล่ม 3 #3 [62]; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 11.5 #11.5 [62]; วุ่นนัก บันทึกรักนักเขียนLN NOVEL เล่ม 1 #1 [54]; MÄRCHEN MÄDCHEN สาวน้อยผู้พิทักษ์นิทานมนตรา NOVEL เล่ม 3 #3 [69]; นักสืบตายแล้ว เล่ม 4 #4 [54]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก แต่ไม่มีเล่มไหนตรงครบทุกอย่าง ใกล้ที่สุดคือ "เพื่อนสาวของผมมาจากฟากฟ้าสนธยา (เล่มเดียวจบ)" (มี 9 จาก 13 อย่างที่บอกเกี่ยวกับปก) ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

#### d_wings (right answer: ราชินีนักล่าค่าประสบการณ์ 1, Phoenix Next)

**Visitor:** I can't remember the title. The cover has a woman with long white hair and big white wings, wearing a black dress and sitting on a dark throne with two people standing behind her.

- tool `find_by_description` "(run by code)"
- cards: กระบี่เทพสังหาร 6 #6 [43]; Unnamed memory เล่ม 3 #3 [57]; แม้ความตายก็มิอาจพรากเราสอง เล่ม 2 #2 [86]; ราชินีนักล่าค่าประสบการณ์ เล่ม 1 #1 [64]; เกิดใหม่เป็นนางร้าย จะเลือกทางไหนก็หายนะ เล่ม 3 #3 [79]; นางพญาท้ารบ รอบรีปริ้นต์ (ปี 2568) เล่ม 1-6 (หกเล่มจบ) [57]

> I found 6 books with a cover close to that. None has everything you described; the closest is "แม้ความตายก็มิอาจพรากเราสอง เล่ม 2" (12 of the 14 things you said about the cover). Check the covers on the cards. If it is none of them, tell me one more detail.

#### d_rabbit (right answer: คิริกะ นักสืบสภานักเรียน 5, Bongkoch)

**Visitor:** หานิยายเล่มหนึ่ง หน้าปกเป็นเด็กผู้หญิงผมสีเงินใส่หูกระต่าย ใส่เสื้อสูทสีแดง นั่งไขว่ห้างบนเก้าอี้ทำงานสีดำ

- tool `find_by_description` "(run by code)"
- cards: บิเบลีย บันทึกไขปริศนาแห่งร้านหนังสือ NOVEL เล่ม 1 #1 [50]; คิริกะ นักสืบสภานักเรียน 5 (นิยาย) #5 [58]; Beamer ผมบอกว่าอย่าบีม เล่ม 1 #1 [67]; ชีวิตไม่ต้องเด่น ขอแค่เป็นเทพในเงา เล่ม 6 #6 [50]; นี่เธอชอบหม่าม้า ไม่ใช่ลูกจ๋าหรอกเหรอ!? เล่ม 5 #5 [50]; เนื้อคู่ที่ฟ้าส่งมาคือน้องภรรยาของผม เล่ม 1 #1 [50]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก แต่ไม่มีเล่มไหนตรงครบทุกอย่าง ใกล้ที่สุดคือ "Beamer ผมบอกว่าอย่าบีม เล่ม 1" (มี 8 จาก 12 อย่างที่บอกเกี่ยวกับปก) ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

#### d_dragon (right answer: บันทึกล่มอาณาจักรของซิลเวอเกียส 3, Luckpim)

**Visitor:** จำชื่อไม่ได้ หน้าปกเป็นผู้ชายผมสีเงินหันข้าง ใส่เสื้อคลุมมีขนเฟอร์ ข้างหลังมีมังกรกับไฟไหม้

- tool `find_by_description` "(run by code)"
- cards: บันทึกล่มอาณาจักรของซิลเวอเกียส บุตรจอมมารลำดับ 7 (นิยาย) 03 #3 [43]; ดาบคลั่งทวงแค้น ?bel Blatt II – กองอัศวินแห่งราชาผู้ล่วงลับ เล่ม 01 #1 [43]

> เจอ 2 เล่มที่ปกใกล้เคียงกับที่บอก แต่ไม่มีเล่มไหนตรงครบทุกอย่าง ใกล้ที่สุดคือ "บันทึกล่มอาณาจักรของซิลเวอเกียส บุตรจอมมารลำดับ 7 (นิยาย) 03" (มี 3 จาก 7 อย่างที่บอกเกี่ยวกับปก) ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

#### d_peace (right answer: โทระโดระ 4, JBOOK (no synopsis))

**Visitor:** ตามหาไลท์โนเวลเก่าๆ หน้าปกเป็นเด็กผู้หญิงผมแดงชูสองนิ้ว ใส่ชุดนักเรียนเสื้อสีแดงกระโปรงสีน้ำเงิน จำชื่อเรื่องไม่ได้

- tool `find_by_description` "(run by code)"
- cards: วุ่นนัก บันทึกรักนักเขียนLN NOVEL เล่ม 1 #1 [43]; โทระโดระ ยายเสือใสกับนายหน้าโหด เล่ม 4 #4 [50]; กะแล้วชีวิตรักวัยรุ่นของผมฯ แอนโทโลจี เล่ม 3 #3 [36]; ใต้ฟ้าจันทร์ครึ่งดวง เล่ม 3 #3 [29]; เมื่อคู่กัดตัวร้ายกลายเป็นภรรยาหวานใจ เล่ม 6 #6 [36]; ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว NOVEL เล่ม 1 #1 [36]

> เจอ 6 เล่มที่ปกใกล้เคียงกับที่บอก แต่ไม่มีเล่มไหนตรงครบทุกอย่าง ใกล้ที่สุดคือ "โทระโดระ ยายเสือใสกับนายหน้าโหด เล่ม 4" (มี 7 จาก 14 อย่างที่บอกเกี่ยวกับปก) ลองดูปกในการ์ดว่าใช่เล่มไหน ถ้ายังไม่ใช่ บอกรายละเอียดเพิ่มอีกสักอย่างได้

#### d_phone (right answer: ห้ามปัดหน้าจอเด็ดขาด, Amarin)

**Visitor:** จำชื่อเรื่องไม่ได้ เป็นนิยายสยองขวัญ นักศึกษาชายหายตัวไป เหลือไว้แค่มือถือเครื่องเดียวที่มีคำสาปกับความลับอยู่ข้างใน

- tool `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ เป็นนิยายสยองขวัญ นักศึกษาชายหายตัวไป เหลือไว้แค่มือถือเครื่องเดียวที่มีคำสาปกับความลับอยู่ข้างใน","cover":null,"story":null,"item_type":"novel","genre":"Horror"}
- cards: ห้ามปัดหน้าจอเด็ดขาด สมาร์ตโฟนของนักศึกษาที่เสียชีวิตอย่างเป็นปริศนา; นาย…ความตายไม่มีชื่อ ตอนที่ 2 กับดักคนเป็น #2; แผนกอบกู้ชีวิตวัยรุ่นของนายมืดมน เล่ม 6 #6

> ฉันพบหนังสือ 3 เล่มที่อาจตรงกับคำอธิบายของคุณ ทั้งหมดนี้เป็นนิยายสยองขวัญที่มีเนื้อเรื่องเกี่ยวกับนักศึกษาชายที่หายตัวไปและทิ้งไว้เพียงมือถือที่มีคำสาปหรือความลับอยู่ข้างใน โปรดตรวจสอบปกของเล่มที่คุณจำได้เพื่อให้แน่ใจว่าเป็นเล่มนั้น คุณจำได้ว่าปกของเล่มนั้นเป็นอย่างไรหรือมีลักษณะเฉพาะอะไรบ้างไหม?

#### d_maid (right answer: กลเกี้ยวดอกท้อ, Satapornbooks)

**Visitor:** หานิยายจีนโบราณที่นางเอกเคยเป็นคุณหนูร่ำรวย แต่งงานหลายครั้งแต่ไม่เคยเข้าหอ แล้วตกอับไปเป็นสาวใช้บ้านแม่ทัพ สุดท้ายปลอมเป็นผู้ชายไปรบ จำชื่อเรื่องไม่ได้

- tool `find_by_description` {"description":"หานิยายจีนโบราณที่นางเอกเคยเป็นคุณหนูร่ำรวย แต่งงานหลายครั้งแต่ไม่เคยเข้าหอ แล้วตกอับไปเป็นสาวใช้บ้านแม่ทัพ สุดท้ายปลอมเป็นผู้ชายไปรบ จำชื่อเรื่องไม่ได้","cover":null,"story":null,"item_type":"novel","genre":null}
- cards: กลเกี้ยวดอกท้อ; แม่ทัพขอแต่งงาน ชุดห้องหออลวน; นางมารอย่างข้าตกอับมาเป็นคุณหนูป้อแป้

> ฉันพบนิยาย 3 เรื่องที่อาจตรงกับคำอธิบายของคุณ ทั้งหมดนี้เป็นนิยายประเภท "นิยายจีนโบราณ" ที่มีเนื้อเรื่องเกี่ยวกับนางเอกที่เคยเป็นคุณหนูร่ำรวย แต่งงานหลายครั้งแต่ไม่เคยเข้าหอ แล้วตกอับไปเป็นสาวใช้บ้านแม่ทัพ สุดท้ายปลอมเป็นผู้ชายไปรบ โปรดตรวจสอบปกของนิยายที่คุณจำไม่ได้เพื่อให้แน่ใจว่าเป็นเรื่องใด

#### d_sister (right answer: ทัณฑ์กามเทพ, Bongkoch)

**Visitor:** จำชื่อเรื่องไม่ได้ นิยายรักไทย พระเอกรู้สึกผิดที่ทำให้น้องสาวตาย เลยช่วยนางเอกออกมาจากที่อโคจร แล้วพากันกลับไปฟื้นฟูที่ดินแห้งแล้งที่พ่อแม่ทิ้งไว้ให้

- tool `find_by_description` {"description":"จำชื่อเรื่องไม่ได้ นิยายรักไทย พระเอกรู้สึกผิดที่ทำให้น้องสาวตาย เลยช่วยนางเอกออกมาจากที่อโคจร แล้วพากันกลับไปฟื้นฟูที่ดินแห้งแล้งที่พ่อแม่ทิ้งไว้ให้","cover":null,"story":null,"item_type":"novel","genre":"Romance"}
- cards: That’s Not My Name ลืม ลวง หลอก; ทัณฑ์กามเทพ

> ฉันพบหนังสือสองเล่มที่อาจตรงกับคำอธิบายของคุณ ทั้งสองเล่มมีเนื้อเรื่องเกี่ยวกับการฟื้นฟูที่ดินแห้งแล้งที่พ่อแม่ทิ้งไว้ และมีองค์ประกอบของความรัก โปรดตรวจสอบปกของเล่มนี้ว่าตรงกับที่คุณจำได้หรือไม่: 
> 
> 1. **That’s Not My Name ลืม ลวง หลอก** โดย Satapornbooks - เรื่องย่อ: กลางดึกคืนหนึ่ง เด็กสาวคนหนึ่งฟื้นขึ้นมาในสภาพสะบักสะบอมริมถนนกลางป่า  
> 2. **ทัณฑ์กามเทพ** โดย Bongkoch - เรื่องย่อ: …พลิกฟื้นแผ่นดินแห้งแล้งซึ่งเป็นมรดกชิ้นเดียวที่พ่อแม่เขาทิ้งไว้ใ…  
> 
> เล่มไหนตรงกับที่คุณจำได้?

## Raw numbers

```json
{
 "date": "2026-12-26",
 "part": "both",
 "a": {
  "asks": 40,
  "cards": 240,
  "big_two_share": 0.18055555555555555,
  "big_two_share_all_asks": 0.1875,
  "publishers": 27,
  "publishers_all_asks": 27,
  "publishers_per_answer_median": 6,
  "full_answers_under_3_publishers": 1,
  "old_or_undated_share": 0.8425925925925926,
  "dated_old_share": 0.17592592592592593,
  "answers_with_an_old_series": 36,
  "repeats_when_shown": 19,
  "repeats_when_rejected": 0,
  "score_present": 1,
  "score_sound": 1,
  "fit_share": 1,
  "median_ms": 889.5,
  "slowest_ms": 8345,
  "errors": 0
 },
 "b": {
  "model": "qwen3:8b",
  "typed_only": false,
  "replies": 40,
  "rejected_back": 0,
  "refusal_turns": 22,
  "refusal_turns_with_rejected_back": 0,
  "refusal_turns_with_new_cards": 11,
  "question_from_second_refusal": 11,
  "second_refusal_turns": 12,
  "right_tool": 40,
  "titles_in_no_source": 0,
  "titles_in_catalog_but_no_tool_result": 0,
  "han_in_thai": 0,
  "invented_links": 0,
  "descriptions_in_top_6": 8,
  "descriptions": 8,
  "median_ms": 5311.5,
  "slowest_ms": 21567,
  "first_message_after_load_ms": 4278,
  "denies_its_own_cards": 0,
  "errors": 0,
  "score_present": 0.8860759493670886
 }
}
```

<!-- NOTES: everything below this line is kept when the eval is run again -->

## Notes (W6)

- Runs of part (b) on the way here: (1) rejected back 0, right tool 35/40, median 11.0 s; (2) 0, 40/40, 11.0 s; (3) refusals typed only, nothing marked by the client: 0, 40/40, 8.8 s; (4) this report. Descriptions found: 5/8 in every run.
- One attempt between (2) and (3) is not counted: all 40 requests failed at once with "fetch failed". The likely cause is the machine, which hands out local ports from 1024 up, one after another; fetch refuses some of them (6665-6669, 6697). It can hit `npm run test:chat` too. Run it again.
- Run (2) had one reply of 58 s (cards after 2.7 s, text after 51 s). It did not happen again; the cause was not found.
- Between (1) and (2) five of the code-made questions were reworded with a question word ("แบบไหน", "แนวไหน"). The eval had not counted them as questions; they were questions before as well. That accounts for the step from 35 to 40.
- **Missed bar: the right book in the first six, 5/8 against 80%.** Not found: d_peace, d_phone (another volume or edition of the right series is not counted) and d_maid.
- A story description is no longer read by the model first. On 12 fresh descriptions written from random synopses: the visitor's words alone 8/12 in the first six and 6 first; with the model's version of the story 9/12 and 4; with its cover words 8/12 and 6. It invented covers nobody had mentioned. The same 12 also showed that cutting "จำชื่อเรื่องไม่ได้ เป็นนิยาย..." out of the text does not help (7/12), although it did on the cases of this eval, so that was dropped.
- Cards without a score are "recommend anything" (nothing was asked for) and books found by their story (nothing to count).
- Many scores tie at 100: for one genre and one type every pick fits fully, and the score cannot tell them apart. "Like X" spreads from about 54 to 100.
- The 8B still calls a pick "popular" now and then in English (about one first reply in three before this run), although the rules and the search result both forbid it.
- Claude was tested with fakes only: no API key here.

## W7: independent check (2026-12-26)

(The report at the top of this file is now W9's run, see below; when this was written it was W6's.) W7 ran the whole eval again on the same code, then part (b) once more with `--typed-only`, then its own conversations against `scripts/chat-local/server.mjs`.

| Measure | Before | W6 | W7 full | W7 typed-only |
|---|---|---|---|---|
| Rejected cards that come back (22 replies) | 23 | 0 | 0 | 0 |
| Right tool | 28/40 | 40/40 | 40/40 | 40/40 |
| Median reply | 7.0 s | 9.3 s | 8.6 s | 9.1 s |
| Descriptions, first six | 3/8 | 5/8 | 5/8 | 5/8 |
| Phoenix Next + Luckpim, free asks | 37.5% | 17.6% | 17.6% | - |
| Publishers, free asks | 24 | 27 | 27 | - |
| Thai replies with Chinese characters | 0/40 | 3/40 | 2/40 | not counted |

Gold covers in the index (`scripts/describe/eval-search.mjs`, sentence only, no model keywords), first six: dev 13/21, test 18/21, held-out 19/42 (45%). The 80% bar is missed.

The fixed conversations do not show these; each was reproduced on the real server:

- A wish only the model can read (publisher, a theme such as giant robots) is lost at the next "ไม่ใช่": 4 of 4 runs for "แนะนำนิยายของ Satapornbooks หน่อย" and for "แนะนำมังงะแนวหุ่นยนต์ยักษ์หน่อย". The new cards score 99-100 and the text still claims the old wish.
- "แนะนำมังงะแฟนตาซีของ Bongkoch" ignored the publisher in 4 of 4 runs; one card in six was Bongkoch's.
- "ขอมังงะแนวโรแมนติกหน่อย" ran no search in 3 of 4 runs, though the rules in code read it completely.
- Questions that begin with ไม่ใช่ or ไม่เอา are taken for refusals and get a new list instead of an answer.
- In 95 of W7's own replies, 14 Thai ones contained the Chinese word 连载.

## W9: after the fixes (2026-12-26)

The report at the top of this file is this run: the whole eval, once, on the final code.

| Measure | Before (W1) | W7 | W9 |
|---|---|---|---|
| Rejected cards that come back (22 replies) | 23 | 0 | 0 |
| Right tool | 28/40 | 40/40 | 40/40 |
| Descriptions, first six | 3/8 | 5/8 | 8/8 (see below) |
| Gold covers, first six: dev / test / held-out | - | 13/21, 18/21, 19/42 | 13/21, 18/21, 19/42 |
| Phoenix Next + Luckpim, free asks | 37.5% | 17.6% | 17.6% |
| Publishers, free asks | 24 | 27 | 27 |
| Thai replies with Chinese characters | 0/40 | 2/40 | 0 |
| Median reply | 7.0 s | 8.6 s | 9.1 s |

**8/8 is not proof that the 80% bar is met.** The three misses (d_peace, d_phone, d_maid) were looked at one by one and the causes fixed, so these eight are no longer an unseen set. The rules are general, but one is a word taken from d_peace itself. The covers nobody tuned on stay at 19/42 (45%), so finding a book by its cover still misses the bar. What was changed:

- d_maid: "Chinese" and "dressed as a man" in a story were taken for a cover, and every cover with a man in a robe outranked the synopsis. Up to two such words now count as a cover only when the visitor speaks of one. A first, stricter version lost one held-out cover (18/42) and was replaced; so the held-out set served once as a regression check.
- d_phone: the catalog has this book twice, with one picture address written in two ways. It is now one card, and at equal score the record the synopsis was written for wins. The right book was already first on screen before; the eval counts by id.
- d_peace: "ชูสองนิ้ว" was not in the Thai word list for covers. Added, with a few other gestures.

The two "titles found in no source" are button names the model wrote ("เปิดหน้าเล่มที่ 1", "เปิดหน้าเล่มที่ 2"), not books.

W7's findings, repeated once each on the real server with qwen3:8b: the publisher and the robot theme survive "ไม่ใช่ เอาเรื่องอื่น"; "แฟนตาซีของ Bongkoch" gives six Bongkoch cards; "ขอมังงะแนวโรแมนติกหน่อย" searches; "ไม่ใช่เรื่องด่วนนะ แต่…" and "ไม่เอาสปอยล์นะ …" are no longer refusals; "ข้อมูลไม่ถูก" reads the series again. Still seen there: "เรื่องแรกเกี่ยวกับอะไร" was answered without a tool, from memory; the reply about giant robots still calls all its picks that, though the search result says not to; and Witch Watch is given as 14 volumes with volume 16 as the newest, without saying that some are missing from the catalog.

## Final small round (2026-12-26)

The report above is this run, on the final code. Fresh conversations found what the fixed set could not: invented plots, authors, books and links. Now code answers "what is it about" without a synopsis and "who made it" (`core/plan.ts`, `core/tools.ts`), and a reply given without any lookup is read before it is shown (`core/memoryGuard.ts`). Summary for the owner, with what is still open: `booky-test-small.md`.
