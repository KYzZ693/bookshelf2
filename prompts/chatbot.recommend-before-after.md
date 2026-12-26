# Librarian recommendations: before and after the quality signal

Brief: `prompts/chatbot-recommend-score.prompt.md`. Measured on 2026-12-22 against the hosted catalog, signed out, reads only, by `node supabase/tests/chat-recommend-compare.mjs` (the "before" picks were saved from the old code before it was changed, and are scored here with the new functions so the two lists can be compared).

How to read the tables:
- **Relevance**: 1 per asked genre the series carries, 3 for the same author as a liked title, plus the site's `get_recommendations` score when that function exists (it does not on the hosted project today).
- **Quality**: 0 to 1, from catalog facts only today: special editions 0.40, length 0.25, a volume in the last twelve months 0.20, merchandise 0.15 (`supabase/functions/chat/core/recommendScore.ts`). Readers' shelves are not in it: `series_popularity` is not applied.
- Final order = relevance + 0.9 x quality, then at most two per publisher among equally relevant series.
- **Reason on the card**: the text the visitor sees under the title, in their language.
- Each ask is shown as the tool call a model makes from it. The times are one run each and vary with the database's cache (1 to 3.5 s after; 0.4 to 2.1 s before).

## "แนะนำนิยายรักโรแมนติกหน่อย"

Tool call: `recommend({"genres":["Romance"],"item_type":"novel"})`, genres used: Romance

**Before** (1575 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason given |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | กลเกี้ยวดอกท้อ | Satapornbooks | 1 | 1 | 0.05 | genre: Romance |
| 2 | เกมแค้นจิตวิปลาส 복수여신 | Satapornbooks | 1 | 1 | 0.05 | genre: Romance |
| 3 | รุ่งอรุณหลังวันสิ้นโลก | Amarin | 3 | 1 | 0.10 | genre: Romance |
| 4 | S.C.I. ทีมพิฆาตทรชน | Amarin | 13 | 1 | 0.44 | genre: Romance |
| 5 | คลินิกพิศวง กลางวันรักษาคน กลางคืนรักษาผี | Satapornbooks | 1 | 1 | 0.05 | genre: Romance |
| 6 | ฆาตกรรมในสวนสนุกร้าง | Satapornbooks | 1 | 1 | 0.05 | genre: Romance |

**After** (3326 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason on the card | Signals |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | เดบิวต์ออร์ดาย | Amarin | 12 | 1 | 0.59 | แนว Romance · มีฉบับพิเศษ 12 แบบ · ออกแล้ว 12 เล่ม | 12 special, 0 merch, latest undated |
| 2 | S.C.I. ทีมพิฆาตทรชน | Amarin | 13 | 1 | 0.44 | แนว Romance · มีฉบับพิเศษ 3 แบบ · ออกแล้ว 13 เล่ม | 3 special, 0 merch, latest undated |
| 3 | ทรราชตื๊อรัก | Satapornbooks | 28 | 1 | 0.37 | แนว Romance · ออกแล้ว 28 เล่ม · มีฉบับพิเศษ 1 แบบ | 1 special, 0 merch, latest undated |
| 4 | นายเงือกของเดซาโรว | Satapornbooks | 2 | 1 | 0.28 | แนว Romance · มีฉบับพิเศษ 2 แบบ | 2 special, 0 merch, latest undated |
| 5 | เล่น แลก ความตาย : อาถรรพ์วิถี เดอะ ซีรีส์ | Punica | 1 | 1 | 0.18 | แนว Romance · มีฉบับพิเศษ 1 แบบ | 1 special, 0 merch, latest undated |
| 6 | สามีเถื่อนขอสำราญ | Bongkoch | 0 | 1 | 0.13 | แนว Romance · มีฉบับพิเศษ 1 แบบ | 1 special, 0 merch, latest 2025-08-08 |

## "แนะนำมังงะแฟนตาซี"

Tool call: `recommend({"genres":["Fantasy"],"item_type":"manga"})`, genres used: Fantasy

**Before** (725 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason given |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร | Phoenix Next | 1 | 1 | 0.25 | genre: Fantasy |
| 2 | BERSERK | Siam Inter Comics | 43 | 1 | 0.25 | genre: Fantasy |
| 3 | 7 เจ้าหญิงนิทรา | Phoenix Next | 4 | 1 | 0.24 | genre: Fantasy |
| 4 | 9 สิงหา ผวารักวิปริต | Phoenix Next | 4 | 1 | 0.12 | genre: Fantasy |
| 5 | กระจอกอย่างแกยังไงก็แพ้จอมมาร | Phoenix Next | 3 | 1 | 0.30 | genre: Fantasy |
| 6 | เก็บเงินต่างโลก 8 หมื่นเหรียญไว้ใช้ยามเกษียณไงคะ | Phoenix Next | 12 | 1 | 0.44 | genre: Fantasy |

**After** (1714 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason on the card | Signals |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง | Luckpim | 28 | 1 | 0.85 | แนว Fantasy · มีฉบับพิเศษ 9 แบบ · ออกแล้ว 28 เล่ม | 9 special, 0 merch, latest 2026-12-04 |
| 2 | กดกาชามาไม่เกลือ ได้สาวงามมากเหลือสู่ทัพสุดแกร่ง The Comic | Luckpim | 11 | 1 | 0.71 | แนว Fantasy · มีฉบับพิเศษ 5 แบบ · ยังออกต่อเนื่อง, ล่าสุด ธ.ค. 2569 | 5 special, 0 merch, latest 2026-12-16 |
| 3 | มหาศึกคนชนเทพ | Phoenix Next | 42 | 1 | 0.65 | แนว Fantasy · มีฉบับพิเศษ 13 แบบ · ออกแล้ว 42 เล่ม | 13 special, 0 merch, latest undated |
| 4 | มหาสงคราม 32 แม่มด | Phoenix Next | 15 | 1 | 0.60 | แนว Fantasy · มีฉบับพิเศษ 8 แบบ · ออกแล้ว 15 เล่ม | 8 special, 0 merch, latest undated |
| 5 | วันจัดเต็มของขุนนางสุดชิลล์ | TAMA STUDIO | 15 | 1 | 0.60 | แนว Fantasy · มีฉบับพิเศษ 17 แบบ · ออกแล้ว 15 เล่ม | 17 special, 0 merch, latest undated |
| 6 | Rosen Garten Saga | TAMA STUDIO | 12 | 1 | 0.59 | แนว Fantasy · มีฉบับพิเศษ 12 แบบ · ออกแล้ว 12 เล่ม | 12 special, 0 merch, latest undated |

## "แนะนำอะไรก็ได้"

Tool call: `recommend({})`

**Before** (389 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason given |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | เมเฮม | Luckpim | 0 | 0 | 0.33 | (none) |
| 2 | วิธีสละเวอร์จิ้นครั้งที่ 2 อย่างชาญฉลาด SEASON2 | Luckpim | 2 | 0 | 0.28 | (none) |
| 3 | What Does The Fox Say? | Phoenix Next | 4 | 0 | 0.12 | (none) |
| 4 | Breath – รวมเรื่องสั้นแนวยูริสุดเย้ายวนชวนหลงใหล | Phoenix Next | 1 | 0 | 0.05 | (none) |
| 5 | Chef's Menu สูตรรัก เมนูร้อน | SE-ED | 1 | 0 | 0.25 | (none) |
| 6 | หลงรักแมวนักเดินทาง | SE-ED | 1 | 0 | 0.05 | (none) |

**After** (1380 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason on the card | Signals |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | Sakamoto Days | Luckpim | 23 | 0 | 0.87 | มีฉบับพิเศษ 12 แบบ · ออกแล้ว 23 เล่ม | 12 special, 1 merch, latest 2026-11-06 |
| 2 | สะดุดรักยัยแฟนเช่า | Luckpim | 39 | 0 | 0.85 | มีฉบับพิเศษ 10 แบบ · ออกแล้ว 39 เล่ม | 10 special, 0 merch, latest 2026-10-23 |
| 3 | ยุทธศาสตร์กู้ชาติของราชามือใหม่ (นิยาย) | Animag | 18 | 0 | 0.81 | มีฉบับพิเศษ 12 แบบ · ออกแล้ว 18 เล่ม | 12 special, 0 merch, latest 2026-10-01 |
| 4 | ขาดคุณนางฟ้าข้างห้องไป ผมคงมีชีวิตต่อไปไม่ได้อีกแล้ว (นิยาย) | Animag | 17 | 0 | 0.81 | มีฉบับพิเศษ 9 แบบ · ออกแล้ว 17 เล่ม | 9 special, 0 merch, latest 2026-10-01 |
| 5 | คณะประพันธกรจรจัด | Phoenix Next | 28 | 0 | 0.80 | มีฉบับพิเศษ 26 แบบ · ออกแล้ว 28 เล่ม | 26 special, 21 merch, latest undated |
| 6 | Wind Breaker | Phoenix Next | 26 | 0 | 0.79 | มีฉบับพิเศษ 35 แบบ · ออกแล้ว 26 เล่ม | 35 special, 41 merch, latest undated |

Note to the model: No preference was given; these are series the catalog has the most to show for (special editions, merchandise, a long run, recent volumes). Ask what the visitor likes for better picks.

## "อยากอ่านแนวคล้าย Frieren"

Tool call: `recommend({"like":["Frieren"]})`, genres used: Fantasy, Short Stories

**Before** (2130 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason given |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | หนึ่งบุปผาเคียงคู่ผู้ผนึกมาร | Phoenix Next | 1 | 1 | 0.25 | genre: Fantasy |
| 2 | BERSERK | Siam Inter Comics | 43 | 1 | 0.25 | genre: Fantasy |
| 3 | 7 เจ้าหญิงนิทรา | Phoenix Next | 4 | 1 | 0.24 | genre: Fantasy |
| 4 | 86 -เอทตี้ซิกซ์- | Phoenix Next | 19 | 1 | 0.51 | genre: Fantasy |
| 5 | 9 สิงหา ผวารักวิปริต | Phoenix Next | 4 | 1 | 0.12 | genre: Fantasy |
| 6 | กระจอกอย่างแกยังไงก็แพ้จอมมาร | Phoenix Next | 3 | 1 | 0.30 | genre: Fantasy |

**After** (2423 ms)

| # | Series | Publisher | Vol. | Relevance | Quality | Reason on the card | Signals |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | รวมผลงานชิ้นเอกของทาคาฮาชิ โยสุเกะ | Siam Inter Comics | 12 | 2 | 0.19 | แนว Fantasy, Short Stories · ออกแล้ว 12 เล่ม | 0 special, 0 merch, latest undated |
| 2 | Re:Zero รีเซทชีวิต ฝ่าวิกฤตต่างโลก ฉบับรวมตอนสั้น | Animag | 3 | 2 | 0.10 | แนว Fantasy, Short Stories | 0 special, 0 merch, latest 2021-08-01 |
| 3 | ขอให้โชคดีมีชัย ในโลกแฟนตาซี! แวะข้างทาง! | Animag | 2 | 2 | 0.08 | แนว Fantasy, Short Stories | 0 special, 0 merch, latest 2023-04-01 |
| 4 | อาชีพกระจอกแล้วทำไม ยังไงข้าก็เทพ! รวมตอนสั้น | First Page Pro | 1 | 2 | 0.05 | แนว Fantasy, Short Stories | 0 special, 0 merch, latest undated |
| 5 | รักเราเริ่มดังเทพนิยาย | DEX | 1 | 2 | 0.05 | แนว Fantasy, Short Stories | 0 special, 0 merch, latest undated |
| 6 | โฉมงามพูดไม่เก่งกับผองเพื่อนไม่เต็มเต็ง | Luckpim | 28 | 1 | 0.85 | แนว Fantasy · มีฉบับพิเศษ 9 แบบ · ออกแล้ว 28 เล่ม | 9 special, 0 merch, latest 2026-12-04 |

## Reading

**Did the order improve?**

- **Fantasy manga: yes, clearly.** Before, the six were whatever the database returned first: five Phoenix Next titles and BERSERK, quality 0.12 to 0.44, a one-volume series on top. After, every pick has 5 to 17 special editions and 11 to 42 volumes, across three publishers. The old list looked at 150 of the 1,066 fantasy manga; the new one reads all of them and then scores the 450 with the most special editions and merchandise.
- **Anything: yes.** Before, it was the six most recently imported series (one with no regular volume, two single volumes). After: Sakamoto Days, สะดุดรักยัยแฟนเช่า, two Animag light novels, คณะประพันธกรจรจัด and Wind Breaker, each with 9 to 35 special editions and 17 to 39 volumes. All six are long-running series with many editions, and each card says so in facts.
- **Romance novels: somewhat.** The top three (12, 3 and 1 special editions; 12, 13 and 28 volumes) are better founded than before, when five of six were single volumes. From the fourth on, quality is 0.28 and lower: one or two special editions is all that separates them from the other 200 romance novels.
- **Like Frieren: different, not clearly better.** See below.

**Where it still looks wrong**

- **"Frieren" finds a spin-off, not the main series.** The title search's best match for "Frieren" is "คำอธิษฐานในวันที่จากลา FRIEREN ภาคโหมโรง" (score 0.8), a short-story volume whose genres are Fantasy and Short Stories. Relevance then does what it is told: series with both genres come first, so five short-story collections (quality 0.05 to 0.19) stand above โฉมงามพูดไม่เก่ง (0.85). Before, the same seed gave six arbitrary fantasy series, because only 150 series per genre were read and the two-genre matches were mostly not among them. A visitor who likes Frieren probably wants neither list. The cause is in the data and the seed, not in the scoring: "Short Stories" counts as much as "Fantasy". Weighting genres by rarity (as the unapplied `get_recommendations` does) would not help here, since Short Stories is the rarer one; choosing the seed better would.
- **That series credits "Shogakukan", "เฟรุน", "สตาร์ค" and "ลาวีเน่และคันเน่" as authors.** The first run of the new code put two unrelated Siam Inter series on top with the reason "same author (Shogakukan)". Fixed: a name credited on more than 8 series is no longer treated as an author (one extra read, `authorReach`). Character names entered as authors are still in the catalog.
- **Most books have no publication date.** Amarin, Satapornbooks, Phoenix Next, TAMA STUDIO, SE-ED and JBOOK show "latest undated" in the Signals column, so "still coming out" (0.20 of quality) only ever helps Luckpim, Animag and the few others that record dates. That tilts near-ties toward those publishers. It is true information, but unevenly available.
- **Special editions decide almost everything.** With no readers' counts, a series with a special edition per volume (Wind Breaker: 35) is at the ceiling, and a long, well-known series without special editions (BERSERK: 43 volumes, quality 0.25) is far behind a 7-volume series with 8. Whether a publisher makes special editions is partly its house style (Phoenix Next, TAMA STUDIO and Luckpim do; Siam Inter rarely does). Readers' shelves would correct this; that needs the migration.
- **Length favours manga.** 0.25 for 30 volumes is out of reach for most novels, so in a mixed ask manga win ties.
- **A series with only special editions can be picked** (สามีเถื่อนขอสำราญ: 0 regular volumes, one special). Its card shows no volume count. This was so before as well.
- **"ออกแล้ว 12 เล่ม" repeats what the card already shows** as the volume count. It is true, and it is one of the two facts with the most weight, but it adds nothing for the visitor.
- **The pick depends on one optional read.** The list of series with special editions or merchandise is read for the whole catalog (about 3,600 rows) to choose which 450 candidates are scored. When that read is slow (over 1.5 s) or fails, the pool is the first 450 the database returns and the result is weaker: in one run during development "anything" came back as two SE-ED novels with 5 and 4 special editions instead of the list above. The read was moved onto an index after that and has answered in 0.2 to 0.5 s since, but it has not been watched over a day.
- **These tables are the tool's output, not a reply.** What `qwen3:8b` wrote from them is in `prompts/chatbot.local-eval-recommend.md`: it repeats the facts correctly ("มีฉบับพิเศษ 12 แบบ") and claimed no popularity, but twice it said "all are still coming out" when the result says that of only some. For "like Frieren" it adds genres of its own (Fantasy, Slice of Life) and gets a different, better list than the one above (WITCH WATCH first).
