// Scale bench (not part of test:db): applies the migrations on PGlite, loads a synthetic catalog shaped
// like production (Dec 2026: 8.3k series, 37.7k books, 48 genres, ~23% of series without a genre, credits
// on most books, Thai titles) and prints best-of-N timings plus a hash of every result, so two runs can be
// compared for speed AND for identical output.
//   npm run bench:db                                  all migrations
//   npm run bench:db -- 8300 4.5                      series count, average volumes per series
//   BENCH_UPTO=20261205000100 npm run bench:db        only migrations up to that version ("before")
// PGlite is single-threaded WASM: read the numbers relative to each other, not as production times.
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = process.env.SUPABASE_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIG = path.join(ROOT, 'migrations');
const NS = Number(process.argv[2] ?? 8300);
const NV = Number(process.argv[3] ?? 4.5);
const UPTO = process.env.BENCH_UPTO;
const RUNS = Number(process.env.BENCH_RUNS ?? 3);

const db = new PGlite({ extensions: { pg_trgm } });
const src = fs.readFileSync(path.join(ROOT, 'tests', 'run.mjs'), 'utf8');
const start = src.indexOf('const bootstrap = `') + 'const bootstrap = `'.length;
await db.exec(src.slice(start, src.indexOf('`;', start)));
const files = fs.readdirSync(MIG).filter((f) => f.endsWith('.sql')).sort().filter((f) => !UPTO || f.slice(0, 14) <= UPTO);
for (const f of files) await db.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
console.log(`migrations: ${files.length} (last ${files.at(-1)})`);

const t0 = performance.now();
// Every id and timestamp is derived from a counter, so two runs load the same catalog and the result
// hashes are comparable.
await db.exec(`
  update public.genres set id = md5('genre' || slug)::uuid;
  update public.publishers set id = md5('publisher' || name)::uuid;
  insert into public.publishers (id, name) select md5('publisher' || 'Publisher ' || n)::uuid, 'Publisher ' || n from generate_series(1, 6) n on conflict do nothing;
  insert into public.genres (name, slug, sort_order)
    select 'Genre ' || n, 'genre-' || n, 1000 + n from generate_series(1, greatest(0, 48 - (select count(*) from public.genres)::int)) n;
  update public.genres set id = md5('genre' || slug)::uuid where name like 'Genre %';
  insert into public.authors (id, name) select md5('a' || n)::uuid, 'Author ' || n || ' ' || left(md5(n::text), 6) from generate_series(1, 4400) n;
  insert into public.illustrators (id, name) select md5('i' || n)::uuid, 'Illus ' || n from generate_series(1, 740) n;
  insert into public.translators (id, name) select md5('t' || n)::uuid, 'Trans ' || n from generate_series(1, 430) n;
  insert into public.series (id, created_at, title, original_title, series_type, completion_status, publisher_id, cover_url)
    select md5('s' || n)::uuid, timestamptz '2026-01-01' + n * interval '1 minute', 'เรื่องที่ ' || n || ' ' || (array['เกิดใหม่','สไลม์','รักนะ','Witch Watch','Sakamoto Days','ความรัก','ต่างโลก','one piece','ka-boom'])[1 + n % 9] || ' ' || left(md5(n::text), 8),
           case when n % 3 = 0 then 'Story ' || n end,
           (array['manga','light_novel','novel'])[1 + n % 3]::public.book_format,
           (array['ongoing','completed','hiatus'])[1 + n % 3]::public.completion_status,
           (select id from public.publishers order by name offset (n % (select count(*) from public.publishers)::int) limit 1),
           case when n % 5 = 0 then 'https://img.example/s' || n || '.jpg' end
      from generate_series(1, ${NS}) n;
  -- ~77% of series have 1-2 genres, the rest none (production: 1,921 of 8,317 uncategorized)
  insert into public.series_genres (series_id, genre_id)
    select s.id, g.id from public.series s
     cross join lateral (select id from public.genres order by md5(s.id::text || id::text) limit (1 + abs(hashtext(s.id::text)) % 2)) g
     where abs(hashtext(s.title)) % 100 < 77;
  -- volumes: 1..(2*NV) per series, so the average is about NV; every 9th is a special edition; a wide synopsis
  insert into public.books (id, created_at, series_id, title, volume_number, item_type, edition_type, isbn, cover_url, synopsis, publication_date)
    select md5(s.id::text || v)::uuid, s.created_at + v * interval '1 second', s.id, s.title || ' เล่ม ' || v, v, s.series_type, case when v % 9 = 0 then 'special' else 'regular' end::public.edition_type,
           '978616' || lpad((row_number() over (order by s.id, v))::text, 7, '0'), 'https://img.example/' || md5(s.id::text || v) || '.jpg',
           repeat('เรื่องย่อ synopsis ', 50), date '2020-01-01' + (v * 30)
      from public.series s
     cross join lateral generate_series(1, 1 + abs(hashtext(s.id::text)) % greatest(1, round(2 * ${NV})::int - 1)) v;
  insert into public.book_authors (book_id, author_id, position)
    select b.id, (select id from public.authors offset (abs(hashtext(b.series_id::text)) % 4400) limit 1), 1
      from public.books b where abs(hashtext(b.id::text)) % 100 < 88;
  insert into public.book_illustrators (book_id, illustrator_id, position)
    select b.id, (select id from public.illustrators offset (abs(hashtext(b.series_id::text)) % 740) limit 1), 1
      from public.books b where abs(hashtext(b.id::text)) % 100 < 11;
  insert into public.book_translators (book_id, translator_id, position)
    select b.id, (select id from public.translators offset (abs(hashtext(b.series_id::text)) % 430) limit 1), 1
      from public.books b where abs(hashtext(b.id::text)) % 100 < 12;
  insert into public.merchandise (id, series_id, title, merch_type)
    select md5('m' || s.id)::uuid, s.id, 'Acrylic stand ' || s.title, (array['figure','acrylic_stand','keychain','poster','other'])[1 + n % 5]::public.merch_type
      from (select id, title, row_number() over (order by id) n from public.series) s where s.n <= 330;`);
await db.exec('vacuum analyze');   // production is autovacuumed: index-only scans see an up-to-date visibility map
const c = (await db.query(`select (select count(*) from public.series) s, (select count(*) from public.books) b,
  (select count(*) from public.book_authors) ba, (select count(*) from public.series_genres) sg, (select count(*) from public.genres) g,
  (select count(*) from public.series s where not exists (select 1 from public.series_genres x where x.series_id = s.id)) uncat`)).rows[0];
console.log(`catalog ${JSON.stringify(c)} loaded in ${Math.round(performance.now() - t0)} ms\n`);

const has = async (fn) => (await db.query(`select 1 from pg_proc where proname = $1`, [fn])).rows.length > 0;
const pub = (await db.query(`select id from public.publishers order by name limit 1`)).rows[0].id;
const genre = (await db.query(`select id from public.genres order by sort_order limit 1`)).rows[0].id;

const cases = [
  ['get_genre_shelves(30, author)', `select * from public.get_genre_shelves(30, 'author')`],
  ['get_genre_shelves(30, publisher)', `select * from public.get_genre_shelves(30, 'publisher')`],
  ['get_genre_shelves(30, translator)', `select * from public.get_genre_shelves(30, 'translator')`],
  ['recent: series_overview filter+order 64', `select id, title, created_at from public.series_overview where regular_volume_count > 0 or special_volume_count > 0 order by created_at desc, id limit 64`],
  ['series page: series_overview by id', `select to_jsonb(so) - 'updated_at' as r from public.series_overview so where id = (select id from public.series order by id offset 77 limit 1)`],
  ['admin: series_overview count(*)', `select count(*) from public.series_overview`],
  ['admin: series_overview order title p3', `select to_jsonb(so) - 'updated_at' as r from public.series_overview so order by title limit 20 offset 40`],
  ['admin: title ilike filter', `select to_jsonb(so) - 'updated_at' as r from public.series_overview so where title ilike '%witch%' or original_title ilike '%witch%' order by title, id limit 20`],
];
for (const fn of ['search_books', 'search_series']) {
  if (!(await has(fn))) continue;
  for (const term of ['รัก', 'ความรัก', 'one piece', 'sakamoto', 'ka', 'ab', 'witch watch 3', 'เกิดใหม่ เล่ม 2', 'sakamoto dayz', 'publisher 1'])
    cases.push([`${fn}('${term}')`, `select * from public.${fn}('${term}', p_limit => 24)`]);
  cases.push([`${fn}('') browse`, `select * from public.${fn}('', p_limit => 24)`]);
  cases.push([`${fn}('', publisher)`, `select * from public.${fn}('', p_publisher_ids => array['${pub}']::uuid[], p_limit => 24)`]);
  cases.push([`${fn}('', genre)`, `select * from public.${fn}('', p_genre_ids => array['${genre}']::uuid[], p_limit => 24)`]);
}
if (await has('get_merch_facets')) cases.push(['get_merch_facets()', `select public.get_merch_facets() f`]);

// Recommendations (20261207000100): anon cold start, anon with a viewed list, and a signed-in user with 60
// owned volumes (20 series x 3 regular volumes, picked by md5 so every run loads the same collection).
const BENCH_USER = 'bbbbbbbb-0000-4000-8000-000000000001';
if (await has('get_recommendations')) {
  await db.exec(`
    insert into auth.users (id, email, raw_user_meta_data) values ('${BENCH_USER}', 'bench@x.com', '{"username":"bench"}');
    insert into public.user_collections (user_id, book_id, status)
      select '${BENCH_USER}', b.id, 'owned'
        from (select id from public.series order by md5('bench-reco' || id::text) limit 20) s
       cross join lateral (select id from public.books where series_id = s.id and edition_type = 'regular' order by volume_number nulls last, id limit 3) b;
    analyze public.user_collections;`);
  cases.push(['get_recommendations(24) anon', `select * from public.get_recommendations(24)`]);
  cases.push(['get_recommendations(24) anon +10 viewed', `select * from public.get_recommendations(24, array(select id from public.series order by id limit 10))`]);
  cases.push(['get_recommendations(24) user, 60 owned', `select * from public.get_recommendations(24)`, { role: 'authenticated', uid: BENCH_USER }]);
}

console.log(`${'query'.padEnd(42)} ${'best ms'.padStart(8)} ${'rows'.padStart(5)} ${'json KB'.padStart(8)}  result hash`);
for (const [name, sql, opts = {}] of cases) {
  await db.exec('reset role');
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [opts.uid ?? '']);
  await db.exec(`set role ${opts.role ?? 'anon'}`);
  let best = Infinity, rows = [];
  for (let i = 0; i < RUNS; i++) {
    const t = performance.now();
    rows = (await db.query(sql)).rows;
    best = Math.min(best, performance.now() - t);
  }
  const json = JSON.stringify(rows);
  const hash = crypto.createHash('md5').update(json).digest('hex').slice(0, 10);
  console.log(`${name.padEnd(42)} ${String(Math.round(best)).padStart(8)} ${String(rows.length).padStart(5)} ${String(Math.round(json.length / 1024)).padStart(8)}  ${hash}`);
}
await db.exec('reset role');
if (process.env.BENCH_PLAN) {
  console.log((await db.query(`explain (analyze, costs off) ${process.env.BENCH_PLAN}`)).rows.map((r) => r['QUERY PLAN']).join('\n'));
}
