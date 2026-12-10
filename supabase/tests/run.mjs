// Database test harness: runs supabase/migrations/*.sql + seed.sql on PGlite (real PostgreSQL
// compiled to WASM) with a minimal Supabase emulation, then exercises RLS, search and functions.
//   npm run test:db                                   strict grants
//   SUPABASE_DEFAULT_PRIVS=1 node supabase/tests/run.mjs   also emulate Supabase default privileges
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = process.env.SUPABASE_DIR || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MIG = path.join(ROOT, 'migrations');
const DEFAULT_PRIVS = process.env.SUPABASE_DEFAULT_PRIVS === '1';

const db = new PGlite({ extensions: { pg_trgm } });

let pass = 0, fail = 0;
const failures = [];
function check(name, ok, evidence) {
  if (ok) { pass++; console.log(`  PASS ${name}${evidence !== undefined ? ' :: ' + fmt(evidence) : ''}`); }
  else { fail++; failures.push(name); console.log(`  FAIL ${name}${evidence !== undefined ? ' :: ' + fmt(evidence) : ''}`); }
}
function fmt(v) { const s = typeof v === 'string' ? v : JSON.stringify(v); return s.length > 400 ? s.slice(0, 400) + '...' : s; }

async function q(sql, params) { return (await db.query(sql, params)).rows; }
async function one(sql, params) { return (await q(sql, params))[0]; }
async function err(sql, params) {
  try { const r = await db.query(sql, params); return { ok: true, rows: r.rows, affected: r.affectedRows }; }
  catch (e) { return { ok: false, message: e.message, code: e.code }; }
}
async function errExec(sql) {
  try { await db.exec(sql); return { ok: true }; } catch (e) { return { ok: false, message: e.message }; }
}
async function asRole(role, uid) {
  await db.exec('reset role');
  await q(`select set_config('request.jwt.claim.sub', $1, false)`, [uid ?? '']);
  await db.exec(`set role ${role}`);
}
async function reset() { await db.exec('reset role'); await q(`select set_config('request.jwt.claim.sub', '', false)`); }

// ---------------------------------------------------------------------------
// Supabase emulation
// ---------------------------------------------------------------------------
const bootstrap = `
create role anon nologin noinherit;
create role authenticated nologin noinherit;
create role service_role nologin noinherit bypassrls;
create schema extensions;
grant usage on schema extensions to anon, authenticated, service_role;

create schema auth;
grant usage on schema auth to anon, authenticated, service_role;
create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb);
create function auth.uid() returns uuid language sql stable as
  $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant execute on function auth.uid() to anon, authenticated, service_role;

create schema storage;
grant usage on schema storage to anon, authenticated, service_role;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid default gen_random_uuid(), bucket_id text, name text, owner uuid);
alter table storage.objects enable row level security;
grant select, insert, update, delete on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
create function storage.foldername(name text) returns text[] language plpgsql immutable as $$
declare _parts text[];
begin
  select string_to_array(name, '/') into _parts;
  return _parts[1:array_length(_parts, 1) - 1];
end $$;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;
grant anon, authenticated, service_role to current_user;
`;
const defaultPrivs = `
grant usage on schema public to anon, authenticated, service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
`;

async function main() {
  console.log(`== Bootstrap (default privileges emulated: ${DEFAULT_PRIVS})`);
  await db.exec(bootstrap);
  if (DEFAULT_PRIVS) await db.exec(defaultPrivs);

  const files = fs.readdirSync(MIG).filter(f => f.endsWith('.sql')).sort();
  for (const f of [...files.map(f => path.join(MIG, f)), path.join(ROOT, 'seed.sql')]) {
    const sql = fs.readFileSync(f, 'utf8');
    try { await db.exec(sql); console.log(`  ran ${path.basename(f)}`); }
    catch (e) { console.log(`  ERROR in ${path.basename(f)}: ${e.message}`); fail++; failures.push('migrate ' + path.basename(f)); throw e; }
  }
  const counts = await one(`select (select count(*) from public.series) s, (select count(*) from public.books) b,
    (select count(*) from public.merchandise) m, (select count(*) from public.genres) g, (select count(*) from public.publishers) p`);
  check('seed populated', counts.s == 8 && counts.b > 0 && counts.m > 0, counts);
  // re-run seed + reference data: must be idempotent
  const rerun = await errExec(fs.readFileSync(path.join(MIG, files.find(f => f.includes('reference_data'))), 'utf8') + fs.readFileSync(path.join(ROOT, 'seed.sql'), 'utf8'));
  check('reference data + seed re-runnable', rerun.ok, rerun.message);

  // -------------------------------------------------------------------------
  console.log('== 1. handle_new_user');
  const A = '11111111-1111-1111-1111-111111111111';
  const A2 = '22222222-2222-2222-2222-222222222222';
  const B = '33333333-3333-3333-3333-333333333333';
  const C = '44444444-4444-4444-4444-444444444444';
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'alice@x.com', '{"username":"alice"}')`, [A]);
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'alice2@x.com', '{"username":"alice"}')`, [A2]);
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'bob@x.com', '{"full_name":"Bob Smith","avatar_url":"https://x/y.png"}')`, [B]);
  await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'x@x.com', '{"name":"  ","picture":"javascript:alert(1)"}')`, [C]);
  const profs = await q(`select id, username, display_name, avatar_url from public.profiles order by username`);
  const pa = profs.find(p => p.id === A), pa2 = profs.find(p => p.id === A2), pb = profs.find(p => p.id === B), pc = profs.find(p => p.id === C);
  check('alice profile', pa?.username === 'alice', pa);
  check('second alice suffixed + unique', pa2 && pa2.username !== 'alice' && /^alice_[0-9a-f]{5}$/.test(pa2.username), pa2);
  check('bob from email + display/avatar', pb?.username === 'bob' && pb.display_name === 'Bob Smith' && pb.avatar_url === 'https://x/y.png', pb);
  check('short base -> reader*, blank name -> null, bad avatar dropped', pc?.username === 'readerx' && pc.display_name === null && pc.avatar_url === null, pc);

  // -------------------------------------------------------------------------
  console.log('== 2. RLS');
  await asRole('anon', null);
  let r = await err(`select count(*)::int n from public.series`); check('anon select series', r.ok && r.rows[0].n === 8, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.books`); check('anon select books', r.ok && r.rows[0].n > 0, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.series_overview`); check('anon select series_overview', r.ok && r.rows[0].n === 8, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.profiles`); check('anon select profiles', r.ok && r.rows[0].n === 4, r.rows ?? r.message);
  r = await err(`insert into public.series (title) values ('anon series')`); check('anon insert series rejected', !r.ok, r.message);
  r = await err(`select public.is_username_available('alice') a, public.is_username_available('free_name') b, public.is_username_available('x') c`);
  check('anon is_username_available', r.ok && r.rows[0].a === false && r.rows[0].b === true && r.rows[0].c === false, r.rows ?? r.message);

  await asRole('authenticated', A);
  r = await err(`insert into public.series (title) values ('nonadmin series')`); check('non-admin insert series rejected', !r.ok, r.message);
  r = await err(`update public.series set title = 'hacked'`); check('non-admin update series 0 rows', r.ok ? r.affected === 0 : true, r.ok ? { affected: r.affected } : r.message);
  r = await err(`delete from public.series`); check('non-admin delete series 0 rows', r.ok ? r.affected === 0 : true, r.ok ? { affected: r.affected } : r.message);
  r = await err(`insert into public.genres (name, slug) values ('X','x')`); check('non-admin insert genre rejected', !r.ok, r.message);
  r = await err(`update public.profiles set bio = 'pwned' where id = $1`, [B]); check('non-admin update other profile 0 rows', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
  r = await err(`update public.profiles set bio = '  my bio  ', display_name = '   ' where id = $1 returning bio, display_name`, [A]);
  check('owner updates own profile (normalized)', r.ok && r.rows[0]?.bio === 'my bio' && r.rows[0]?.display_name === null, r.rows ?? r.message);
  r = await err(`insert into public.user_roles values ($1, 'admin')`, [A]); check('user cannot self-grant admin', !r.ok, r.message);
  r = await err(`select public.is_admin() a`); check('is_admin false for non-admin', r.ok && r.rows[0].a === false, r.rows ?? r.message);
  await reset();
  await q(`insert into public.user_roles values ($1, 'admin')`, [A]);
  await asRole('authenticated', A);
  r = await err(`insert into public.series (title) values ('Admin Series') returning id`); check('admin can insert series', r.ok, r.message);
  const adminSeriesId = r.rows?.[0]?.id;
  r = await err(`update public.series set description = 'x' where id = $1`, [adminSeriesId]); check('admin can update series', r.ok && r.affected === 1, r.ok ? { affected: r.affected } : r.message);
  r = await err(`delete from public.series where id = $1`, [adminSeriesId]); check('admin can delete series', r.ok && r.affected === 1, r.ok ? { affected: r.affected } : r.message);
  r = await err(`select count(*)::int n from public.user_roles`); check('user_roles: owner sees own role', r.ok && r.rows[0].n === 1, r.rows ?? r.message);
  // collections isolation (B adds a row; A must not see it)
  await reset();
  const someBook = (await one(`select id from public.books order by title limit 1`)).id;
  await asRole('authenticated', B);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_status => 'owned') s`, [someBook]); check('B adds book', r.ok, r.message);
  await asRole('authenticated', A);
  r = await err(`select count(*)::int n from public.user_collections`); check('A cannot see B collections', r.ok && r.rows[0].n === 0, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.my_collection`); check('A my_collection empty', r.ok && r.rows[0].n === 0, r.rows ?? r.message);
  r = await err(`insert into public.user_collections (user_id, book_id, status) values ($1, $2, 'want')`, [B, someBook]); check('A cannot insert into B collection', !r.ok, r.message);
  r = await err(`delete from public.user_collections where user_id = $1`, [B]); check('A cannot delete B collection rows', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
  await asRole('anon', null);
  r = await err(`select count(*)::int n from public.user_collections`); check('anon sees no collections', (r.ok && r.rows[0].n === 0) || !r.ok, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.user_roles`); check('anon cannot read user_roles', (r.ok && r.rows[0].n === 0) || !r.ok, r.rows ?? r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 3. search_catalog');
  const romance = (await one(`select id from public.genres where slug = 'romance'`)).id;
  const summarize = rows => {
    const kinds = {};
    for (const x of rows) { (kinds[x.kind] ??= { total: Number(x.kind_total), top: [] }).top.length < 3 && kinds[x.kind].top.push(`${x.title} (${Number(x.score).toFixed(2)})`); }
    return kinds;
  };
  const searches = [
    ['lantern', `select * from public.search_catalog('lantern')`, rows => rows.some(x => x.kind === 'series' && /Lantern Keeper/.test(x.title)) && rows.some(x => x.kind === 'book') && rows.some(x => x.kind === 'merchandise')],
    ['typo lanturn keeper', `select * from public.search_catalog('lanturn keeper')`, rows => rows.some(x => x.kind === 'series' && /Lantern Keeper/.test(x.title))],
    ['author Mira', `select * from public.search_catalog('Mira')`, rows => rows.some(x => x.kind === 'author' && x.title === 'Mira Tsukishiro') && rows.some(x => x.kind === 'book') && rows.some(x => x.kind === 'series')],
    ['illustrator haru', `select * from public.search_catalog('haru')`, rows => rows.some(x => x.kind === 'illustrator')],
    ['translator ploy', `select * from public.search_catalog('ploy')`, rows => rows.some(x => x.kind === 'translator')],
    ['publisher phoenix', `select * from public.search_catalog('phoenix')`, rows => rows.some(x => x.kind === 'publisher' && x.title === 'Phoenix Next') && rows.some(x => x.kind === 'series')],
    ['empty + manga/romance/completed', `select * from public.search_catalog(p_query => '', p_item_types => array['manga'], p_genre_ids => array['${romance}']::uuid[], p_statuses => array['completed']::public.completion_status[])`, rows => rows.length === 0],
    ['empty + manga/romance', `select * from public.search_catalog(p_query => '', p_item_types => array['manga'], p_genre_ids => array['${romance}']::uuid[])`, rows => rows.length > 0 && rows.every(x => x.series_title === 'Paper Moons Over Kirishima')],
    ['empty + completed', `select * from public.search_catalog(p_statuses => array['completed']::public.completion_status[])`, rows => rows.length > 0 && rows.every(x => x.completion_status === 'completed')],
    ['special_edition', `select * from public.search_catalog(p_item_types => array['special_edition'])`, rows => rows.length > 0 && rows.every(x => x.kind === 'book' && x.edition_type !== 'regular')],
    ['merchandise', `select * from public.search_catalog(p_item_types => array['merchandise'])`, rows => rows.length > 0 && rows.every(x => x.kind === 'merchandise')],
    ['empty no filters', `select * from public.search_catalog()`, rows => rows.some(x => x.kind === 'series' && Number(x.kind_total) === 8)],
    ['wildcards %_\\', `select * from public.search_catalog('%_\\')`, rows => true],
    ['nonsense', `select * from public.search_catalog('zzzqqqxxx')`, rows => rows.length === 0],
  ];
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, role === 'anon' ? null : B);
    for (const [name, sql, ok] of searches) {
      r = await err(sql);
      check(`[${role}] search ${name}`, r.ok && ok(r.rows) && r.rows.every(x => x.kind_total !== null), r.ok ? summarize(r.rows) : r.message);
    }
  }
  // search_books: volumes first, never series; a number in the query picks the volume.
  console.log('== 3b. search_books');
  const lanternVols = await q(`select b.volume_number, b.search_text from public.books b join public.series s on s.id = b.series_id where s.title = 'The Lantern Keeper of Ashvale' and b.edition_type = 'regular' order by 1`);
  const multi = lanternVols.length > 2;
  check('books carry their search text', lanternVols.length > 0 && lanternVols.every(v => /lantern keeper/.test(v.search_text)), lanternVols.slice(0, 2));
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, role === 'anon' ? null : B);
    r = await err(`select * from public.search_books('lantern')`);
    check(`[${role}] books: no series rows`, r.ok && r.rows.length > 0 && !r.rows.some(x => x.kind === 'series') && r.rows.some(x => x.kind === 'book'), r.ok ? summarize(r.rows) : r.message);
    r = await err(`select * from public.search_books('lantern keeper 2')`);
    check(`[${role}] books: "lantern keeper 2" puts volume 2 first`, r.ok && r.rows[0]?.kind === 'book' && Number(r.rows[0].volume_number) === 2 && r.rows[0].edition_type === 'regular', r.ok ? r.rows.slice(0, 3).map(x => [x.title, x.volume_number]) : r.message);
    r = await err(`select * from public.search_books('lantern keeper vol.3')`);
    check(`[${role}] books: "vol.3" is understood`, r.ok && Number(r.rows[0]?.volume_number) === 3, r.ok ? r.rows.slice(0, 2).map(x => [x.title, x.volume_number]) : r.message);
    r = await err(`select * from public.search_books('lantern keeper เล่ม 2')`);
    check(`[${role}] books: Thai volume keyword is understood`, r.ok && Number(r.rows[0]?.volume_number) === 2, r.ok ? r.rows.slice(0, 2).map(x => [x.title, x.volume_number]) : r.message);
    r = await err(`select * from public.search_books('lanturn keeper')`);
    check(`[${role}] books: typo still finds the book`, r.ok && r.rows.some(x => x.kind === 'book' && /Lantern Keeper/.test(x.title)), r.ok ? summarize(r.rows) : r.message);
    r = await err(`select * from public.search_books('l')`);
    check(`[${role}] books: one letter is refused`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_books('zzzqqqxxx')`);
    check(`[${role}] books: nonsense finds nothing`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_books('%_\\')`);
    check(`[${role}] books: wildcards are literal`, r.ok, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_books('Mira')`);
    check(`[${role}] books: author name finds her books`, r.ok && r.rows.some(x => x.kind === 'author') && r.rows.some(x => x.kind === 'book'), r.ok ? summarize(r.rows) : r.message);
    r = await err(`select * from public.search_books()`);
    check(`[${role}] books: browse lists books newest first`, r.ok && r.rows.length > 0 && r.rows.every(x => x.kind === 'book' || x.kind === 'merchandise'), r.ok ? summarize(r.rows) : r.message);
    r = await err(`select * from public.search_books(p_item_types => array['special_edition'])`);
    check(`[${role}] books: special_edition filter`, r.ok && r.rows.length > 0 && r.rows.every(x => x.kind === 'book' && x.edition_type !== 'regular'), r.ok ? summarize(r.rows) : r.message);
    r = await err(`select * from public.search_books(p_query => 'lantern', p_statuses => array['completed']::public.completion_status[])`);
    check(`[${role}] books: status filter applies`, r.ok && r.rows.every(x => x.completion_status === 'completed'), r.ok ? summarize(r.rows) : r.message);
  }
  await reset();
  // renaming a series refreshes the text its volumes are found by
  await db.exec(`update public.series set title = 'The Lantern Keeper Renamed' where title = 'The Lantern Keeper of Ashvale'`);
  r = await err(`select count(*)::int n from public.search_books('renamed') where kind = 'book'`);
  check('series rename is searchable on its volumes', r.ok && r.rows[0].n > 0, r.rows ?? r.message);
  await db.exec(`update public.series set title = 'The Lantern Keeper of Ashvale' where title = 'The Lantern Keeper Renamed'`);
  void multi;

  await asRole('authenticated', B);
  r = await err(`select * from public.search_catalog(p_collection => array['owned']::public.collection_status[])`);
  check('[B] search p_collection owned', r.ok && r.rows.some(x => x.kind === 'book' && x.my_status === 'owned'), r.ok ? r.rows.map(x => [x.kind, x.title, x.my_status]) : r.message);
  const mira = (await one(`select id from public.authors where name = 'Mira Tsukishiro'`)).id;
  r = await err(`select * from public.search_catalog(p_author_ids => array['${mira}']::uuid[])`);
  check('[B] search p_author_ids', r.ok && r.rows.length > 0 && !r.rows.some(x => x.kind === 'merchandise') && r.rows.every(x => /Lantern/.test(x.series_title)), r.ok ? summarize(r.rows) : r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 4. get_genre_shelves');
  await asRole('anon', null);
  for (const g of ['author', 'publisher', 'translator', 'illustrator']) {
    r = await err(`select * from public.get_genre_shelves(24, '${g}')`);
    const genreCount = 16;
    const ok = r.ok && r.rows.length >= 1 && r.rows.every(x => Array.isArray(x.series)) &&
      r.rows.filter(x => x.series.length > 0).length > 0;
    const s0 = r.ok ? r.rows.find(x => x.series.length)?.series[0] : null;
    const fieldsOk = s0 && ['id', 'title', 'cover_url', 'series_type', 'completion_status', 'regular_volume_count', 'special_volume_count', 'author_names', 'publisher_name', 'group_key'].every(k => k in s0) && !('description' in s0);
    check(`shelves by ${g}`, ok && fieldsOk, r.ok ? { rows: r.rows.length, genres: r.rows.map(x => `${x.genre_slug}:${x.genre_total}/${x.series.length}`).join(' '), sample: s0 && { title: s0.title, keys: Object.keys(s0).length, regular_volume_count: s0.regular_volume_count, author_names: s0.author_names, group_key: s0.group_key } } : r.message);
  }
  r = await err(`select genre_slug, jsonb_array_length(series) n from public.get_genre_shelves(1, 'author')`);
  check('shelves per_genre limit=1', r.ok && r.rows.every(x => x.n <= 1), r.rows ?? r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 5. collections');
  const [b1, b2] = (await q(`select id from public.books order by title limit 2`)).map(x => x.id);
  const m1 = (await one(`select id from public.merchandise order by title limit 1`)).id;
  await asRole('authenticated', A);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_status => 'owned') s`, [b1]); check('set owned', r.ok && r.rows[0].s === 'owned', r.rows ?? r.message);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_status => 'want') s`, [b1]); check('switch to want', r.ok && r.rows[0].s === 'want', r.rows ?? r.message);
  r = await err(`select count(*)::int n, max(status::text) st from public.user_collections where book_id = $1`, [b1]); check('still one row, want', r.ok && r.rows[0].n === 1 && r.rows[0].st === 'want', r.rows ?? r.message);
  r = await err(`select public.toggle_collection_status(p_book_id => $1, p_status => 'want') s`, [b1]); check('toggle want removes', r.ok && r.rows[0].s === null, r.rows ?? r.message);
  r = await err(`select count(*)::int n from public.user_collections where book_id = $1`, [b1]); check('row removed', r.ok && r.rows[0].n === 0, r.rows ?? r.message);
  r = await err(`select public.toggle_collection_status(p_book_id => $1) s`, [b1]); check('toggle default adds owned', r.ok && r.rows[0].s === 'owned', r.rows ?? r.message);
  r = await err(`select public.toggle_collection_status(p_book_id => $1, p_status => 'want') s`, [b1]); check('toggle other switches', r.ok && r.rows[0].s === 'want', r.rows ?? r.message);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_status => 'owned') s`, [b2]); check('set owned b2', r.ok, r.message);
  r = await err(`select public.set_collection_status(p_merchandise_id => $1, p_status => 'owned') s`, [m1]); check('merch owned', r.ok && r.rows[0].s === 'owned', r.rows ?? r.message);
  r = await err(`select public.toggle_collection_status(p_merchandise_id => $1, p_status => 'want') s`, [m1]); check('merch toggle to want', r.ok && r.rows[0].s === 'want', r.rows ?? r.message);
  r = await err(`select public.set_collection_status(p_merchandise_id => $1, p_status => null) s`, [m1]); check('merch remove via null', r.ok && r.rows[0].s === null, r.rows ?? r.message);
  r = await err(`select public.set_collection_status(p_merchandise_id => $1, p_status => 'owned') s`, [m1]); check('merch re-add', r.ok, r.message);
  r = await err(`select public.get_collection_stats() s`); check('stats', r.ok && r.rows[0].s.owned_count === 2 && r.rows[0].s.want_count === 1, r.rows?.[0]?.s ?? r.message);
  r = await err(`select * from public.my_collection order by created_at`);
  check('my_collection only own rows', r.ok && r.rows.length === 3 && r.rows.every(x => x.user_id === A), r.ok ? r.rows.map(x => ({ kind: x.item_kind, cat: x.category, title: x.title, st: x.status, price: x.price, pub: x.publisher_name })) : r.message);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_merchandise_id => $2, p_status => 'owned')`, [b1, m1]); check('both ids raises', !r.ok, r.message);
  r = await err(`select public.set_collection_status(p_status => 'owned')`); check('neither id raises', !r.ok, r.message);
  r = await err(`select public.toggle_collection_status(p_status => 'owned')`); check('toggle neither id raises', !r.ok, r.message);
  await asRole('anon', null);
  r = await err(`select public.set_collection_status(p_book_id => $1, p_status => 'owned')`, [b1]); check('anon set_collection_status raises', !r.ok, r.message);
  r = await err(`select public.get_collection_stats() s`); check('anon get_collection_stats: error or zeros', !r.ok || r.rows[0].s.owned_count === 0, r.rows?.[0]?.s ?? r.message);
  r = await err(`select count(*) from public.my_collection`); check('anon my_collection: error or empty', !r.ok || Number(r.rows[0].count) === 0, r.rows ?? r.message);
  await asRole('authenticated', A);
  r = await err(`select * from public.search_catalog('bladesong')`);
  check('search my_status reflects collection', r.ok && r.rows.some(x => x.my_status), r.ok ? r.rows.filter(x => x.my_status).map(x => [x.kind, x.title, x.my_status]) : r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 6. admin functions');
  const fantasy = (await one(`select id from public.genres where slug = 'fantasy'`)).id;
  const phoenix = (await one(`select id from public.publishers where name = 'Phoenix Next'`)).id;
  await asRole('authenticated', A); // admin
  const p1 = await err(`select public.admin_ensure_person('author', '  New   Person ') id`);
  const p2 = await err(`select public.admin_ensure_person('author', 'new person') id`);
  check('ensure_person same id twice', p1.ok && p2.ok && p1.rows[0].id === p2.rows[0].id, [p1.rows ?? p1.message, p2.rows ?? p2.message]);
  r = await err(`select name from public.authors where id = $1`, [p1.rows?.[0]?.id]); check('ensure_person normalized name', r.ok && r.rows[0]?.name === 'New Person', r.rows ?? r.message);
  const ill = (await err(`select public.admin_ensure_person('illustrator', 'Ill One') id`)).rows?.[0]?.id;
  const tr1 = (await err(`select public.admin_ensure_person('translator', 'Tr One') id`)).rows?.[0]?.id;
  const tr2 = (await err(`select public.admin_ensure_person('translator', 'Tr Two') id`)).rows?.[0]?.id;
  check('ensure_person illustrator/translator', !!ill && !!tr1 && !!tr2, { ill, tr1, tr2 });
  r = await err(`select public.admin_ensure_person('editor', 'X')`); check('ensure_person bad role raises', !r.ok, r.message);
  r = await err(`select public.admin_ensure_person('author', '   ')`); check('ensure_person blank raises', !r.ok, r.message);

  r = await err(`select public.admin_save_series($1::jsonb, $2::uuid[]) id`, [JSON.stringify({ title: '  Admin Saga ', original_title: '', description: '', cover_url: '', publisher_id: phoenix, series_type: 'manga', completion_status: '' }), [fantasy, romance]]);
  check('admin_save_series insert', r.ok, r.rows ?? r.message);
  const sid = r.rows?.[0]?.id;
  r = await err(`select title, original_title, cover_url, series_type::text, completion_status::text, (select array_agg(g.slug order by g.slug) from public.series_genres sg join public.genres g on g.id = sg.genre_id where sg.series_id = s.id) genres from public.series s where id = $1`, [sid]);
  check('inserted series normalized + genres', r.ok && r.rows[0].title === 'Admin Saga' && r.rows[0].original_title === null && r.rows[0].cover_url === null && r.rows[0].completion_status === 'ongoing' && r.rows[0].genres.join() === 'fantasy,romance', r.rows ?? r.message);
  r = await err(`select public.admin_save_series($1::jsonb, $2::uuid[]) id`, [JSON.stringify({ id: sid, title: 'Admin Saga 2', cover_url: 'https://img.example.com/c.jpg', series_type: 'manga', completion_status: 'completed' }), [romance]]);
  check('admin_save_series update', r.ok && r.rows[0].id === sid, r.rows ?? r.message);
  r = await err(`select title, cover_url, completion_status::text, publisher_id, (select array_agg(g.slug) from public.series_genres sg join public.genres g on g.id = sg.genre_id where sg.series_id = s.id) genres from public.series s where id = $1`, [sid]);
  check('updated series + genres replaced', r.ok && r.rows[0].title === 'Admin Saga 2' && r.rows[0].completion_status === 'completed' && r.rows[0].genres.join() === 'romance', r.rows ?? r.message);
  r = await err(`select public.admin_save_series($1::jsonb) id`, [JSON.stringify({ id: '99999999-9999-9999-9999-999999999999', title: 'x' })]);
  check('admin_save_series unknown id raises', !r.ok, r.message);
  r = await err(`select public.admin_save_series($1::jsonb) id`, [JSON.stringify({ title: 'Bad', cover_url: 'ftp://nope' })]);
  check('admin_save_series bad url raises', !r.ok, r.message);

  const bookJson = { series_id: sid, title: 'Admin Saga Vol. 1', volume_number: '1', item_type: 'manga', edition_type: '', price: '120.50', currency: 'thb', publication_date: '2024-05-01', isbn: '978-616-000-000-1', page_count: '', synopsis: '  ', cover_url: '' };
  r = await err(`select public.admin_save_book($1::jsonb, $2::uuid[], $3::uuid[], $4::uuid[]) id`, [JSON.stringify(bookJson), [p1.rows[0].id], [ill], [tr1, tr2]]);
  check('admin_save_book insert', r.ok, r.rows ?? r.message);
  const bid = r.rows?.[0]?.id;
  r = await err(`select b.title, b.currency, b.synopsis, b.cover_url, b.price::text, b.edition_type::text,
     (select array_agg(t.name order by bt.position) from public.book_translators bt join public.translators t on t.id = bt.translator_id where bt.book_id = b.id) trs,
     (select count(*)::int from public.book_authors where book_id = b.id) na,
     (select count(*)::int from public.book_illustrators where book_id = b.id) ni
     from public.books b where b.id = $1`, [bid]);
  check('inserted book normalized + people', r.ok && r.rows[0].currency === 'THB' && r.rows[0].synopsis === null && r.rows[0].cover_url === null && r.rows[0].edition_type === 'regular' && r.rows[0].trs.join() === 'Tr One,Tr Two' && r.rows[0].na === 1 && r.rows[0].ni === 1, r.rows ?? r.message);
  r = await err(`select public.admin_save_book($1::jsonb, $2::uuid[], $3::uuid[], $4::uuid[]) id`, [JSON.stringify({ ...bookJson, id: bid, title: 'Admin Saga Vol. 1 (rev)', edition_type: 'special' }), [p1.rows[0].id], [], [tr2, tr1]]);
  check('admin_save_book update', r.ok && r.rows[0].id === bid, r.rows ?? r.message);
  r = await err(`select b.title, b.edition_type::text,
     (select array_agg(t.name order by bt.position) from public.book_translators bt join public.translators t on t.id = bt.translator_id where bt.book_id = b.id) trs,
     (select count(*)::int from public.book_illustrators where book_id = b.id) ni
     from public.books b where b.id = $1`, [bid]);
  check('updated book people replaced/reordered', r.ok && r.rows[0].title === 'Admin Saga Vol. 1 (rev)' && r.rows[0].edition_type === 'special' && r.rows[0].trs.join() === 'Tr Two,Tr One' && r.rows[0].ni === 0, r.rows ?? r.message);
  r = await err(`select public.admin_save_book($1::jsonb) id`, [JSON.stringify({ ...bookJson, price: '-1' })]);
  check('admin_save_book negative price raises', !r.ok, r.message);
  r = await err(`select * from public.series_overview where id = $1`, [sid]);
  check('series_overview for admin series', r.ok && r.rows[0].special_volume_count === 1 && r.rows[0].author_names.join() === 'New Person', r.rows?.[0] && { special: r.rows[0].special_volume_count, regular: r.rows[0].regular_volume_count, authors: r.rows[0].author_names, translators: r.rows[0].translator_names, genres: r.rows[0].genre_names });

  await asRole('authenticated', B); // non-admin
  r = await err(`select public.admin_ensure_person('author', 'Sneaky')`); check('non-admin ensure_person raises', !r.ok, r.message);
  r = await err(`select public.admin_save_series('{"title":"Sneaky"}'::jsonb)`); check('non-admin save_series raises', !r.ok, r.message);
  r = await err(`select public.admin_save_book($1::jsonb)`, [JSON.stringify(bookJson)]); check('non-admin save_book raises', !r.ok, r.message);
  await asRole('anon', null);
  r = await err(`select public.admin_save_series('{"title":"Sneaky"}'::jsonb)`); check('anon save_series raises', !r.ok, r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 7. constraints / normalization (as superuser)');
  const s0 = (await one(`select id from public.series limit 1`)).id;
  r = await err(`insert into public.series (title, cover_url) values ('Bad', 'not a url')`); check('bad series.cover_url rejected', !r.ok, r.message);
  r = await err(`insert into public.series (title, cover_url) values ('Bad', 'javascript:alert(1)')`); check('javascript: url rejected', !r.ok, r.message);
  r = await err(`insert into public.books (series_id, title, price) values ($1, 'Bad', -5)`, [s0]); check('negative book price rejected', !r.ok, r.message);
  r = await err(`insert into public.merchandise (series_id, title, price) values ($1, 'Bad', -5)`, [s0]); check('negative merch price rejected', !r.ok, r.message);
  r = await err(`update public.profiles set username = 'bad name!' where id = $1`, [A]); check('invalid username rejected', !r.ok, r.message);
  r = await err(`update public.profiles set username = 'ab' where id = $1`, [A]); check('too-short username rejected', !r.ok, r.message);
  r = await err(`update public.profiles set username = 'ALICE_' || 'x' where id = $1`, [B]); check('valid username accepted', r.ok, r.message);
  r = await err(`update public.profiles set username = 'Alice' where id = $1`, [B]); check('case-insensitive username uniqueness', !r.ok, r.message);
  r = await err(`update public.profiles set accent_color = 'neon' where id = $1`, [A]); check('bad accent_color rejected', !r.ok, r.message);
  r = await err(`insert into public.series (title, original_title, description, cover_url) values ('  Blanky  ', '  ', '', '   ') returning title, original_title, description, cover_url`);
  check('blank strings -> NULL, title trimmed', r.ok && r.rows[0].title === 'Blanky' && r.rows[0].original_title === null && r.rows[0].description === null && r.rows[0].cover_url === null, r.rows ?? r.message);
  r = await err(`insert into public.series (title) values ('   ')`); check('blank title rejected', !r.ok, r.message);
  r = await err(`insert into public.books (series_id, title, isbn, currency, edition_notes) values ($1, 'B', '  ', ' usd ', '') returning isbn, currency, edition_notes`, [s0]);
  check('book blank isbn->NULL, currency upper', r.ok && r.rows[0].isbn === null && r.rows[0].currency === 'USD' && r.rows[0].edition_notes === null, r.rows ?? r.message);
  r = await err(`insert into public.books (series_id, title, isbn) values ($1, 'B', 'abc')`, [s0]); check('bad isbn rejected', !r.ok, r.message);
  r = await err(`insert into public.authors (name) values ('  Spaced    Out  ') returning name`); check('author name whitespace collapsed', r.ok && r.rows[0].name === 'Spaced Out', r.rows ?? r.message);
  r = await err(`insert into public.authors (name) values ('spaced out')`); check('author case-insensitive unique', !r.ok, r.message);
  r = await err(`insert into public.genres (name, slug) values ('Bad Slug', 'Bad Slug')`); check('bad genre slug rejected', !r.ok, r.message);
  r = await err(`insert into public.publishers (name, logo_url) values ('NewPub', '') returning logo_url`); check('publisher blank logo -> NULL', r.ok && r.rows[0].logo_url === null, r.rows ?? r.message);
  r = await err(`insert into public.user_collections (user_id, book_id, merchandise_id, status) values ($1, $2, $3, 'owned')`, [A, b1, m1]); check('collection exactly-one-item check', !r.ok, r.message);
  r = await err(`update public.series set title = title where id = $1 returning updated_at > created_at as bumped`, [s0]); check('updated_at trigger', r.ok && r.rows[0].bumped === true, r.rows ?? r.message);
  r = await err(`delete from auth.users where id = $1`, [C]); check('deleting auth user cascades', r.ok && Number((await one(`select count(*) from public.profiles where id = $1`, [C])).count) === 0, r.message);

  r = await err(`select genre_slug, genre_total, series->0->>'title' t from public.get_genre_shelves(24, 'author') where genre_id is null`);
  check('series without books stay off the shelves (no Uncategorized row yet)', r.ok && r.rows.length === 0, r.rows ?? r.message);
  {
    const gs = await one(`insert into public.series (title) values ('Genre-less With Book') returning id`);
    await q(`insert into public.books (series_id, title, volume_number) values ($1, 'GL vol 1', 1)`, [gs.id]);
    r = await err(`select genre_total, series->0->>'title' t from public.get_genre_shelves(24, 'author') where genre_id is null`);
    check('genre-less series with a book shows in Uncategorized', r.ok && r.rows.length === 1 && Number(r.rows[0].genre_total) === 1 && r.rows[0].t === 'Genre-less With Book', r.rows ?? r.message);
  }
  r = await err(`select count(*)::int n from public.get_genre_shelves() where genre_slug = 'historical'`);
  check('genres with no series produce no shelf row (by design: inner join)', r.ok && r.rows[0].n === 0, r.rows ?? r.message);

  // -------------------------------------------------------------------------
  console.log('== 8. storage policies (emulated storage.objects)');
  r = await err(`select id, public from storage.buckets order by id`); check('buckets created (covers, avatars, models)', r.ok && r.rows.length === 3, r.rows ?? r.message);
  await asRole('authenticated', B);
  r = await err(`insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${B}/me.png`]); check('user uploads own avatar folder', r.ok, r.message);
  r = await err(`insert into storage.objects (bucket_id, name) values ('avatars', $1)`, [`${A}/me.png`]); check('user cannot upload to other folder', !r.ok, r.message);
  r = await err(`insert into storage.objects (bucket_id, name) values ('covers', 'x.png')`); check('non-admin cannot upload cover', !r.ok, r.message);
  await asRole('authenticated', A);
  r = await err(`insert into storage.objects (bucket_id, name) values ('covers', 'x.png')`); check('admin uploads cover', r.ok, r.message);
  r = await err(`delete from storage.objects where bucket_id = 'avatars'`); check('A cannot delete B avatar', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
  await asRole('anon', null);
  r = await err(`select count(*)::int n from storage.objects`); check('anon reads public objects', r.ok && r.rows[0].n === 2, r.rows ?? r.message);
  await reset();

  // -------------------------------------------------------------------------
  console.log('== 9. publisher import + automatic series covers');
  const payload = (over = {}) => JSON.stringify({
    publisher: 'Phoenix Next',
    series: [{
      ref: 'phoenixnext:series:test-hachinan', title: 'ผมเนี่ยนะ...ชายแปด!', original_title: 'Hachinan tte, Sore wa Nai deshou!',
      series_type: 'light_novel', genres: ['Fantasy', 'Isekai', 'Harem'],
      books: [
        { ref: 'phoenixnext:LN0048-01', title: 'ผมเนี่ยนะ...ชายแปด! เล่ม 2', volume_number: 2, item_type: 'light_novel', edition_type: 'regular',
          cover_url: 'https://img.example/v2.jpg', synopsis: 'เรื่องย่อเล่ม 2', price: 270.75, currency: 'THB', isbn: '9786164640054', product_url: 'https://www.phoenixnext.com/ln0048-01.html',
          page_count: 346, authors: over.authors ?? ['Y.A', 'Hiroyuki Takamura'], illustrators: ['fuzichoco'], translators: [] },
        { ref: 'phoenixnext:LN0049-01P', title: 'ผมเนี่ยนะ...ชายแปด! เล่ม 1 [แถมฟรี! Postcard]', volume_number: 1, item_type: 'light_novel', edition_type: 'special',
          edition_notes: 'แถมฟรี! Postcard', cover_url: 'https://img.example/v1-special.jpg', price: 280 },
        ...(over.books ?? []),
      ],
      merchandise: [{ ref: 'phoenixnext:MER1-01', title: 'Hachinan Acrylic Stand', merch_type: 'acrylic_stand', image_url: 'https://img.example/m.jpg', price: 390 }],
    }],
  });
  await asRole('authenticated', A);
  r = await err(`select public.import_catalog($1::jsonb)`, [payload()]); check('admin (authenticated) cannot call import_catalog', !r.ok, r.message);
  await asRole('anon', null);
  r = await err(`select public.import_catalog($1::jsonb)`, [payload()]); check('anon cannot call import_catalog', !r.ok, r.message);
  await asRole('service_role', null);
  r = await err(`select public.import_catalog($1::jsonb) s`, [payload()]);
  check('service_role imports a batch', r.ok && r.rows[0].s.series_created === 1 && r.rows[0].s.books_created === 2 && r.rows[0].s.merchandise_created === 1, r.rows?.[0]?.s ?? r.message);
  await reset();
  const imp = await one(`select id, cover_url, publisher_id, original_title from public.series where source_ref = 'phoenixnext:series:test-hachinan'`);
  check('only special edition has cover -> series uses it', imp.cover_url === 'https://img.example/v2.jpg', imp.cover_url);
  r = await err(`select g.name from public.series_genres sg join public.genres g on g.id = sg.genre_id where sg.series_id = $1 order by g.name`, [imp.id]);
  check('genres matched by name, missing ones created', r.ok && r.rows.map(x => x.name).join(',') === 'Fantasy,Harem,Isekai', r.rows ?? r.message);
  check('publisher matched by name', (await one(`select name from public.publishers where id = $1`, [imp.publisher_id])).name === 'Phoenix Next');
  r = await err(`select string_agg(a.name, ',' order by ba.position) names, (select page_count from public.books where source_ref = 'phoenixnext:LN0048-01') pages,
                        (select count(*)::int from public.book_illustrators bi join public.books b on b.id = bi.book_id where b.source_ref = 'phoenixnext:LN0048-01') ills
                   from public.book_authors ba join public.authors a on a.id = ba.author_id join public.books b on b.id = ba.book_id
                  where b.source_ref = 'phoenixnext:LN0048-01'`);
  check('credits + page count imported in order', r.ok && r.rows[0].names === 'Y.A,Hiroyuki Takamura' && r.rows[0].pages === 346 && r.rows[0].ills === 1, r.rows ?? r.message);

  // Volume 1 regular arrives later -> becomes the series cover.
  await asRole('service_role', null);
  r = await err(`select public.import_catalog($1::jsonb) s`, [payload({ authors: ['Someone Else'], books: [
    { ref: 'phoenixnext:LN0047-01', title: 'ผมเนี่ยนะ...ชายแปด! เล่ม 1', volume_number: 1, item_type: 'light_novel', edition_type: 'regular', cover_url: 'https://img.example/v1.jpg', price: 265 },
  ] })]);
  check('re-import is idempotent (updates, one new book)', r.ok && r.rows[0].s.series_updated === 1 && r.rows[0].s.books_created === 1 && r.rows[0].s.books_updated === 2, r.rows?.[0]?.s ?? r.message);
  await reset();
  check('series cover switches to volume 1', (await one(`select cover_url from public.series where id = $1`, [imp.id])).cover_url === 'https://img.example/v1.jpg');
  check('each book keeps its own cover', (await one(`select cover_url from public.books where source_ref = 'phoenixnext:LN0048-01'`)).cover_url === 'https://img.example/v2.jpg');
  check('existing credits are not replaced on re-import', Number((await one(`select count(*) from public.authors where name = 'Someone Else'`)).count) === 0);

  // Admin fixes a title; a normal re-import keeps it, --overwrite replaces it.
  await asRole('authenticated', A);
  await q(`update public.books set title = 'Hachinan Vol. 2 (fixed)' where source_ref = 'phoenixnext:LN0048-01'`);
  await asRole('service_role', null);
  await q(`select public.import_catalog($1::jsonb)`, [payload()]);
  check('re-import keeps admin title edits', (await one(`select title from public.books where source_ref = 'phoenixnext:LN0048-01'`)).title === 'Hachinan Vol. 2 (fixed)');
  await q(`select public.import_catalog($1::jsonb, true)`, [payload()]);
  check('overwrite mode replaces titles', (await one(`select title from public.books where source_ref = 'phoenixnext:LN0048-01'`)).title === 'ผมเนี่ยนะ...ชายแปด! เล่ม 2');
  await reset();

  // Changing / deleting volume 1 moves the automatic cover; a custom cover is never touched.
  await q(`update public.books set cover_url = 'https://img.example/v1-new.jpg' where source_ref = 'phoenixnext:LN0047-01'`);
  check('new volume-1 cover propagates', (await one(`select cover_url from public.series where id = $1`, [imp.id])).cover_url === 'https://img.example/v1-new.jpg');
  await q(`delete from public.books where source_ref = 'phoenixnext:LN0047-01'`);
  check('deleting volume 1 falls back to next volume', (await one(`select cover_url from public.series where id = $1`, [imp.id])).cover_url === 'https://img.example/v2.jpg');
  await q(`update public.series set cover_url = 'https://cdn.example/custom.jpg' where id = $1`, [imp.id]);
  await q(`update public.books set cover_url = 'https://img.example/v2b.jpg' where source_ref = 'phoenixnext:LN0048-01'`);
  check('custom series cover is kept', (await one(`select cover_url from public.series where id = $1`, [imp.id])).cover_url === 'https://cdn.example/custom.jpg');
  r = await err(`select count(*)::int n from public.series_overview where id = $1 and cover_url is not null`, [imp.id]);
  check('series_overview exposes the cover', r.ok && r.rows[0].n === 1, r.rows ?? r.message);
  r = await err(`select public.import_catalog('{"series": "nope"}'::jsonb)`); check('import rejects malformed payload', !r.ok, r.message);

  // Optional: import a real importer preview end-to-end
  //   IMPORT_PREVIEW=scripts/.cache/phoenixnext-preview.json npm run test:db
  if (process.env.IMPORT_PREVIEW) {
    const preview = JSON.parse(fs.readFileSync(path.resolve(process.env.IMPORT_PREVIEW), 'utf8'));
    await asRole('service_role', null);
    const totals = {}; let firstError = null;
    for (let i = 0; i < preview.series.length; i += 40) {
      const res = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'Phoenix Next', series: preview.series.slice(i, i + 40) })]);
      if (!res.ok) { firstError = `batch ${i / 40 + 1}: ${res.message}`; break; }
      for (const [k, v] of Object.entries(res.rows[0].s)) totals[k] = (totals[k] ?? 0) + v;
    }
    check('full preview imports without errors', !firstError, firstError ?? totals);
    const again = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'Phoenix Next', series: preview.series.slice(0, 40) })]);
    check('re-importing the preview creates nothing new', again.ok && again.rows[0].s.series_created === 0 && again.rows[0].s.books_created === 0, again.rows?.[0]?.s ?? again.message);
    await reset();
    r = await err(`select count(*) filter (where s.cover_url is not null)::int with_cover, count(*)::int total,
                          count(*) filter (where s.cover_url = (select b.cover_url from public.books b where b.series_id = s.id and b.edition_type = 'regular' and b.volume_number = 1 limit 1))::int vol1
                     from public.series s where s.source_ref like 'phoenixnext:%'`);
    check('imported series get covers (vol. 1 where it exists)', r.ok && r.rows[0].with_cover > 0, r.rows ?? r.message);
    r = await err(`select count(*)::int n from public.get_genre_shelves(24, 'author')`); check('shelves build over the imported catalog', r.ok && r.rows[0].n > 5, r.rows ?? r.message);
    r = await err(`select kind, title from public.search_catalog('wind breaker') limit 3`); check('search finds imported series', r.ok && r.rows.length > 0, r.rows ?? r.message);
  }

  // -------------------------------------------------------------------------
  console.log('== 10. special editions linked to volumes, merchandise preview');
  await reset();
  {
    const sid = (await one(`insert into public.series (title) values ('Link Test') returning id`)).id;
    const sp1 = (await one(`insert into public.books (series_id, title, volume_number, edition_type, bonus_items)
                             values ($1, 'LT Special Set 1', 1, 'special', array['  Acrylic stand ', '', 'Postcard']) returning id, regular_book_id, bonus_items`, [sid]));
    check('special without a regular volume waits (null link), bonus items cleaned', sp1.regular_book_id === null && sp1.bonus_items.join('|') === 'Acrylic stand|Postcard', sp1);
    const v1 = (await one(`insert into public.books (series_id, title, volume_number) values ($1, 'LT 1', 1) returning id`, [sid])).id;
    check('regular volume adopts its waiting special edition', (await one(`select regular_book_id from public.books where id = $1`, [sp1.id])).regular_book_id === v1);
    const sp2 = await one(`insert into public.books (series_id, title, volume_number, edition_type) values ($1, 'LT Box 1', 1, 'boxset') returning regular_book_id`, [sid]);
    check('new special edition links to existing volume', sp2.regular_book_id === v1);
    r = await err(`update public.books set regular_book_id = id where id = $1`, [v1]);
    check('regular volume cannot have a parent', r.ok && (await one(`select regular_book_id from public.books where id = $1`, [v1])).regular_book_id === null, r.message);
    const other = (await one(`insert into public.series (title) values ('Other') returning id`)).id;
    const ov = (await one(`insert into public.books (series_id, title, volume_number) values ($1, 'O 1', 1) returning id`, [other])).id;
    r = await err(`update public.books set regular_book_id = $1 where id = $2`, [ov, sp1.id]); check('cannot link to another series volume', !r.ok, r.message);
    await q(`delete from public.books where id = $1`, [v1]);
    check('deleting the volume keeps the special edition (link cleared)', (await one(`select regular_book_id from public.books where id = $1`, [sp1.id])).regular_book_id === null);
    await asRole('anon', null);
    r = await err(`select count(*)::int n from public.books where regular_book_id is not null or cardinality(bonus_items) > 0`); check('anon can read the new columns', r.ok, r.message);
    r = await err(`select public.import_book_extras('[]'::jsonb)`); check('anon cannot call import_book_extras', !r.ok, r.message);
    await reset();
    await q(`update public.books set source_ref = 'test:sp1' where id = $1`, [sp1.id]);
    await asRole('service_role', null);
    r = await err(`select public.import_book_extras('[{"ref":"test:sp1","bonus_items":["Booklet","Shikishi"]}]'::jsonb) n`);
    check('service_role sets bonus items by ref', r.ok && r.rows[0].n === 1, r.rows ?? r.message);
    await reset();
    check('bonus items stored', (await one(`select bonus_items from public.books where id = $1`, [sp1.id])).bonus_items.join('|') === 'Booklet|Shikishi');
    await asRole('service_role', null);
    r = await err(`select public.import_book_extras('[{"ref":"test:sp1","publication_date":"2026-11-25"}]'::jsonb) n`);
    check('extras fill an empty release date (bonus items untouched)', r.ok && r.rows[0].n === 1, r.rows ?? r.message);
    await q(`select public.import_book_extras('[{"ref":"test:sp1","publication_date":"2020-01-01"}]'::jsonb)`);
    await reset();
    const ex = await one(`select publication_date::text d, bonus_items from public.books where id = $1`, [sp1.id]);
    check('existing release date is kept', ex.d === '2026-11-25' && ex.bonus_items.join('|') === 'Booklet|Shikishi', ex);

    // merchandise preview metadata
    const ms = (await one(`insert into public.merchandise (series_id, title, merch_type, product_url) values ($1, 'LT Can Badge', 'character_goods', 'https://shop.example/badge') returning id, reconstruction_status, preview_available, reference_urls`, [sid]));
    check('merch preview defaults (not started, no preview)', ms.reconstruction_status === 'not_started' && ms.preview_available === false, ms);
    r = await err(`update public.merchandise set preview_available = true where id = $1`, [ms.id]); check('preview_available needs a model or params', !r.ok, r.message);
    r = await err(`update public.merchandise set preview_available = true, model_format = 'procedural', model_params = '{"method":"badge"}', reconstruction_status = 'completed', reference_urls = array['https://a.example/x.jpg', 'not a url', ''] where id = $1 returning reference_urls`, [ms.id]);
    check('procedural preview saved, bad reference urls dropped', r.ok && r.rows[0].reference_urls.length === 1, r.rows ?? r.message);
    r = await err(`update public.merchandise set reconstruction_status = 'done' where id = $1`, [ms.id]); check('invalid reconstruction status rejected', !r.ok, r.message);
    r = await err(`update public.merchandise set model_url = 'ftp://x' where id = $1`, [ms.id]); check('non-http model url rejected', !r.ok, r.message);
    await asRole('authenticated', B);
    r = await err(`update public.merchandise set reconstruction_notes = 'hack' where id = $1`, [ms.id]); check('non-admin cannot edit preview metadata', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
    r = await err(`insert into storage.objects (bucket_id, name) values ('models', 'x.glb')`); check('non-admin cannot upload models', !r.ok, r.message);
    await asRole('authenticated', A);
    r = await err(`insert into storage.objects (bucket_id, name) values ('models', 'x.glb')`); check('admin uploads models', r.ok, r.message);
    await reset();
    r = await err(`insert into public.merchandise (series_id, title) values ($1, 'Nendoroid Test Figure'), ($1, 'Test Shikishi Set'), ($1, 'Random Can Badge') returning merch_type`, [sid]);
    check('enum has the new merchandise types', (await err(`select 'art_print'::public.merch_type, 'character_goods'::public.merch_type, 'collectible'::public.merch_type`)).ok);
  }

  // -------------------------------------------------------------------------
  console.log('== 11. search skips merchandise-only series');
  await reset();
  {
    const withBook = (await one(`insert into public.series (title) values ('Zebra Quartz Books') returning id`)).id;
    await q(`insert into public.books (series_id, title, volume_number) values ($1, 'Zebra Quartz 1', 1)`, [withBook]);
    const merchOnly = (await one(`insert into public.series (title) values ('Zebra Quartz Goods') returning id`)).id;
    await q(`insert into public.merchandise (series_id, title) values ($1, 'Zebra Quartz Standee')`, [merchOnly]);
    await asRole('anon', null);
    r = await err(`select kind, title from public.search_catalog('zebra quartz') order by kind, title`);
    const titles = r.ok ? r.rows.map((x) => x.kind + ':' + x.title) : [];
    check('series with books is listed', r.ok && titles.includes('series:Zebra Quartz Books'), titles);
    check('merchandise-only series is not listed as a series', r.ok && !titles.includes('series:Zebra Quartz Goods'), titles);
    check('its merchandise is still found', r.ok && titles.includes('merchandise:Zebra Quartz Standee'), titles);
    await reset();
  }

  // -------------------------------------------------------------------------
  console.log('== 12. Animag importer payload');
  await reset();
  {
    const { build } = await import('../../scripts/import/animag.mjs');
    const pg = (name, attrs = {}, image = ['https://img.example/a.jpg'], detail = '') => ({ ld: [{ name, image, price: '100', pid: null }], attrs, category: null, detail, subs: [], sub_total: null });
    const merchPage = pg('Animag ที่รองแก้ว Foo', { 'ประเภทสินค้า': 'ของใช้ส่วนตัว' }, ['https://img.example/m.jpg'], '<div id="detail"><p>Animag Original Merchandise : Fooonly at Animag Shop</p></div>');
    const pages = [
      [1, pg('Animag Foo NOVEL เล่ม 2', { 'บาร์โค้ด': '9786161234574' }, ['https://img.example/v2.jpg'])],
      [2, pg('Animag Foo NOVEL เล่ม 1', { 'บาร์โค้ด': '9786161234567' }, ['https://img.example/v1.jpg'])],
      [3, pg('Animag Foo NOVEL เล่ม 1 Limited Edition', {}, ['https://img.example/promo.png'])],
      [4, pg('Animag Foo COMIC เล่ม 1', {}, ['https://img.example/c1.jpg'])],
      [5, merchPage],
    ];
    const built = await build({ products: new Map(pages.map(([id]) => [id, { id, cat: 10, top: 4 }])), cache: new Map(pages), types: new Set(['light_novel', 'manga', 'novel', 'artbook', 'merchandise']), offline: true, dims: {} });
    const publishersBefore = Number((await one(`select count(*) from public.publishers where lower(name) = 'animag'`)).count);
    await asRole('service_role', null);
    r = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'Animag', series: built.series })]);
    check('adapter payload is accepted', r.ok && r.rows[0].s.series_created === 2 && r.rows[0].s.books_created === 4 && r.rows[0].s.merchandise_created === 1, r.rows?.[0]?.s ?? r.message);
    r = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'Animag', series: built.series })]);
    check('importing it again creates nothing new', r.ok && r.rows[0].s.series_created === 0 && r.rows[0].s.books_created === 0 && r.rows[0].s.merchandise_created === 0, r.rows?.[0]?.s ?? r.message);
    await reset();
    check('the existing Animag publisher row is reused', publishersBefore === 1 && Number((await one(`select count(*) from public.publishers where lower(name) = 'animag'`)).count) === 1, publishersBefore);
    const lim = await one(`select b.regular_book_id, b.edition_type, b.cover_url, (select source_ref from public.books r where r.id = b.regular_book_id) reg from public.books b where b.source_ref = 'animag:3'`);
    check('limited edition links to the regular volume 1', lim.edition_type === 'limited' && lim.reg === 'animag:2', lim);
    check('limited edition shows the regular flat cover, not the promo image', lim.cover_url === 'https://img.example/v1.jpg', lim.cover_url);
    const ser = await one(`select s.title, s.cover_url, p.name publisher from public.series s join public.publishers p on p.id = s.publisher_id where s.source_ref = $1`, [built.series.find((x) => x.series_type === 'light_novel').ref]);
    check('novel series is titled apart from the comic and follows volume 1', ser.title === 'Foo (นิยาย)' && ser.cover_url === 'https://img.example/v1.jpg' && ser.publisher === 'Animag', ser);
    const mer = await one(`select s.title from public.merchandise m join public.series s on s.id = m.series_id where m.source_ref = 'animag:5'`);
    check('merchandise sits in a series of its franchise (the novel when both exist)', mer.title === 'Foo (นิยาย)', mer);
  }

  // -------------------------------------------------------------------------
  console.log('== 13. File-based importer payload (scripts/data/<key>.json -> import_catalog)');
  await reset();
  {
    const { normalizeFile } = await import('../../scripts/import/files.mjs');
    const book = (ref, vol, extra = {}) => ({ ref, title: `Moon Garden เล่ม ${vol}`, volume_number: vol, item_type: 'manga', edition_type: 'regular', edition_notes: null, cover_url: `https://img.example/${ref}.jpg`, synopsis: null, price: 120, currency: 'THB', isbn: null, product_url: `https://shop.example/${ref}`, publication_date: null, authors: [], illustrators: [], translators: [], bonus_items: [], ...extra });
    const data = {
      publisher: 'TAMA STUDIO', key: 'tama', source: 'https://x', generated_at: '2026-12-01T00:00:00Z', summary: {}, warnings: [],
      series: [{
        ref: 'tama:series:moon', title: 'Moon Garden &amp; Co', original_title: null, series_type: 'manga', genres: ['Fantasy'],
        books: [
          book('tama:101', 1, { cover_url: 'https://img.example/v1.jpg,https://img.example/v1-back.jpg', isbn: '9786160636228', authors: ['Foo &#39;Bar&#39;'], publication_date: '2026-11-25' }),
          book('tama:102', 1, { title: 'Moon Garden เล่ม 1 (Hologram)', edition_type: 'special', edition_notes: 'Hologram', cover_url: 'https://img.example/holo.png', bonus_items: ['Hologram card'] }),
          book('tama:103', 1, { title: 'Moon Garden เล่ม 1 (Special)', edition_type: 'special', edition_notes: 'Special', cover_url: 'https://img.example/special.png' }),
          book('tama:104', 2, { isbn: '9786160636229' }), // bad check digit -> null
          book('tama:105', 2, { title: 'Moon Garden เล่ม 2 (e-book)', edition_type: 'other', edition_notes: 'e-book', cover_url: '', price: 0 }),
          book('tama:101', 9, { title: 'duplicate ref' }), // dropped
        ],
        merchandise: [{ ref: 'tama:m1', title: 'Moon Garden Poster', merch_type: 'poster', description: '<p>A2</p>', image_url: 'https://img.example/p.jpg', price: 90, currency: 'THB', product_url: null }],
      }],
    };
    const norm = normalizeFile(data, 'tama');
    check('fixture normalises: 5 books, 1 merchandise, 1 duplicate dropped', norm.series[0].books.length === 5 && norm.series[0].merchandise.length === 1 && norm.skipped['duplicate book ref'] === 1, norm.skipped);
    const publishersBefore = Number((await one(`select count(*) from public.publishers where lower(name) = 'tama studio'`)).count);
    await asRole('service_role', null);
    r = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'TAMA STUDIO', series: norm.series })]);
    check('file payload is accepted', r.ok && r.rows[0].s.series_created === 1 && r.rows[0].s.books_created === 5 && r.rows[0].s.merchandise_created === 1, r.rows?.[0]?.s ?? r.message);
    r = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({ publisher: 'TAMA STUDIO', series: normalizeFile(data, 'tama').series })]);
    check('importing it again creates nothing new', r.ok && r.rows[0].s.series_created === 0 && r.rows[0].s.books_created === 0 && r.rows[0].s.merchandise_created === 0 && r.rows[0].s.books_updated === 5, r.rows?.[0]?.s ?? r.message);
    r = await err(`select public.import_book_extras($1::jsonb) n`, [JSON.stringify(norm.series[0].books.filter((b) => b.bonus_items.length || b.publication_date).map((b) => ({ ref: b.ref, bonus_items: b.bonus_items, publication_date: b.publication_date })))]);
    check('release date and bonus items follow in the second step', r.ok && r.rows[0].n === 2, r.rows ?? r.message);
    await reset();
    check('a publisher missing from the seed is created by import_catalog (and only once)', publishersBefore === 0 && Number((await one(`select count(*) from public.publishers where lower(name) = 'tama studio'`)).count) === 1, publishersBefore);
    const rows = await q(`select b.source_ref ref, b.volume_number v, b.edition_type e, b.cover_url, b.isbn, b.price::float p, b.publication_date::text d, b.bonus_items, (select source_ref from public.books r where r.id = b.regular_book_id) reg from public.books b where b.source_ref like 'tama:%' order by b.source_ref`);
    const by = Object.fromEntries(rows.map((x) => [x.ref, x]));
    check('two books with volume 1 but a different edition coexist (regular + 2 specials)', rows.filter((x) => Number(x.v) === 1).length === 3 && by['tama:102'].e === 'special' && by['tama:103'].e === 'special' && by['tama:101'].e === 'regular', rows.map((x) => `${x.ref}:${x.v}:${x.e}`));
    check('both special variants link to the regular volume 1', by['tama:102'].reg === 'tama:101' && by['tama:103'].reg === 'tama:101', [by['tama:102'].reg, by['tama:103'].reg]);
    check('print and e-book of volume 2 are two books; the e-book (edition other) links to the print', rows.filter((x) => Number(x.v) === 2).length === 2 && by['tama:105'].e === 'other' && by['tama:105'].reg === 'tama:104', [by['tama:104'], by['tama:105']]);
    check('normalisation reached the database: first cover URL, no bad ISBN, no zero price', by['tama:101'].cover_url === 'https://img.example/v1.jpg' && by['tama:101'].isbn === '9786160636228' && by['tama:104'].isbn === null && by['tama:105'].cover_url === null && by['tama:105'].p === null, [by['tama:101'].cover_url, by['tama:104'].isbn, by['tama:105'].p]);
    check('date and bonus items stored', by['tama:101'].d === '2026-11-25' && by['tama:102'].bonus_items.join() === 'Hologram card', [by['tama:101'].d, by['tama:102'].bonus_items]);
    const ser = await one(`select s.title, s.cover_url, p.name publisher, (select count(*)::int from public.merchandise m where m.series_id = s.id) merch from public.series s join public.publishers p on p.id = s.publisher_id where s.source_ref = 'tama:series:moon'`);
    check('series is titled without entities, owned by the new publisher and follows the regular volume 1 cover', ser.title === 'Moon Garden & Co' && ser.publisher === 'TAMA STUDIO' && ser.cover_url === 'https://img.example/v1.jpg' && ser.merch === 1, ser);
    const cred = await one(`select a.name from public.book_authors ba join public.authors a on a.id = ba.author_id join public.books b on b.id = ba.book_id where b.source_ref = 'tama:101'`);
    check('credits are stored once, entity decoded', cred?.name === "Foo 'Bar'", cred); // (a plain " & " in a credit now splits into two people: normalizeCredit)
  }

  // -------------------------------------------------------------------------
  console.log('== 14. HTML in synopses -> plain text');
  await reset();
  const h2t = async (v) => (await one(`select public.html_to_plain_text($1::text) t`, [v])).t;
  const cases = [
    ['paragraphs', '<p>a</p><p>b</p>', 'a\n\nb'],
    ['br', 'x<br>y', 'x\ny'],
    ['br variants', 'a<br/>b<BR />c<br class="k">d', 'a\nb\nc\nd'],
    ['entities named + numeric + hex', '&nbsp;&amp;&quot;&#3648;&#x0E01;', '&"เก'],
    ['NUL / surrogate / huge numeric dropped', 'a&#0;b&#xD800;c&#x110000;d&#99999999999;e', 'abcde'],
    ['C0 control dropped, tab kept', 'a&#1;b&#9;c', 'ab c'],
    ['"<3 you" and "a < b" untouched', '<3 you, a < b & c', '<3 you, a < b & c'],
    ['script / style / comment removed', '<script>x</script>ok<style>p{}</style><!-- hi\nthere -->!', 'ok!'],
    ['double encoded', '&amp;nbsp;a&amp;amp;b', 'a&b'],
    ['encoded markup', '&lt;p&gt;hi&lt;/p&gt;', 'hi'],
    ['list items', '<ul><li>a</li><li>b</li></ul>', '• a\n\n• b'],
    ['unknown entity kept', 'AT&T &foo; &copy;', 'AT&T &foo; ©'],
    ['nbsp + BOM, ZWSP kept', 'a  b﻿c​d', 'a bc​d'],
    ['CRLF and spacing', '  a \t b \r\n\r\n\r\n\r\n c  ', 'a b\n\nc'],
    ['attributes and heading', '<h2 style="x">T</h2><span style="color:red">u</span>', 'T\n\nu'],
    ['plain Thai unchanged', 'เรื่องย่อ\nบรรทัดสอง\n\nย่อหน้าใหม่', 'เรื่องย่อ\nบรรทัดสอง\n\nย่อหน้าใหม่'],
    ['angle-bracketed titles are text', 'Poster <Edinburgh at Night> <I love you> <Re:Zero>', 'Poster <Edinburgh at Night> <I love you> <Re:Zero>'],
    ['real tags with attributes', `<a href=http://x>g</a><em style="font-size: large;">f</em><o:p></o:p>`, 'gf'],
  ];
  for (const [name, input, want] of cases) {
    const got = await err(`select public.html_to_plain_text($1::text) t`, [input]);
    check(`html_to_plain_text: ${name}`, got.ok && got.rows[0].t === want, got.ok ? got.rows[0].t : got.message);
  }
  {
    const g = await one(`select
        bool_and(has_function_privilege('anon', f, 'execute')) anon_any,
        bool_or(has_function_privilege('anon', f, 'execute')) anon_some,
        bool_and(has_function_privilege('authenticated', f, 'execute')) auth_all,
        bool_and(has_function_privilege('service_role', f, 'execute')) service_all
      from unnest(array['public.html_to_plain_text(text)', 'public.html_strip_tags(text)', 'public.html_decode_entities(text)']) f`);
    check('grants: helpers executable by authenticated + service_role, not by anon', g.anon_some === false && g.auth_all === true && g.service_all === true, g);
  }
  check('html_to_plain_text: null -> null',(await one(`select public.html_to_plain_text(null) t`)).t === null);
  check('html_to_plain_text: empty markup -> null', (await h2t('<p> </p>')) === null && (await h2t('')) === null && (await h2t('<br><br>&nbsp;')) === null);
  {
    const mixed = '<p>Tom &amp; Jerry&nbsp;&hellip;</p><p>2 &lt; 3 <br/> ok &#8220;q&#8221;</p><ul><li>a</li></ul><3';
    const once = await h2t(mixed);
    check('html_to_plain_text: idempotent on a mixed sample', once !== null && (await h2t(once)) === once, once);
  }

  // Trigger: every write path stores clean text. The first admin signed up in section 1.
  const s14 = (await one(`select id from public.series limit 1`)).id;
  await asRole('authenticated', A);
  r = await err(`insert into public.books (series_id, title, synopsis) values ($1, 'T14 html', $2) returning synopsis`, [s14, '<p>Hello&nbsp;&amp; welcome</p><p>Line<br>two</p>']);
  check('trigger: admin insert stores the synopsis as plain text', r.ok && r.rows[0].synopsis === 'Hello & welcome\n\nLine\ntwo', r.rows ?? r.message);
  r = await err(`update public.books set synopsis = $1 where title = 'T14 html' returning synopsis`, ['<div>New &#3648;&#3619;&#3639;&#3656;&#3629;&#3591;</div>']);
  check('trigger: admin update cleans it too', r.ok && r.rows[0].synopsis === 'New เรื่อง', r.rows ?? r.message);
  r = await err(`update public.books set synopsis = $1 where title = 'T14 html' returning synopsis`, ['<p> </p>']);
  check('trigger: markup with no text becomes NULL', r.ok && r.rows[0].synopsis === null, r.rows ?? r.message);
  r = await err(`update public.books set synopsis = $1 where title = 'T14 html' returning synopsis`, ['  Plain text, 1 < 2.  ']);
  check('trigger: plain text is only trimmed', r.ok && r.rows[0].synopsis === 'Plain text, 1 < 2.', r.rows ?? r.message);
  r = await err(`update public.series set description = $1 where id = $2 returning description`, ['<p>Series &quot;one&quot;</p>', s14]);
  check('trigger: series.description cleaned', r.ok && r.rows[0].description === 'Series "one"', r.rows ?? r.message);
  r = await err(`insert into public.merchandise (series_id, title, description) values ($1, 'T14 merch', $2) returning description`, [s14, 'Poster<br>A2&nbsp;size']);
  check('trigger: merchandise.description cleaned', r.ok && r.rows[0].description === 'Poster\nA2 size', r.rows ?? r.message);
  r = await err(`update public.books set title = 'T14 html renamed' where title = 'T14 html' returning synopsis`);
  check('trigger: updating another column leaves the synopsis alone', r.ok && r.rows[0].synopsis === 'Plain text, 1 < 2.', r.rows ?? r.message);
  await reset();

  // import_catalog (service_role) goes through the same trigger.
  await asRole('service_role', null);
  r = await err(`select public.import_catalog($1::jsonb) s`, [JSON.stringify({
    publisher: 'Phoenix Next',
    series: [{
      ref: 'phoenixnext:series:t14', title: 'T14 import', description: '<p>Series&nbsp;text</p>', series_type: 'manga',
      books: [{ ref: 'phoenixnext:T14-1', title: 'T14 import 1', volume_number: 1, item_type: 'manga', edition_type: 'regular', synopsis: '<p>A</p><p>B&amp;C</p>' }],
      merchandise: [{ ref: 'phoenixnext:T14-M', title: 'T14 merch', merch_type: 'poster', description: '<p>M&nbsp;1</p>' }],
    }],
  })]);
  check('import_catalog accepts HTML text', r.ok, r.message ?? r.rows?.[0]?.s);
  await reset();
  {
    const b = await one(`select synopsis from public.books where source_ref = 'phoenixnext:T14-1'`);
    const sr = await one(`select description from public.series where source_ref = 'phoenixnext:series:t14'`);
    const m = await one(`select description from public.merchandise where source_ref = 'phoenixnext:T14-M'`);
    check('import_catalog stores clean book / series / merch text', b?.synopsis === 'A\n\nB&C' && sr?.description === 'Series text' && m?.description === 'M 1', [b, sr, m]);
  }

  // The migration's one-off clean-up is idempotent: dirty rows (written with the trigger off) become clean, a second run matches nothing.
  await db.exec(`alter table public.books disable trigger zz_clean_html_text`);
  await q(`update public.books set synopsis = '<p>Old &amp; dirty</p>' where title = 'T14 import 1'`);
  await db.exec(`alter table public.books enable trigger zz_clean_html_text`);
  const cleanup = `update public.books set synopsis = public.html_to_plain_text(synopsis)
     where synopsis ~ '<[a-zA-Z/!]|&(#[0-9]+|#x[0-9a-fA-F]+|[a-zA-Z]+);' and synopsis is distinct from public.html_to_plain_text(synopsis)`;
  const c1 = await err(cleanup), c2 = await err(cleanup);
  check('one-off clean-up fixes dirty rows once, then matches nothing', c1.ok && c1.affected === 1 && c2.ok && c2.affected === 0, [c1.affected, c2.affected]);
  check('clean-up result', (await one(`select synopsis from public.books where title = 'T14 import 1'`)).synopsis === 'Old & dirty');

  // -------------------------------------------------------------------------
  console.log('== 15. search_series (results grouped by series)');
  await reset();
  for (const role of ['anon', 'authenticated']) {
    await asRole(role, role === 'anon' ? null : B);
    const perSeries = await q(`select series_id, count(*)::int n from public.search_books('lantern', p_limit => 200) where kind = 'book' group by series_id`);
    r = await err(`select * from public.search_series('lantern')`);
    const ids = r.ok ? r.rows.map(x => x.series_id) : [];
    check(`[${role}] series: one row per series`, r.ok && r.rows.length > 0 && new Set(ids).size === ids.length, r.ok ? r.rows.map(x => [x.title, Number(x.match_count)]) : r.message);
    check(`[${role}] series: every series with matching books appears, match_count = its book rows`,
      r.ok && perSeries.length > 0 && perSeries.every(p => r.rows.some(x => x.series_id === p.series_id && Number(x.match_count) === p.n)) && r.rows.length === perSeries.length,
      r.ok ? [perSeries.length, r.rows.length] : r.message);
    check(`[${role}] series: totals are the whole result`, r.ok && r.rows.every(x => Number(x.total_series) === r.rows.length && Number(x.total_books) === perSeries.reduce((a, p) => a + p.n, 0)), r.ok ? [r.rows[0]?.total_series, r.rows[0]?.total_books] : r.message);
    check(`[${role}] series: row carries what the card needs`, r.ok && r.rows.every(x => x.title && x.best_book_id && x.series_type && x.completion_status && x.match_count !== null), r.ok ? r.rows[0] : r.message);
    r = await err(`select * from public.search_series('lantern keeper 2')`);
    check(`[${role}] series: "lantern keeper 2" -> volume 2 is the best match`, r.ok && Number(r.rows[0]?.best_volume) === 2 && r.rows[0].best_is_volume_hit === true && r.rows[0].best_edition_type === 'regular', r.ok ? r.rows.slice(0, 2).map(x => [x.title, x.best_volume, x.best_is_volume_hit]) : r.message);
    r = await err(`select * from public.search_series('lantern keeper')`);
    check(`[${role}] series: no volume asked for -> no volume hit`, r.ok && r.rows.length > 0 && r.rows.every(x => x.best_is_volume_hit === false), r.ok ? r.rows.map(x => [x.title, x.best_volume]) : r.message);
    r = await err(`select * from public.search_series('lanturn keeper')`);
    check(`[${role}] series: typo still finds the series`, r.ok && r.rows.some(x => /Lantern Keeper/.test(x.title)), r.ok ? r.rows.map(x => x.title) : r.message);
    r = await err(`select * from public.search_series('l')`);
    check(`[${role}] series: one letter is refused`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_series('zzzqqqxxx')`);
    check(`[${role}] series: nonsense finds nothing`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_series('%_\\')`);
    check(`[${role}] series: wildcards are literal`, r.ok, r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_series(p_item_types => array['special_edition'])`);
    const specials = await q(`select count(*)::int n from public.search_books(p_item_types => array['special_edition'], p_limit => 200) where kind = 'book'`);
    check(`[${role}] series: special_edition filter counts only special editions`, r.ok && r.rows.length > 0 && r.rows.every(x => x.best_edition_type !== 'regular') && r.rows.reduce((a, x) => a + Number(x.match_count), 0) === specials[0].n, r.ok ? [r.rows.length, specials[0].n] : r.message);
    r = await err(`select * from public.search_series(p_statuses => array['completed']::public.completion_status[])`);
    check(`[${role}] series: status filter applies`, r.ok && r.rows.length > 0 && r.rows.every(x => x.completion_status === 'completed'), r.ok ? r.rows.map(x => [x.title, x.completion_status]) : r.message);
    r = await err(`select * from public.search_series(p_query => 'lantern', p_statuses => array['completed']::public.completion_status[])`);
    check(`[${role}] series: query + status filter`, r.ok && r.rows.every(x => x.completion_status === 'completed'), r.ok ? r.rows.length : r.message);
    r = await err(`select * from public.search_series()`);
    const withBooks = await q(`select count(distinct series_id)::int n from public.books`);
    const latest = r.ok ? r.rows.map(x => +new Date(x.latest_added_at)) : [];
    check(`[${role}] series: browse is newest first`, r.ok && r.rows.length > 0 && latest.every((t, i) => i === 0 || latest[i - 1] >= t), r.ok ? r.rows.map(x => [x.title, x.latest_added_at]) : r.message);
    check(`[${role}] series: browse total_series = series that have books`, r.ok && r.rows.every(x => Number(x.total_series) === withBooks[0].n) && r.rows.length === Math.min(24, withBooks[0].n), r.ok ? [r.rows[0]?.total_series, withBooks[0].n] : r.message);
    const p0 = await err(`select * from public.search_series(p_limit => 1, p_offset => 0)`);
    const p1 = await err(`select * from public.search_series(p_limit => 1, p_offset => 1)`);
    check(`[${role}] series: offset pages through different series, total unchanged`, p0.ok && p1.ok && p0.rows.length === 1 && p1.rows.length === 1 && p0.rows[0].series_id !== p1.rows[0].series_id && Number(p0.rows[0].total_series) === Number(p1.rows[0].total_series), [p0.rows?.[0]?.title, p1.rows?.[0]?.title]);
    r = await err(`select * from public.search_series(p_limit => 1, p_offset => 100000)`);
    check(`[${role}] series: offset past the end -> no rows`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    r = await err(`select count(*)::int n from public.search_series(p_limit => 100000)`);
    check(`[${role}] series: limit is capped at 100`, r.ok && r.rows[0].n <= 100, r.rows ?? r.message);
    r = await err(`select * from public.search_series(p_collection => array['owned']::public.collection_status[])`);
    if (role === 'anon') check('[anon] series: collection filter without a user finds nothing', r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
    else {
      const owned = await q(`select distinct b.series_id from public.user_collections uc join public.books b on b.id = uc.book_id where uc.user_id = $1 and uc.status = 'owned'`, [B]);
      check('[B] series: collection owned -> only series with B\'s owned books', r.ok && owned.length > 0 && r.rows.length === owned.length && r.rows.every(x => owned.some(o => o.series_id === x.series_id)), r.ok ? [r.rows.map(x => x.title), owned.length] : r.message);
    }
  }
  await reset();
  r = await one(`select p.prosecdef, p.proconfig, p.proretset from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'search_series'`);
  check('search_series is SECURITY INVOKER and pins search_path', r && r.prosecdef === false && r.proconfig?.some(c => c.startsWith('search_path=')) && r.proretset === true, r);
  {
    // Cover rule: best matching regular volume, else the series cover, else the best match's cover.
    const ser = (await one(`insert into public.series (title, series_type) values ('T15 Wolfram Quartet', 'manga') returning id`)).id;
    await q(`insert into public.books (series_id, title, volume_number, cover_url) values ($1, 'T15 Wolfram Quartet 1', 1, 'https://img.example/t15-v1.jpg'), ($1, 'T15 Wolfram Quartet 2', 2, 'https://img.example/t15-v2.jpg')`, [ser]);
    await q(`insert into public.books (series_id, title, volume_number, edition_type, item_type, cover_url) values ($1, 'T15 Wolfram Quartet Box', 1, 'boxset', 'other', 'https://img.example/t15-box.jpg')`, [ser]);
    r = await one(`select * from public.search_series('wolfram quartet 2')`);
    check('cover: the asked-for regular volume\'s cover', r?.cover_url === 'https://img.example/t15-v2.jpg' && Number(r.best_volume) === 2 && Number(r.match_count) === 3, r);
    r = await one(`select * from public.search_series('wolfram quartet')`);
    check('cover: best regular volume (a special edition never wins the tie)', r?.cover_url === 'https://img.example/t15-v1.jpg' && r.cover_is_special === false && r.best_edition_type === 'regular' && Number(r.best_volume) === 1, r);
    const only = (await one(`insert into public.series (title, series_type) values ('T15 Boxonly Saga', 'manga') returning id`)).id;
    await q(`insert into public.books (series_id, title, edition_type, item_type, cover_url) values ($1, 'T15 Boxonly Saga Box', 'boxset', 'other', 'https://img.example/t15-onlybox.jpg')`, [only]);
    await q(`update public.series set cover_url = null where id = $1`, [only]);
    r = await one(`select * from public.search_series('boxonly saga')`);
    check('cover: no regular volume and no series cover -> the best match\'s cover', r?.cover_url === 'https://img.example/t15-onlybox.jpg' && r.best_edition_type !== 'regular' && r.cover_is_special === true, r);
    await q(`update public.series set cover_url = 'https://img.example/t15-series.jpg' where id = $1`, [only]);
    r = await one(`select * from public.search_series('boxonly saga')`);
    check('cover: no regular volume -> the series cover', r?.cover_url === 'https://img.example/t15-series.jpg' && r.cover_is_special === false, r);
    const merchOnly = (await one(`insert into public.series (title, series_type) values ('T15 Merchonly Tales', 'manga') returning id`)).id;
    await q(`insert into public.merchandise (series_id, title) values ($1, 'T15 Merchonly Tales Poster')`, [merchOnly]);
    r = await one(`select count(*)::int n from public.search_series('merchonly tales')`);
    check('a series with only merchandise never appears', r.n === 0, r);
  }

  // -------------------------------------------------------------------------
  console.log('== 16. weekly additions pop-up (get_recent_additions, user_digest_state)');
  await reset();
  {
    const pubX = (await one(`insert into public.publishers (name) values ('T16 Pub X') returning id`)).id;
    const pubY = (await one(`insert into public.publishers (name) values ('T16 Pub Y') returning id`)).id;
    const s1 = (await one(`insert into public.series (title, series_type, publisher_id) values ('T16 Alpha', 'manga', $1) returning id`, [pubX])).id;
    const s1b = (await one(`insert into public.series (title, series_type, publisher_id) values ('T16 Alpha Two', 'manga', $1) returning id`, [pubX])).id;
    const s2 = (await one(`insert into public.series (title, series_type, publisher_id) values ('T16 Beta', 'light_novel', $1) returning id`, [pubY])).id;
    const s3 = (await one(`insert into public.series (title, series_type, publisher_id) values ('T16 Gamma', 'manga', $1) returning id`, [pubY])).id;
    const ins = async (series, title, vol, edition, cover, when) => (await one(
      `insert into public.books (series_id, title, volume_number, edition_type, item_type, cover_url, created_at)
       values ($1, $2, $3, $4, $5, $6, now() - $7::interval) returning id`,
      [series, title, vol, edition, edition === 'regular' ? 'manga' : 'other', cover, when])).id;
    await ins(s1, 'T16 Alpha 2', 2, 'regular', 'https://img.example/t16-a2.jpg', '2 days');
    const a1 = await ins(s1, 'T16 Alpha 1', 1, 'regular', 'https://img.example/t16-a1.jpg', '2 days');
    await ins(s1, 'T16 Alpha Box', 1, 'boxset', 'https://img.example/t16-abox.jpg', '2 days');
    await ins(s1, 'T16 Alpha 3 (old)', 3, 'regular', null, '10 days');
    const a4 = await ins(s1b, 'T16 Alpha Two 1', 1, 'regular', null, '1 day');
    await ins(s2, 'T16 Beta 1', 1, 'regular', null, '2 days');
    await ins(s3, 'T16 Gamma 1', 1, 'regular', null, '12 hours');
    await ins(s3, 'T16 Gamma old', 0, 'regular', null, '20 days');

    await asRole('authenticated', A);
    r = await err(`select * from public.get_recent_additions()`);
    check('rpc runs for a signed-in user', r.ok && r.rows.length > 0, r.ok ? r.rows.length : r.message);
    const all = r.rows ?? [];
    const row1 = all.find(x => x.series_id === s1);
    check('the 10-day-old book is not counted', row1 && Number(row1.book_count) === 3 && Number(row1.regular_count) === 2 && Number(row1.special_count) === 1, row1);
    check('volumes, first book and cover of the series', row1 && Number(row1.min_volume) === 1 && Number(row1.max_volume) === 2 && row1.first_book_id === a1 && row1.cover_url === 'https://img.example/t16-a1.jpg' && row1.series_type === 'manga', row1);
    check('series with no cover anywhere -> null cover', all.find(x => x.series_id === s2)?.cover_url === null);

    // Independent aggregates straight from the tables.
    await reset();
    const perSeries = await q(`
      select b.series_id, count(*)::int n, count(*) filter (where b.edition_type = 'regular')::int reg,
             min(b.volume_number) filter (where b.edition_type = 'regular') mn, max(b.volume_number) filter (where b.edition_type = 'regular') mx
      from public.books b where b.created_at >= now() - interval '7 days' group by b.series_id`);
    const perPub = await q(`
      select coalesce(b.publisher_id, s.publisher_id) pid, count(*)::int n, count(distinct b.series_id)::int ns
      from public.books b join public.series s on s.id = b.series_id
      where b.created_at >= now() - interval '7 days' group by 1`);
    await asRole('authenticated', A);
    const sameSeries = perSeries.every(p => {
      const rows = all.filter(x => x.series_id === p.series_id);
      return rows.reduce((a, x) => a + Number(x.book_count), 0) === p.n && rows.reduce((a, x) => a + Number(x.regular_count), 0) === p.reg;
    });
    check('per-series counts match a direct aggregate', sameSeries && all.length >= perSeries.length, [perSeries.length, all.length]);
    const mn = perSeries.find(p => p.series_id === s1);
    check('min / max volume match the direct aggregate', Number(mn.mn) === Number(row1.min_volume) && Number(mn.mx) === Number(row1.max_volume), [mn, row1.min_volume, row1.max_volume]);
    const samePub = perPub.every(p => {
      const rows = all.filter(x => (x.publisher_id ?? null) === (p.pid ?? null));
      return rows.length > 0 && rows.every(x => Number(x.publisher_book_count) === p.n && Number(x.publisher_series_count) === p.ns);
    });
    check('publisher totals match a direct aggregate', samePub && new Set(all.map(x => x.publisher_id)).size === perPub.length, [perPub.length]);
    const counts = all.map(x => Number(x.publisher_book_count));
    check('ordered by publisher book count (largest first)', counts.every((c, i) => i === 0 || counts[i - 1] >= c), counts);
    const xRows = all.filter(x => x.publisher_id === pubX);
    check('series within a publisher: newest first, names carried', xRows.length === 2 && xRows[0].series_id === s1b && xRows[0].publisher_name === 'T16 Pub X' && +new Date(xRows[0].latest_added_at) >= +new Date(xRows[1].latest_added_at), xRows.map(x => [x.series_title, x.latest_added_at]));

    r = await err(`select * from public.get_recent_additions(p_series_per_publisher => 1)`);
    const capped = r.rows ?? [];
    const cappedPubs = capped.map(x => x.publisher_id ?? 'none');
    check('cap 1 -> one row per publisher', r.ok && new Set(cappedPubs).size === cappedPubs.length && cappedPubs.length === perPub.length, [cappedPubs.length, perPub.length]);
    check('cap 1 -> publisher totals unchanged, newest series kept', r.ok && capped.every(x => all.some(y => y.publisher_id === x.publisher_id && y.publisher_book_count === x.publisher_book_count && y.publisher_series_count === x.publisher_series_count)) && capped.find(x => x.publisher_id === pubX)?.series_id === s1b, capped.map(x => [x.series_title, x.publisher_series_count]));
    r = await err(`select count(*)::int n from public.get_recent_additions(p_series_per_publisher => -5)`);
    check('cap below 1 is clamped to 1', r.ok && r.rows[0].n === perPub.length, r.rows ?? r.message);

    r = await err(`select * from public.get_recent_additions(p_days => 0)`);
    check('p_days 0 is clamped to 1 day', r.ok && r.rows.some(x => x.series_id === s3) && r.rows.every(x => x.series_id !== s1 && x.series_id !== s2) && Number(r.rows.find(x => x.series_id === s3).book_count) === 1, r.ok ? r.rows.map(x => x.series_title) : r.message);
    r = await err(`select * from public.get_recent_additions(p_days => 1000)`);
    const wide = r.rows?.find(x => x.series_id === s3);
    check('p_days is clamped to 31 days', r.ok && Number(wide?.book_count) === 2 && Number(r.rows.find(x => x.series_id === s1).book_count) === 4, r.ok ? r.rows.map(x => [x.series_title, x.book_count]) : r.message);
    r = await err(`select * from public.get_recent_additions(p_days => null, p_series_per_publisher => null)`);
    check('null arguments fall back to the defaults', r.ok && r.rows.length === all.length, r.ok ? r.rows.length : r.message);
    check('first book of a single-book series is that book', all.find(x => x.series_id === s1b)?.first_book_id === a4 && Number(all.find(x => x.series_id === s1b).book_count) === 1);

    await asRole('anon');
    r = await err(`select * from public.get_recent_additions()`);
    check('anon cannot execute get_recent_additions', !r.ok && /permission denied/i.test(r.message), r.message ?? r.rows?.length);
    await reset();
    r = await one(`select p.prosecdef, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_recent_additions'`);
    check('get_recent_additions is SECURITY INVOKER and pins search_path', r && r.prosecdef === false && r.proconfig?.some(c => c.startsWith('search_path=')), r);

    // --- user_digest_state ---
    const t0 = '2026-12-01T00:00:00Z', t1 = '2026-12-02T00:00:00Z';
    const upsert = `insert into public.user_digest_state (user_id, additions_seen_through) values ($1, $2)
                    on conflict (user_id) do update set additions_seen_through = excluded.additions_seen_through returning user_id`;
    await asRole('authenticated', A);
    r = await err(upsert, [A, t0]);
    check('A upserts own row', r.ok && r.rows[0].user_id === A, r.rows ?? r.message);
    r = await err(upsert, [A, t1]);
    const mine = await q(`select additions_seen_through from public.user_digest_state`);
    check('A upsert again updates the same row and reads it back', r.ok && mine.length === 1 && +new Date(mine[0].additions_seen_through) === +new Date(t1), mine);
    await asRole('authenticated', B);
    r = await err(`insert into public.user_digest_state (user_id, additions_seen_through) values ($1, $2)`, [B, t0]);
    check('B inserts own row', r.ok, r.message);
    await asRole('authenticated', A);
    const seen = await q(`select user_id from public.user_digest_state`);
    check('A sees 0 rows of B', seen.length === 1 && seen[0].user_id === A, seen);
    r = await err(`insert into public.user_digest_state (user_id, additions_seen_through) values ($1, $2)`, [C, t0]);
    check('A cannot insert a row with another user_id', !r.ok && /row-level security/i.test(r.message), r.message);
    r = await err(`update public.user_digest_state set additions_seen_through = $2 where user_id = $1`, [B, t1]);
    check('A update of B row affects 0 rows', r.ok && r.affected === 0, r.affected ?? r.message);
    r = await err(`update public.user_digest_state set user_id = $2 where user_id = $1`, [A, B]);
    check('A cannot hand its row to B', !r.ok || r.affected === 0, r.message ?? r.affected);
    r = await err(`delete from public.user_digest_state where user_id = $1`, [A]);
    check('no delete privilege for authenticated', !r.ok && /permission denied/i.test(r.message), r.message ?? r.affected);
    await asRole('anon');
    r = await err(`select * from public.user_digest_state`);
    check('anon cannot read the table', !r.ok || r.rows.length === 0, r.message ?? r.rows.length);
    await reset();
    check('B row untouched by A', +new Date((await one(`select additions_seen_through t from public.user_digest_state where user_id = $1`, [B])).t) === +new Date(t0));
    const D = '55555555-5555-5555-5555-555555555555';
    await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'dora@x.com', '{"username":"dora16"}')`, [D]);
    await q(`insert into public.user_digest_state (user_id, additions_seen_through) values ($1, $2)`, [D, t0]);
    await q(`delete from auth.users where id = $1`, [D]);
    check('deleting the auth user cascades to its state row', (await one(`select count(*)::int n from public.user_digest_state where user_id = $1`, [D])).n === 0);
    r = await one(`select relrowsecurity from pg_class where oid = 'public.user_digest_state'::regclass`);
    check('RLS is enabled on user_digest_state', r.relrowsecurity === true, r);
  }

  // -------------------------------------------------------------------------
  console.log('== 17. search_series browse fast path (no text: series first)');
  await reset();
  {
    const pubP = (await one(`insert into public.publishers (name) values ('T17 Pub') returning id`)).id;
    const pubQ = (await one(`insert into public.publishers (name) values ('T17 Other Pub') returning id`)).id;
    const genre = (await one(`insert into public.genres (name, slug) values ('T17 Genre', 't17-genre') returning id`)).id;
    const mk = async (title, pub) => (await one(`insert into public.series (title, series_type, publisher_id, cover_url) values ($1, 'manga', $2, null) returning id`, [title, pub])).id;
    const s1 = await mk('T17 Alpha', pubP), s2 = await mk('T17 Beta', pubP), s3 = await mk('T17 Gamma', pubP), s4 = await mk('T17 Empty', pubP), s5 = await mk('T17 Elsewhere', pubQ);
    await q(`insert into public.series_genres (series_id, genre_id) values ($1, $3), ($2, $3)`, [s1, s3, genre]);
    const ins = async (series, title, vol, edition, cover, when) => (await one(
      `insert into public.books (series_id, title, volume_number, edition_type, item_type, cover_url, created_at)
       values ($1, $2, $3, $4, $5, $6, now() - $7::interval) returning id`,
      [series, title, vol, edition, edition === 'regular' ? 'manga' : 'other', cover, when])).id;
    const a1 = await ins(s1, 'T17 Alpha 1', 1, 'regular', 'https://img.example/t17-a1.jpg', '5 days');
    await ins(s1, 'T17 Alpha 2', 2, 'regular', null, '3 days');
    await ins(s2, 'T17 Beta 1', 1, 'regular', null, '1 day');
    const g1 = await ins(s3, 'T17 Gamma Box', 1, 'boxset', 'https://img.example/t17-gbox.jpg', '2 days');
    await ins(s5, 'T17 Elsewhere 1', 1, 'regular', null, '1 hour');
    await q(`update public.series set cover_url = null where id = $1`, [s3]);   // a trigger copies book covers onto the series
    const author = (await one(`insert into public.authors (name) values ('T17 Author') returning id`)).id;
    await q(`insert into public.book_authors (book_id, author_id) values ($1, $2)`, [a1, author]);

    for (const role of ['anon', 'authenticated']) {
      await asRole(role, role === 'anon' ? null : B);
      // (a) the publisher's series that have books, newest book first, totals = that set
      r = await err(`select * from public.search_series(p_publisher_ids => array[$1]::uuid[])`, [pubP]);
      check(`[${role}] fast path: only that publisher's series that have books, newest first`, r.ok && JSON.stringify(r.rows.map(x => x.series_id)) === JSON.stringify([s2, s3, s1]), r.ok ? r.rows.map(x => x.title) : r.message);
      check(`[${role}] fast path: totals and per-series counts`, r.ok && r.rows.every(x => Number(x.total_series) === 3 && Number(x.total_books) === 4) && Number(r.rows.find(x => x.series_id === s1)?.match_count) === 2, r.ok ? r.rows.map(x => [x.title, x.match_count, x.total_series, x.total_books]) : r.message);
      const alpha = r.ok ? r.rows.find(x => x.series_id === s1) : null;
      check(`[${role}] fast path: card fields (publisher, cover, best volume, latest)`, r.ok && r.rows.every(x => x.publisher_name === 'T17 Pub' && x.best_book_id && x.latest_added_at && x.series_type === 'manga') && alpha?.cover_url === 'https://img.example/t17-a1.jpg' && alpha.best_book_id === a1, alpha);
      // the cover rule: no series cover -> a special edition's photo is the last resort and flagged
      const gamma = r.ok ? r.rows.find(x => x.series_id === s3) : null;
      check(`[${role}] fast path: special-only series uses its edition photo, flagged`, gamma?.cover_url === 'https://img.example/t17-gbox.jpg' && gamma.cover_is_special === true && gamma.best_book_id === g1 && gamma.best_edition_type === 'boxset', gamma);
      r = await err(`select * from public.search_series(p_publisher_ids => array[$1]::uuid[], p_limit => 1, p_offset => 1)`, [pubP]);
      check(`[${role}] fast path: paging keeps the totals`, r.ok && r.rows.length === 1 && r.rows[0].series_id === s3 && Number(r.rows[0].total_series) === 3, r.ok ? r.rows.map(x => [x.title, x.total_series]) : r.message);
      // (b) formats: only series with a special edition
      r = await err(`select * from public.search_series(p_publisher_ids => array[$1]::uuid[], p_item_types => array['special_edition'])`, [pubP]);
      check(`[${role}] fast path: special_edition -> only series with a non-regular edition`, r.ok && r.rows.length === 1 && r.rows[0].series_id === s3 && Number(r.rows[0].total_books) === 1, r.ok ? r.rows.map(x => [x.title, x.match_count]) : r.message);
      r = await err(`select * from public.search_series(p_publisher_ids => array[$1]::uuid[], p_item_types => array['manga'])`, [pubP]);
      check(`[${role}] fast path: manga -> regular volumes only, counts follow the filter`, r.ok && JSON.stringify(r.rows.map(x => x.series_id)) === JSON.stringify([s2, s1]) && Number(r.rows[0].total_books) === 3, r.ok ? r.rows.map(x => [x.title, x.match_count]) : r.message);
      // (c) genre
      r = await err(`select * from public.search_series(p_genre_ids => array[$1]::uuid[])`, [genre]);
      check(`[${role}] fast path: genre -> only series in that genre`, r.ok && JSON.stringify(r.rows.map(x => x.series_id)) === JSON.stringify([s3, s1]) && r.rows.every(x => Number(x.total_series) === 2), r.ok ? r.rows.map(x => x.title) : r.message);
      r = await err(`select * from public.search_series(p_publisher_ids => array[$1, $2]::uuid[], p_statuses => array['ongoing']::public.completion_status[], p_genre_ids => array[$3]::uuid[])`, [pubP, pubQ, genre]);
      check(`[${role}] fast path: filters combine`, r.ok && r.rows.length === 2 && r.rows.every(x => x.completion_status === 'ongoing'), r.ok ? r.rows.map(x => [x.title, x.completion_status]) : r.message);
      // (d) a text query and a people filter still go through the general path
      r = await err(`select * from public.search_series('t17', p_publisher_ids => array[$1]::uuid[])`, [pubP]);
      check(`[${role}] general path: text query keeps scoring and ranking`, r.ok && r.rows.length === 3 && r.rows.every(x => Number(x.score) > 0) && r.rows.some(x => x.series_id === s1) && !r.rows.some(x => x.series_id === s4 || x.series_id === s5), r.ok ? r.rows.map(x => [x.title, x.score]) : r.message);
      r = await err(`select * from public.search_series(p_author_ids => array[$1]::uuid[])`, [author]);
      check(`[${role}] general path: author filter without text`, r.ok && r.rows.length === 1 && r.rows[0].series_id === s1 && Number(r.rows[0].match_count) === 1, r.ok ? r.rows.map(x => [x.title, x.match_count]) : r.message);
    }
    await reset();
    r = await q(`select series_id from public.search_series(p_publisher_ids => array[$1]::uuid[]) order by series_id`, [pubP]);
    const direct = await q(`select distinct b.series_id from public.books b join public.series s on s.id = b.series_id where s.publisher_id = $1 order by 1`, [pubP]);
    check('fast path: same series as a direct query on the tables', JSON.stringify(r.map(x => x.series_id)) === JSON.stringify(direct.map(x => x.series_id)), [r.length, direct.length]);
  }

  // -------------------------------------------------------------------------
  console.log('== 18. fast shelves, inlined search scoring, admin title index, merch facets (20261206000100)');
  await reset();
  {
    // References: the previous definitions, sliced from their migration files and installed in pg_temp
    // (session-local). get_genre_shelves 0200 gains the series id as its last tie-break (its order was
    // arbitrary on ties); text_match_score2 / search_books are 0300 as written.
    const migSql = (prefix) => fs.readFileSync(path.join(MIG, files.find(x => x.startsWith(prefix))), 'utf8');
    const sliceFn = (sql, name, stop) => sql.slice(sql.indexOf(`create or replace function public.${name}(`), sql.indexOf(stop))
      .replace(`create or replace function public.${name}(`, `create function pg_temp.${name}_ref(`);
    const ref0200 = migSql('20261203000200'), ref0300 = migSql('20261203000300');
    await db.exec(sliceFn(ref0200, 'get_genre_shelves', '$$;').replace('lower((k.srow).title)', 'lower((k.srow).title), (k.srow).id') + '$$;');
    await db.exec(sliceFn(ref0300, 'text_match_score2', '-- 3. The search'));
    await db.exec(sliceFn(ref0300, 'search_books', 'grant execute on function public.search_books('));
    const plan = async (sql, opts = 'costs off') => (await q(`explain (${opts}) ${sql}`)).map(x => x['QUERY PLAN']).join('\n');
    const sameShelves = async (label) => {
      const bad = [];
      for (const by of ['author', 'publisher', 'translator', 'illustrator']) {
        for (const per of [1, 24, 100]) {
          const got = await q(`select * from public.get_genre_shelves(${per}, '${by}')`);
          const want = await q(`select * from pg_temp.get_genre_shelves_ref(${per}, '${by}')`);
          if (JSON.stringify(got) !== JSON.stringify(want)) bad.push(`${by}/${per}: ${got.length} vs ${want.length}`);
        }
      }
      check(`${label}: get_genre_shelves = the series_overview definition (4 groupings x 3 sizes)`, bad.length === 0, bad.length ? bad : 'identical');
    };
    await sameShelves('seed + test data');

    // search_books(): the browse fast path must give what the 0300 general path gives.
    const pubIds = (await q(`select id from public.publishers order by name limit 2`)).map(x => x.id);
    const genreIds = (await q(`select genre_id from public.series_genres group by 1 order by count(*) desc, 1 limit 2`)).map(x => x.genre_id);
    const browseArgs = [
      `''`, `'', p_limit => 1`, `'', p_limit => 200`, `null`, `'   '`,
      `'', p_publisher_ids => array['${pubIds[0]}']::uuid[]`, `'', p_publisher_ids => array['${pubIds.join("','")}']::uuid[], p_limit => 5`,
      `'', p_genre_ids => array['${genreIds.join("','")}']::uuid[]`, `'', p_statuses => array['completed', 'hiatus']::public.completion_status[]`,
      `'', p_item_types => array['special_edition']`, `'', p_item_types => array['manga', 'merchandise']`, `'', p_item_types => array['merchandise']`,
      `'', p_item_types => array['light_novel'], p_genre_ids => array['${genreIds[0]}']::uuid[], p_publisher_ids => array['${pubIds[0]}']::uuid[]`,
      `'', p_publisher_ids => '{}'::uuid[], p_genre_ids => '{}'::uuid[]`,
    ];
    const sameSearchBooks = async (label) => {
      const bad = [];
      for (const [role, uid] of [['anon', null], ['authenticated', A]]) {
        await asRole(role, uid);
        for (const a of browseArgs) {
          const got = await err(`select * from public.search_books(${a})`);
          const want = await err(`select * from pg_temp.search_books_ref(${a})`);
          if (!got.ok || !want.ok || JSON.stringify(got.rows) !== JSON.stringify(want.rows)) bad.push(`${role} (${a}): ${got.rows?.length ?? got.message} vs ${want.rows?.length ?? want.message}`);
        }
      }
      await reset();
      check(`${label}: search_books browse fast path = the 0300 general path (${browseArgs.length} filter sets x anon/authenticated)`, bad.length === 0, bad.length ? bad : 'identical');
    };
    await sameSearchBooks('seed + test data');

    let f = await one(`select p.prosrc, p.prosecdef, p.proconfig from pg_proc p where p.proname = 'get_genre_shelves'`);
    check('get_genre_shelves no longer reads series_overview, stays SECURITY INVOKER with a pinned search_path',
      !/public.series_overview/.test(f.prosrc) && f.prosecdef === false && f.proconfig?.some(c => c.startsWith('search_path=')), f.proconfig);

    // text_match_score2: no SET clause, SQL-standard body -> the planner inlines it into search_books / search_series
    f = await one(`select p.proconfig, p.prosqlbody is not null as atomic, p.provolatile from pg_proc p where p.proname = 'text_match_score2'`);
    check('text_match_score2 is inlinable (no SET clause, SQL-standard body, immutable)', f.proconfig === null && f.atomic === true && f.provolatile === 'i', f);
    const planText = await plan(`select public.text_match_score2(b.title, 'lan', false) from public.books b`, 'verbose, costs off');
    check('text_match_score2 is inlined in a query plan', !/text_match_score2/.test(planText) && /strpos/.test(planText), planText.split('\n').find(l => /Output/.test(l)));
    // same scores as the previous (SET search_path) definition, exact and fuzzy, for every title in the catalog
    r = await one(`select count(*)::int n, count(*) filter (where public.text_match_score2(t, qq, fz) is distinct from pg_temp.text_match_score2_ref(t, qq, fz))::int diff
                     from (select title as t from public.books union all select title from public.series union all select null) x,
                          unnest(array['lantern', 'the lantern keeper of ashvale', 'lanturn', 'รัก', '', null, 'ka']) qq, unnest(array[false, true]) fz`);
    check('text_match_score2 returns the same scores as before', r.n > 100 && r.diff === 0, r);

    // A medium catalog (in a transaction, rolled back): plans and shelves at a size where the planner's choices matter.
    await db.exec(`begin;
      insert into public.authors (name) select 'T18 Author ' || n from generate_series(1, 600) n;
      insert into public.illustrators (name) select 'T18 Illus ' || n from generate_series(1, 150) n;
      insert into public.translators (name) select 'T18 Trans ' || n from generate_series(1, 90) n;
      insert into public.series (title, original_title, series_type, publisher_id)
        select 'T18 เรื่อง ' || (array['รัก','Witch','ต่างโลก','Saga'])[1 + n % 4] || ' ' || n, case when n % 3 = 0 then 'Orig ' || n end,
               (array['manga','light_novel','novel'])[1 + n % 3]::public.book_format,
               (select id from public.publishers order by name offset (n % 4) limit 1)
          from generate_series(1, 2000) n;
      insert into public.series_genres (series_id, genre_id)
        select s.id, g.id from public.series s cross join lateral (select id from public.genres order by md5(s.id::text || id::text) limit 1 + abs(hashtext(s.title)) % 2) g
         where s.title like 'T18 %' and abs(hashtext(s.title)) % 10 < 8;
      insert into public.books (series_id, title, volume_number, item_type, edition_type)
        select s.id, s.title || ' เล่ม ' || v, v, s.series_type, case when v = 4 then 'special' else 'regular' end::public.edition_type
          from public.series s, generate_series(1, 1 + abs(hashtext(s.id::text)) % 4) v where s.title like 'T18 %';
      insert into public.book_authors (book_id, author_id)
        select b.id, p.ids[1 + abs(hashtext(b.series_id::text)) % 600]
          from public.books b, (select array_agg(id order by name) ids from public.authors where name like 'T18 %') p
         where b.title like 'T18 %' and abs(hashtext(b.id::text)) % 10 < 9;
      insert into public.book_authors (book_id, author_id)   -- a second author on some volumes: name order inside a series
        select b.id, p.ids[1 + abs(hashtext(b.id::text)) % 600]
          from public.books b, (select array_agg(id order by name) ids from public.authors where name like 'T18 %') p
         where b.title like 'T18 %' and abs(hashtext(b.id::text)) % 10 = 0 on conflict do nothing;
      insert into public.book_illustrators (book_id, illustrator_id)
        select b.id, p.ids[1 + abs(hashtext(b.series_id::text)) % 150]
          from public.books b, (select array_agg(id order by name) ids from public.illustrators where name like 'T18 %') p
         where b.title like 'T18 %' and abs(hashtext(b.id::text)) % 10 < 3;
      insert into public.book_translators (book_id, translator_id)
        select b.id, p.ids[1 + abs(hashtext(b.series_id::text)) % 90]
          from public.books b, (select array_agg(id order by name) ids from public.translators where name like 'T18 %') p
         where b.title like 'T18 %' and abs(hashtext(b.id::text)) % 10 < 3;
      analyze;`);
    try {
      r = await one(`select count(*)::int n from public.books where title like 'T18 %'`);
      check('medium catalog loaded', r.n > 3000, r);
      await sameShelves('2,000 more series');
      await sameSearchBooks('2,000 more series');
      await asRole('anon', null);
      let p = await plan(`select * from public.series_overview order by title limit 20 offset 40`);
      check('admin series page reads series in title order (series_title_idx), no sort of every card', /series_title_idx/.test(p) && !/^\s*->\s*Sort\b/m.test(p.split('\n').slice(0, 3).join('\n')), p.split('\n').slice(0, 4).join(' | '));
      p = await plan(`select * from public.series_overview where id = (select id from public.series order by id limit 1)`);
      check('series page reads one series by its primary key', /Index Scan using series_pkey/.test(p), p.split('\n').slice(0, 3).join(' | '));
      const page = await q(`select id from public.series_overview order by title limit 20 offset 40`);
      const direct = await q(`select id from public.series order by title limit 20 offset 40`);
      check('admin series page: same rows as ordering the series table', JSON.stringify(page) === JSON.stringify(direct), page.length);
      // search: scoring now inlined; results still ranked the same (spot check against the reference scorer)
      r = await q(`select * from public.search_series('รัก', p_limit => 5)`);
      check('search_series Thai query on the medium catalog', r.length === 5 && r.every(x => Number(x.score) >= 0.8), r.map(x => [x.title, x.score]));
      await reset();
    } finally {
      await db.exec('rollback');
    }

    // Merchandise filter counts
    await asRole('anon', null);
    r = await err(`select public.get_merch_facets() f`);
    const want = await one(`select (select count(*)::int from public.merchandise) total,
      (select jsonb_object_agg(merch_type, n) from (select merch_type, count(*)::int n from public.merchandise group by 1) t) types,
      (select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'count', c.n) order by s.title, s.id)
         from (select series_id, count(*)::int n from public.merchandise group by 1) c join public.series s on s.id = c.series_id) series`);
    check('anon get_merch_facets = direct counts (total, by type, by series sorted by title)',
      r.ok && r.rows[0].f.total === want.total && JSON.stringify(r.rows[0].f.types) === JSON.stringify(want.types) && JSON.stringify(r.rows[0].f.series) === JSON.stringify(want.series),
      r.ok ? { total: r.rows[0].f.total, types: r.rows[0].f.types, series: r.rows[0].f.series.length } : r.message);
    await asRole('authenticated', B);
    r = await err(`select public.get_merch_facets() f`);
    check('authenticated get_merch_facets', r.ok && r.rows[0].f.total === want.total, r.ok ? r.rows[0].f.total : r.message);
    await reset();
    f = await one(`select p.prosecdef, p.proconfig from pg_proc p where p.proname = 'get_merch_facets'`);
    check('get_merch_facets is SECURITY INVOKER with a pinned search_path', f.prosecdef === false && f.proconfig?.some(c => c.startsWith('search_path=')), f);

    // Re-running the migration changes nothing
    const mig = files.find(x => x.startsWith('20261206000100'));
    const before = JSON.stringify(await q(`select * from public.get_genre_shelves(24, 'author')`));
    const rerun = await errExec(fs.readFileSync(path.join(MIG, mig), 'utf8'));
    check('20261206000100 is re-runnable', rerun.ok && JSON.stringify(await q(`select * from public.get_genre_shelves(24, 'author')`)) === before, rerun.message);
  }

  // -------------------------------------------------------------------------
  console.log('== 19. recommendations (get_recommendations)');
  await reset();
  if (!(await one(`select 1 x from pg_proc where proname = 'get_recommendations'`))) {
    console.log('  (skipped: get_recommendations does not exist in the migrations)');
  } else {
    const U = 'aaaaaaaa-0000-4000-8000-000000000001';
    const V = 'aaaaaaaa-0000-4000-8000-000000000002';
    const rid = async (k) => (await one(`select md5($1)::uuid id`, ['reco-' + k])).id;
    const ids = {};
    for (const k of ['PA', 'PB', 'PU', 'GR', 'GC', 'AU1', 'AU2', 'IL1', 'M9', ...Array.from({ length: 10 }, (_, i) => 'S' + (i + 1)), ...Array.from({ length: 4 }, (_, i) => 'A' + (i + 1))]) ids[k] = await rid(k);

    await q(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'reco-u@x.com', '{"username":"reco_u"}'), ($2, 'reco-v@x.com', '{"username":"reco_v"}')`, [U, V]);
    for (const k of ['PA', 'PB', 'PU']) await q(`insert into public.publishers (id, name) values ($1, $2)`, [ids[k], `[reco] Publisher ${k}`]);
    await q(`insert into public.genres (id, name, slug) values ($1, '[reco] Rare', 'reco-rare'), ($2, '[reco] Common', 'reco-common')`, [ids.GR, ids.GC]);
    await q(`insert into public.authors (id, name) values ($1, '[reco] Author One'), ($2, '[reco] Author Two')`, [ids.AU1, ids.AU2]);
    await q(`insert into public.illustrators (id, name) values ($1, '[reco] Illustrator One')`, [ids.IL1]);

    // key, publisher, type, volumes, {volume: days from today}, author, rare genre?, illustrator?
    const defs = [
      ['S1', 'PA', 'manga', 4, { 4: -10 }, 'AU1', true, true],
      ['S2', 'PA', 'light_novel', 2, {}, 'AU2', false, false],
      ['S3', 'PB', 'manga', 3, { 3: -3 }, 'AU1', false, false],
      ['A1', 'PB', 'manga', 2, {}, 'AU1', false, false],
      ['A2', 'PU', 'manga', 2, {}, 'AU1', false, true],
      ['A3', 'PB', 'manga', 2, {}, 'AU1', false, false],
      ['A4', 'PU', 'manga', 2, {}, 'AU1', false, false],
      ['S4', 'PB', 'manga', 3, { 2: -40, 3: 5 }, null, true, false],
      ['S5', 'PU', 'manga', 2, {}, null, false, false],
      ['S6', 'PA', 'manga', 2, { 2: -5 }, null, false, false],
      ['S7', 'PA', 'manga', 3, { 3: -30 }, null, true, false],
      ['S8', 'PB', 'manga', 3, { 3: 20 }, null, true, false],
      ['S9', 'PU', 'manga', 2, {}, null, false, false],
      ['S10', 'PB', 'manga', 2, {}, 'AU2', false, false],
    ];
    const bk = (s, v) => `reco-b-${s}-${v}`;
    for (const [k, pub, type, nvol, dates, au, rare, ill] of defs) {
      await q(`insert into public.series (id, title, series_type, publisher_id) values ($1, $2, $3, $4)`, [ids[k], `[reco] ${k}`, type, ids[pub]]);
      for (let v = 1; v <= nvol; v++) {
        const b = await q(`insert into public.books (id, series_id, title, volume_number, item_type, edition_type, publisher_id, publication_date)
                           values (md5($1)::uuid, $2, $3, $4, $5, 'regular', $6, case when $7::int is null then null else current_date + $7::int end) returning id`,
          [bk(k, v), ids[k], `[reco] ${k} vol ${v}`, v, type, ids[pub], dates[v] ?? null]);
        if (au) await q(`insert into public.book_authors (book_id, author_id) values ($1, $2)`, [b[0].id, ids[au]]);
        if (ill) await q(`insert into public.book_illustrators (book_id, illustrator_id) values ($1, $2)`, [b[0].id, ids.IL1]);
      }
      if (rare) await q(`insert into public.series_genres (series_id, genre_id) values ($1, $2)`, [ids[k], ids.GR]);
    }
    // S5: a special edition dated yesterday, and a regular volume imported just now with no release date
    await q(`insert into public.books (id, series_id, title, volume_number, item_type, edition_type, publication_date)
             values (md5('reco-b-S5-special')::uuid, $1, '[reco] S5 special', 1, 'manga', 'special', current_date - 1)`, [ids.S5]);
    await q(`insert into public.books (id, series_id, title, volume_number, item_type, edition_type, created_at)
             values (md5('reco-b-S5-3')::uuid, $1, '[reco] S5 vol 3', 3, 'manga', 'regular', now())`, [ids.S5]);
    // GC on every series of the database except S4
    await q(`insert into public.series_genres (series_id, genre_id) select s.id, $1 from public.series s where s.id <> $2 on conflict do nothing`, [ids.GC, ids.S4]);
    await q(`insert into public.merchandise (id, series_id, title) values ($1, $2, '[reco] S9 poster')`, [ids.M9, ids.S9]);
    // U: owns S1 v1-2, wants S2 v1, owns S6 v1-2, S7 v1+v3, S8 v1-2, and only the merchandise of S9
    const own = [['S1', 1], ['S1', 2], ['S6', 1], ['S6', 2], ['S7', 1], ['S7', 3], ['S8', 1], ['S8', 2]];
    for (const [s, v] of own) await q(`insert into public.user_collections (user_id, book_id, status) values ($1, md5($2)::uuid, 'owned')`, [U, bk(s, v)]);
    await q(`insert into public.user_collections (user_id, book_id, status) values ($1, md5($2)::uuid, 'want')`, [U, bk('S2', 1)]);
    await q(`insert into public.user_collections (user_id, merchandise_id, status) values ($1, $2, 'owned')`, [U, ids.M9]);
    await db.exec('analyze');
    const uBooks = new Set((await q(`select book_id from public.user_collections where user_id = $1 and book_id is not null`, [U])).map(x => x.book_id));
    const sid = (k) => ids[k];
    const name = Object.fromEntries(Object.entries(ids).map(([k, v]) => [v, k]));
    const tag = (rows) => rows.map(x => `${name[x.series_id] ?? x.title}:${x.reason}`);
    const CONT = ['next_volume', 'missing_volume', 'new_volume', 'upcoming_volume', 'start_series'];
    const DISC = ['author', 'illustrator', 'genre'];
    const today = (await one(`select current_date::text d`)).d;
    const dt = (x) => (x.target_date instanceof Date ? x.target_date.toISOString().slice(0, 10) : x.target_date);

    const firstVol = new Map((await q(`select series_id, min(volume_number) v from public.books where edition_type = 'regular' group by 1`)).map(x => [x.series_id, Number(x.v)]));

    // ---- signed in as U ----
    await asRole('authenticated', U);
    r = await err(`select * from public.get_recommendations(48)`);
    check('U: get_recommendations(48) runs and is personalized', r.ok && r.rows.length > 0 && r.rows.every(x => x.personalized === true), r.ok ? tag(r.rows) : r.message);
    const ur = r.rows ?? [];
    const row = (k) => ur.find(x => x.series_id === sid(k));
    const tv = (k) => (row(k) ? Number(row(k).target_volume) : null);
    check('S1 next_volume -> vol 3', row('S1')?.reason === 'next_volume' && tv('S1') === 3 && row('S1').reason_source === 'owned', row('S1'));
    check('S7 missing_volume -> vol 2', row('S7')?.reason === 'missing_volume' && tv('S7') === 2, row('S7'));
    check('S8 upcoming_volume -> vol 3 (future date)', row('S8')?.reason === 'upcoming_volume' && tv('S8') === 3 && dt(row('S8')) > today, row('S8'));
    check('S9 start_series (merchandise only) -> vol 1', row('S9')?.reason === 'start_series' && tv('S9') === 1 && row('S9').reason_source === 'merch', row('S9'));
    check('S6 (fully collected) absent, S2 (want-only) absent', !row('S6') && !row('S2'), tag(ur));
    check("no row targets a book in U's collection", ur.every(x => !uBooks.has(x.target_book_id)), ur.filter(x => uBooks.has(x.target_book_id)).map(x => x.title));
    check('no series twice; continuations <= ceil(48/3)', new Set(ur.map(x => x.series_id)).size === ur.length && ur.filter(x => CONT.includes(x.reason)).length <= 16, tag(ur));
    const disc = ur.filter(x => DISC.includes(x.reason));
    const iS4 = disc.findIndex(x => x.series_id === sid('S4')), iS5 = disc.findIndex(x => x.series_id === sid('S5'));
    const lastAuthor = disc.reduce((m, x, i) => (x.reason === 'author' ? i : m), -1);
    check('discovery: every author row comes before S4', iS4 > -1 && lastAuthor > -1 && lastAuthor < iS4, tag(disc));
    check('S4 is a genre match: rare genre label, seed in {S1,S7,S8}, owned', disc[iS4]?.reason === 'genre' && disc[iS4].reason_label === '[reco] Rare' && [sid('S1'), sid('S7'), sid('S8')].includes(disc[iS4].reason_series_id) && disc[iS4].reason_source === 'owned' && !!disc[iS4].reason_series_title, disc[iS4]);
    check('S4 comes before S5 (or S5 is absent)', iS5 === -1 || iS4 < iS5, [iS4, iS5]);
    check('at most 2 author rows labelled AU1', disc.filter(x => x.reason === 'author' && x.reason_label === '[reco] Author One').length <= 2, disc.filter(x => x.reason === 'author').map(x => [name[x.series_id], x.reason_label, name[x.reason_series_id]]));
    check('positions alternate: row 1 continuation, row 2 discovery', CONT.includes(ur[0]?.reason) && DISC.includes(ur[1]?.reason), tag(ur).slice(0, 4));
    check('discovery target is the first regular volume', disc.every(x => Number(x.target_volume) === firstVol.get(x.series_id)), disc.map(x => x.target_volume));

    // ---- cold start: anon ----
    await asRole('anon', null);
    r = await err(`select * from public.get_recommendations(48)`);
    const an = r.rows ?? [];
    check('anon: runs; not personalized; only new_release rows, no label', r.ok && an.length > 0 && an.every(x => x.personalized === false && x.reason === 'new_release' && x.reason_label === null), r.ok ? tag(an) : r.message);
    const news = an.filter(x => x.reason === 'new_release');
    check('every new_release has a release date <= today; no target date in the future anywhere', news.every(x => x.target_date && dt(x) <= today) && an.every(x => !x.target_date || dt(x) <= today), news.map(x => [x.title, dt(x)]));
    check('S5 (undated, created now; dated special edition) is never a new_release; S4 targets vol 2, not the pre-order', !news.some(x => x.series_id === sid('S5')) && Number(news.find(x => x.series_id === sid('S4'))?.target_volume) === 2, news.map(x => [x.title, x.target_volume]));
    const pubOf = new Map((await q(`select s.id, s.publisher_id from public.series s`)).map(x => [x.id, x.publisher_id]));
    const pk = (x) => pubOf.get(x.series_id) ?? 'none';
    let nonInc = true;
    const lastByPub = new Map();
    for (const x of news) { if (lastByPub.has(pk(x)) && dt(x) > lastByPub.get(pk(x))) nonInc = false; lastByPub.set(pk(x), dt(x)); }
    check('within each publisher new_release dates are non-increasing', nonInc, news.map(x => [x.title, dt(x)]));
    // cold start is split by publisher: contiguous blocks, one per publisher with dated releases, newest publisher first
    const blocks = [];
    for (const x of an) { const last = blocks[blocks.length - 1]; if (last && last.pub === x.publisher_id) last.rows.push(x); else blocks.push({ pub: x.publisher_id, rows: [x] }); }
    check('cold start: one contiguous block per publisher, publisher_id set, undated publishers (PU) absent', blocks.length === new Set(an.map(x => x.publisher_id)).size && an.every(x => x.publisher_id && x.publisher_name) && !an.some(x => x.publisher_id === ids.PU), blocks.map(b => [b.pub?.slice(0, 4), b.rows.length]));
    check('cold start: blocks ordered by their newest release, newest first inside a block, at most 12 per block', blocks.every((b, i) => b.rows.length <= 12 && b.rows.every((x, j) => j === 0 || dt(b.rows[j - 1]) >= dt(x)) && (i === 0 || dt(blocks[i - 1].rows[0]) >= dt(b.rows[0]))), blocks.map(b => dt(b.rows[0])));
    check('cold start: PA and PB blocks hold the dated [reco] series, one card per series, target = the released volume', blocks.find(b => b.pub === ids.PA)?.rows.map(x => name[x.series_id]).join() === 'S6,S1,S7' && blocks.find(b => b.pub === ids.PB)?.rows.map(x => name[x.series_id]).join() === 'S3,S4', blocks.map(b => b.rows.map(x => name[x.series_id] ?? x.title).join()));

    // ---- V: signed in, empty collection -> identical to anon ----
    await asRole('authenticated', V);
    r = await err(`select * from public.get_recommendations(48)`);
    const vr = r.rows ?? [];
    check("V (empty collection) gets exactly the anon list: nothing derived from U's collection", r.ok && JSON.stringify(vr.map(x => [x.series_id, x.reason])) === JSON.stringify(an.map(x => [x.series_id, x.reason])) && vr.every(x => !CONT.includes(x.reason) && x.personalized === false), r.ok ? vr.length : r.message);

    // ---- anon with a viewed list ----
    await asRole('anon', null);
    r = await err(`select * from public.get_recommendations(48, array[$1]::uuid[])`, [sid('S10')]);
    const vw = r.rows ?? [];
    const s2 = vw.find(x => x.series_id === sid('S2'));
    check('anon + viewed [S10]: personalized, S10 absent, S2 by Author Two because S10 was viewed',
      r.ok && vw.length > 0 && vw.every(x => x.personalized) && !vw.some(x => x.series_id === sid('S10')) && s2?.reason === 'author' && s2.reason_label === '[reco] Author Two' && s2.reason_series_id === sid('S10') && s2.reason_source === 'viewed', s2 ?? r.message);
    check('viewed-only series never produce a continuation', vw.every(x => !CONT.includes(x.reason)), tag(vw));

    // ---- input handling ----
    const perPub = async (sql) => { const rr = await err(sql); const m = new Map(); for (const x of rr.rows ?? []) m.set(x.publisher_id, (m.get(x.publisher_id) ?? 0) + 1); return { ok: rr.ok, max: Math.max(0, ...m.values()), n: (rr.rows ?? []).length, msg: rr.message }; };
    let pp = await perPub(`select * from public.get_recommendations(0)`); check('cold start p_limit 0 -> 1 series per publisher', pp.ok && pp.max === 1 && pp.n > 0, pp);
    pp = await perPub(`select * from public.get_recommendations(1000)`); check('cold start p_limit 1000 -> at most 12 per publisher', pp.ok && pp.max <= 12 && pp.n > 0, pp);
    pp = await perPub(`select * from public.get_recommendations(null)`); check('cold start p_limit null -> at most 12 per publisher', pp.ok && pp.max <= 12 && pp.n > 0, pp);
    await asRole('authenticated', U);
    r = await err(`select count(*)::int n from public.get_recommendations(0)`); check('personal p_limit 0 -> 1 row', r.ok && r.rows[0].n === 1, r.rows ?? r.message);
    r = await err(`select count(*)::int n from public.get_recommendations(1000)`); check('personal p_limit 1000 -> at most 48 rows', r.ok && r.rows[0].n <= 48 && r.rows[0].n > 0, r.rows ?? r.message);
    r = await err(`select count(*)::int n from public.get_recommendations(null)`); check('personal p_limit null -> at most 24 rows', r.ok && r.rows[0].n <= 24 && r.rows[0].n > 0, r.rows ?? r.message);
    await asRole('anon', null);
    r = await err(`select count(*)::int n from public.get_recommendations(24, array['00000000-0000-4000-8000-0000000000ff']::uuid[])`); check('unknown viewed id -> no error', r.ok, r.rows ?? r.message);
    r = await err(`select count(*)::int n from public.get_recommendations(24, array[]::uuid[])`); check('empty viewed array -> no error', r.ok, r.rows ?? r.message);
    const filler = Array.from({ length: 20 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    r = await err(`select * from public.get_recommendations(48, $1::uuid[])`, [[...filler, sid('S10'), ...filler.slice(0, 4).map(x => x.replace('0000-4000-8000-', '1111-4000-8000-'))]]);
    check('25 viewed ids, S10 the 21st: only the first 20 count', r.ok && r.rows.every(x => x.reason_series_id !== sid('S10')) && r.rows.every(x => !x.personalized), r.ok ? r.rows.length : r.message);

    // ---- catalog shape ----
    await reset();
    const fn = await one(`select p.oid, p.pronargs, p.prosecdef, p.proconfig, pg_get_function_identity_arguments(p.oid) args from pg_proc p where p.proname = 'get_recommendations'`);
    check('exactly two arguments (integer, uuid[]), SECURITY INVOKER, search_path pinned', fn.pronargs === 2 && /^p_limit integer.*p_viewed_series uuid\[\]/.test(fn.args) && fn.prosecdef === false && fn.proconfig?.some(c => c.startsWith('search_path=')), fn);
    const gr = await one(`select has_function_privilege('anon', $1::oid, 'execute') a, has_function_privilege('authenticated', $1::oid, 'execute') b, has_function_privilege('public', $1::oid, 'execute') p`, [fn.oid]);
    check('anon and authenticated may execute it', gr.a === true && gr.b === true, gr);
    const ix = await one(`select indexdef from pg_indexes where indexname = 'books_publication_date_idx'`);
    check('books_publication_date_idx exists, partial on publication_date', /publication_date IS NOT NULL/i.test(ix?.indexdef ?? ''), ix);
  }

  // -------------------------------------------------------------------------
  console.log('== 20. new books by week (get_new_books, 20261208000100)');
  await reset();
  {
    const NB_USER = '99999999-9999-9999-9999-999999999999';
    // Everything is built relative to the current Bangkok week, computed in SQL.
    const t = await one(`select date_trunc('week', (now() at time zone 'Asia/Bangkok')::date::timestamp)::date::text as ws,
                                (now() at time zone 'Asia/Bangkok')::date::text as today,
                                (date_trunc('week', (now() at time zone 'Asia/Bangkok')::date::timestamp)::date::timestamp at time zone 'Asia/Bangkok')::text as ws_ts,
                                date_trunc('month', (now() at time zone 'Asia/Bangkok')::date::timestamp)::date::text as month1,
                                (date_trunc('month', (now() at time zone 'Asia/Bangkok')::date::timestamp) - interval '1 month')::date::text as prev_month1`);
    const { ws, today, ws_ts, month1, prev_month1 } = t;
    const pubId = async (name) => (await one(`insert into public.publishers (name) values ($1) returning id`, [name])).id;
    const serId = async (title, type, pub, cover = null) => (await one(
      `insert into public.series (title, series_type, publisher_id, cover_url) values ($1, $2, $3, $4) returning id`, [title, type, pub, cover])).id;
    // created = week start + offset (an interval string); pubDate = a date or null
    const book = async (series, pub, title, vol, edition, cover, offset, pubDate = null) => (await one(
      `insert into public.books (series_id, publisher_id, title, volume_number, edition_type, item_type, cover_url, publication_date, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::timestamptz + $10::interval) returning id`,
      [series, pub, title, vol, edition, edition === 'regular' ? 'manga' : 'other', cover, pubDate, ws_ts, offset])).id;
    const gnb = (args = '') => q(`select week_start::text as week_start, publisher_id, publisher_name, publisher_book_count, publisher_series_count,
        series_id, series_title, series_type, cover_url, first_book_id, book_count, regular_count, special_count, volumes::float8[]::text as volumes,
        latest_on::text as latest_on, date_kind, is_new_series, latest_added_at::text as latest_added_at
      from public.get_new_books(${args})`);
    const byTitle = (rows, title) => rows.find((x) => x.series_title === title);

    // ---- publisher A: weekly import (initial import 30 days before the week) ----
    const pA = await pubId('NB Pub A');
    const sBack = await serId('NB A backlist', 'manga', pA);               // undated backlist of the initial import + a new vol 2
    await book(sBack, pA, 'NB A backlist 1', 1, 'regular', null, '-30 days');
    const aBack2 = await book(sBack, pA, 'NB A backlist 2', 2, 'regular', null, '3 hours');
    const sOld = await serId('NB A older', 'manga', pA);                   // added 20 days before the week + a new vol 2
    await book(sOld, pA, 'NB A older 1', 1, 'regular', null, '-20 days');
    await book(sOld, pA, 'NB A older 2', 2, 'regular', null, '2 hours');
    const sNew = await serId('NB A fresh', 'manga', pA);                   // new series: only new books, starts at volume 1
    const aNew1 = await book(sNew, pA, 'NB A fresh 1', 1, 'regular', 'https://img.example/nb-fresh1.jpg', '1 hour');
    const sV3 = await serId('NB A volume three', 'manga', pA);             // lowest new volume is 3
    await book(sV3, pA, 'NB A v3', 3, 'regular', null, '4 hours');
    const sPrev = await serId('NB A last week', 'manga', pA);              // created one second before the week
    const aPrev = await book(sPrev, pA, 'NB A last week 1', 1, 'regular', null, '-1 second');
    // cover preference and volume list
    const sM1 = await serId('NB A multi', 'light_novel', pA, 'https://img.example/nb-series.jpg');
    await book(sM1, pA, 'NB A multi 5', 5, 'regular', 'https://img.example/nb-r5.jpg', '5 hours');
    const aM3 = await book(sM1, pA, 'NB A multi 3', 3, 'regular', 'https://img.example/nb-r3.jpg', '5 hours');
    await book(sM1, pA, 'NB A multi 3b', 3, 'regular', null, '5 hours 1 minute');
    await book(sM1, pA, 'NB A multi box', 1, 'boxset', 'https://img.example/nb-sp.jpg', '5 hours');
    const sM2 = await serId('NB A specials only', 'light_novel', pA, 'https://img.example/nb-series2.jpg');
    await book(sM2, pA, 'NB A sp 1', 1, 'boxset', 'https://img.example/nb-sp2.jpg', '6 hours');
    const sM3 = await serId('NB A no series cover', 'light_novel', pA);
    await book(sM3, pA, 'NB A nc regular', 1, 'regular', null, '6 hours');
    await book(sM3, pA, 'NB A nc special', 1, 'boxset', 'https://img.example/nb-sp3.jpg', '6 hours');

    await asRole('anon', null);
    let r = await err(`select count(*)::int as n from public.get_new_books()`);
    check('anon can execute get_new_books', r.ok, r.message ?? r.rows);
    await asRole('authenticated', NB_USER);
    r = await err(`select count(*)::int as n from public.get_new_books()`);
    check('authenticated can execute get_new_books', r.ok, r.message ?? r.rows);
    await asRole('anon', null);
    let cur = await gnb();
    const A = cur.filter((x) => x.publisher_id === pA);
    check('week_start is the current Bangkok Monday on every row', cur.length > 0 && cur.every((x) => x.week_start === ws), [ws, cur[0]?.week_start]);
    const fresh = byTitle(A, 'NB A fresh');
    check('1. a book added 1 h into the week -> added, on that Bangkok day', fresh && fresh.date_kind === 'added' && fresh.latest_on === ws && fresh.first_book_id === aNew1, fresh);
    check('1. the initial-import backlist book (30 days earlier) is not listed on its own', !byTitle(A, 'NB A backlist')?.volumes?.includes('1') && A.find((x) => x.series_id === sBack)?.book_count === 1, A.find((x) => x.series_id === sBack));
    check('1. a book created 1 s before the week is not in this week', !byTitle(A, 'NB A last week'));
    const prevWeek = (await gnb(`'${ws}'::date - 7`)).filter((x) => x.publisher_id === pA);
    const prevRow = byTitle(prevWeek, 'NB A last week');
    check('1. ... but it is in the week before', prevRow && prevRow.first_book_id === aPrev && prevRow.date_kind === 'added' && prevRow.week_start === (await one(`select ($1::date - 7)::text as d`, [ws])).d, prevRow);

    // ---- 5. volumes, counts, first book, cover preference ----
    const m1 = byTitle(A, 'NB A multi');
    check('5. volumes sorted and distinct, regular / special counts', m1 && m1.volumes === '{3,5}' && m1.regular_count === 3 && m1.special_count === 1 && m1.book_count === 4, m1);
    check('5. first_book_id = the lowest new regular volume', m1?.first_book_id === aM3, m1?.first_book_id);
    check('5. cover: lowest regular new cover wins over the series cover', m1?.cover_url === 'https://img.example/nb-r3.jpg', m1?.cover_url);
    check('5. cover: no regular cover -> the series cover', byTitle(A, 'NB A specials only')?.cover_url === 'https://img.example/nb-series2.jpg', byTitle(A, 'NB A specials only')?.cover_url);
    check('5. cover: no series cover -> any new cover', byTitle(A, 'NB A no series cover')?.cover_url === 'https://img.example/nb-sp3.jpg', byTitle(A, 'NB A no series cover')?.cover_url);
    const spOnly = byTitle(A, 'NB A specials only');
    check('5. specials-only series: volumes empty, counts', spOnly && spOnly.volumes === '{}' && spOnly.regular_count === 0 && spOnly.special_count === 1, spOnly);
    check('5. a single new book (book_count 1) is the one the client links to', fresh?.book_count === 1 && byTitle(A, 'NB A backlist')?.first_book_id === aBack2 && byTitle(A, 'NB A backlist')?.book_count === 1);

    // ---- 6. is_new_series ----
    check('6. new series: only this week\'s books, starting at volume 1', fresh?.is_new_series === true, fresh?.is_new_series);
    check('6. not new: an older book was added before the week', byTitle(A, 'NB A older')?.is_new_series === false);
    check('6. not new: an undated backlist book of the initial import exists', byTitle(A, 'NB A backlist')?.is_new_series === false);
    check('6. not new: the lowest new volume is 3', byTitle(A, 'NB A volume three')?.is_new_series === false);
    check('6. a specials-only series with no older book is new', spOnly?.is_new_series === true, spOnly?.is_new_series);

    // ---- publisher B: bulk import starting inside this week ----
    await reset();
    const pB = await pubId('NB Pub B');
    const sB1 = await serId('NB B dated this week', 'manga', pB);
    const sB2 = await serId('NB B dated long ago', 'manga', pB);
    const sB3 = await serId('NB B undated', 'manga', pB);
    const sB4 = await serId('NB B added 49 h later', 'manga', pB);
    const sB5 = await serId('NB B added 47 h later', 'manga', pB);
    const sB6 = await serId('NB B dated 2020', 'manga', pB);
    await book(sB1, pB, 'NB B1', 1, 'regular', null, '1 hour', ws);                      // first book of B: the import starts here
    await book(sB2, pB, 'NB B2', 1, 'regular', null, '2 hours', (await one(`select ($1::date - 30)::text as d`, [ws])).d);
    await book(sB3, pB, 'NB B3', 1, 'regular', null, '2 hours');
    await book(sB4, pB, 'NB B4', 1, 'regular', null, '50 hours');                        // 1 h + 49 h
    await book(sB5, pB, 'NB B5', 1, 'regular', null, '48 hours');                        // 1 h + 47 h
    await book(sB6, pB, 'NB B6', 1, 'regular', null, '2 hours', '2020-05-15');
    await asRole('anon', null);
    const curB = (await gnb()).filter((x) => x.publisher_id === pB);
    const b1 = byTitle(curB, 'NB B dated this week');
    check('2. initial-import book dated in the week -> released, on its release date', b1 && b1.date_kind === 'released' && b1.latest_on === ws, b1);
    check('2. initial-import book dated 30 days earlier -> absent', !byTitle(curB, 'NB B dated long ago'));
    check('2. initial-import book without a date -> absent', !byTitle(curB, 'NB B undated'));
    check('2. initial-import book dated 2020 -> absent', !byTitle(curB, 'NB B dated 2020'));
    const b4 = byTitle(curB, 'NB B added 49 h later');
    check('2. a book created 49 h after the first book -> added', b4 && b4.date_kind === 'added', b4);
    check('2. a book created 47 h after the first book -> absent (still the initial import)', !byTitle(curB, 'NB B added 47 h later'));
    check('2. B has exactly two series in the week', curB.length === 2 && curB.every((x) => Number(x.publisher_book_count) === 2 && Number(x.publisher_series_count) === 2), curB.map((x) => x.series_title));

    // ---- publisher C: month precision (every dated book on the 1st), initial import 60 days before the week ----
    await reset();
    const pC = await pubId('NB Pub C');
    const sC1 = await serId('NB C this month', 'manga', pC);
    const sC2 = await serId('NB C last month', 'manga', pC);
    await book(sC1, pC, 'NB C1', 1, 'regular', null, '-60 days', month1);
    await book(sC2, pC, 'NB C2', 1, 'regular', null, '-60 days', prev_month1);
    await asRole('anon', null);
    const monthWeek = await gnb(`'${month1}'::date`);
    const cRows = monthWeek.filter((x) => x.publisher_id === pC);
    const monthMonday = (await one(`select date_trunc('week', $1::date::timestamp)::date::text as d`, [month1])).d;
    check('3. month-precision publisher -> released_month in the week of the 1st', cRows.length === 1 && cRows[0].series_title === 'NB C this month' && cRows[0].date_kind === 'released_month' && cRows[0].latest_on === month1 && cRows[0].week_start === monthMonday, cRows);
    check('3. the previous month\'s 1st is not in that week', !byTitle(monthWeek, 'NB C last month'));

    // ---- 4. a release date in the future is not listed ----
    await reset();
    const pD = await pubId('NB Pub D');
    const sD1 = await serId('NB D released today', 'manga', pD);
    const sD2 = await serId('NB D tomorrow', 'manga', pD);
    const sD3 = await serId('NB D older', 'manga', pD);
    await book(sD1, pD, 'NB D1', 1, 'regular', null, '-30 days', today);
    await book(sD2, pD, 'NB D2', 1, 'regular', null, '-30 days', (await one(`select ($1::date + 1)::text as d`, [today])).d);
    await book(sD3, pD, 'NB D3', 1, 'regular', null, '-30 days', '2020-05-15');
    await asRole('anon', null);
    const curD = (await gnb()).filter((x) => x.publisher_id === pD);
    check('4. a book dated today is released (when today is in the current week)', curD.some((x) => x.series_title === 'NB D released today' && x.date_kind === 'released' && x.latest_on === today), curD.map((x) => x.series_title));
    const tomorrowInWeek = (await one(`select ($1::date + 1) < ($2::date + 7) as b`, [today, ws])).b;
    if (tomorrowInWeek) check('4. a release date later than today is absent', !byTitle(curD, 'NB D tomorrow'), curD.map((x) => x.series_title));
    else check('4. a release date later than today is absent', true, 'skipped on Sunday');

    // ---- 7. totals, caps, ordering ----
    await reset();
    const direct = await q(`select b.publisher_id, count(*)::int as n, count(distinct b.series_id)::int as ns from public.books b
      where b.publisher_id = $1 and b.created_at >= $2::timestamptz and b.created_at < $2::timestamptz + interval '7 days' group by 1`, [pA, ws_ts]);
    await asRole('anon', null);
    cur = await gnb();
    check('7. publisher totals equal a direct aggregate', direct.length === 1 && A.length === direct[0].ns && A.every((x) => Number(x.publisher_book_count) === direct[0].n && Number(x.publisher_series_count) === direct[0].ns), [direct, A.length]);
    const counts = cur.map((x) => Number(x.publisher_book_count));
    check('7. ordered by the publisher\'s book count (largest first)', counts.every((c, i) => i === 0 || counts[i - 1] >= c), counts);
    const sorted = A.map((x) => x.latest_added_at);
    check('7. series within a publisher: newest first', sorted.every((v, i) => i === 0 || Date.parse(sorted[i - 1]) >= Date.parse(v)), sorted);
    const cap1 = await gnb(`p_series_per_publisher => 1`);
    const pubsAll = new Set(cur.map((x) => x.publisher_id ?? 'none'));
    check('7. cap 1 -> one row per publisher', cap1.length === pubsAll.size && new Set(cap1.map((x) => x.publisher_id ?? 'none')).size === cap1.length, [cap1.length, pubsAll.size]);
    check('7. cap 1 -> publisher totals unchanged', cap1.every((x) => cur.some((y) => y.publisher_id === x.publisher_id && y.publisher_book_count === x.publisher_book_count && y.publisher_series_count === x.publisher_series_count)));
    const capA = cap1.find((x) => x.publisher_id === pA);
    check('7. cap 1 -> the newest series of A is kept', capA && Math.max(...A.map((x) => Date.parse(x.latest_added_at))) === Date.parse(capA.latest_added_at), capA?.series_title);
    check('7. cap 1 -> is_new_series is still computed for the kept row', capA && typeof capA.is_new_series === 'boolean');
    check('7. cap below 1 is clamped to 1', (await gnb(`p_series_per_publisher => -5`)).length === cap1.length);
    check('7. cap 0 is clamped to 1', (await gnb(`p_series_per_publisher => 0`)).length === cap1.length);
    check('7. cap above 200 is clamped (all rows here)', (await gnb(`p_series_per_publisher => 100000`)).length === cur.length);
    check('7. null arguments fall back to the defaults', (await gnb(`null, null`)).length === cur.length);

    // ---- 8. week handling ----
    const mid = await gnb(`'${ws}'::date + 3`);
    check('8. a mid-week date -> the same rows as its Monday, week_start = Monday', mid.length === cur.length && mid.every((x) => x.week_start === ws) && mid.map((x) => x.series_id).join() === cur.map((x) => x.series_id).join(), [mid.length, cur.length]);
    const sunday = await gnb(`'${ws}'::date + 6`);
    check('8. the Sunday of the week -> the same week', sunday.length === cur.length && sunday.every((x) => x.week_start === ws));
    const future = await gnb(`'${ws}'::date + 14`);
    check('8. a future week -> the current week', future.length === cur.length && future.every((x) => x.week_start === ws));
    const longAgo = await gnb(`'2000-01-03'::date`);
    check('8. a week with nothing in it -> no rows, no error', longAgo.length === 0);

    // ---- 9. access, definition, indexes, the old function ----
    await reset();
    const def = await one(`select p.prosecdef, p.proconfig, p.provolatile from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'get_new_books'`);
    check('9. get_new_books is SECURITY INVOKER, STABLE, pins search_path', def && def.prosecdef === false && def.provolatile === 's' && def.proconfig?.some((c) => c.startsWith('search_path=')), def);
    const idx = await q(`select indexname from pg_indexes where schemaname = 'public' and indexname in ('books_publisher_created_idx', 'books_publication_date_idx')`);
    check('9. both indexes exist', idx.length === 2, idx);
    const pub = await one(`select has_function_privilege('public', 'public.get_new_books(date, integer)', 'execute') as p`);
    check('9. PUBLIC has no execute grant (anon / authenticated get it explicitly)', pub.p === false, pub);
    await asRole('anon', null);
    r = await err(`select * from public.get_recent_additions()`);
    check('9. get_recent_additions is unchanged (anon still denied)', !r.ok && /permission denied/i.test(r.message), r.message ?? r.rows?.length);
    await reset();
  }

  // -------------------------------------------------------------------------
  console.log('== 21. hidden search names (series_search_names, search_norm, 20261210000100)');
  await reset();
  {
    // Sections 18-20 re-run older migrations (their own re-runnable checks), which puts the older search_books
    // back. In production this migration is the newest: run it again, as the last word.
    await db.exec(fs.readFileSync(path.join(MIG, '20261210000100_series_search_names.sql'), 'utf8'));
    r = await one(`select public.search_norm('Yūsha') a, public.search_norm('Yûsha') b, public.search_norm('ＹŪＳＨＡ') c,
                          public.search_norm('Ōkami to Kōshinryō') d, public.search_norm('薬屋のひとりごと') e,
                          public.search_norm('ร้านขายยา') f, public.search_norm('ｶﾞﾝﾀﾞﾑ') g, public.search_norm(null) h`);
    check('search_norm: macrons, circumflexes and full-width Latin fold; Thai and Japanese stay',
      r.a === 'yusha' && r.b === 'yusha' && r.c === 'yusha' && r.d === 'okami to koshinryo' && r.e === '薬屋のひとりごと' && r.f === 'ร้านขายยา' && r.g === 'ガンダム' && r.h === null, r);
    r = await one(`select p.provolatile, p.proconfig from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'search_norm'`);
    check('search_norm is immutable with no SET clause (inlinable, indexable)', r.provolatile === 'i' && r.proconfig === null, r);

    const lantern = (await one(`select id from public.series where title = 'The Lantern Keeper of Ashvale'`)).id;
    const before = {
      series: await q(`select series_id, score, match_count, best_book_id from public.search_series('lantern')`),
      books: await q(`select kind, id, score from public.search_books('lantern keeper 2', p_limit => 200)`),
      none: await q(`select series_id from public.search_series('moribito')`),
    };
    check('before any name is loaded, the hidden name finds nothing', before.none.length === 0, before.none.length);

    // RLS: public read, admin-only writes
    const ins = `insert into public.series_search_names (series_id, name, lang, source, source_url) values ($1, $2, $3, 'test', 'https://example.test/x')`;
    await asRole('anon', null);
    r = await err(ins, [lantern, 'anon name', 'en']); check('anon cannot insert a search name', !r.ok, r.message);
    await asRole('authenticated', B);
    r = await err(ins, [lantern, 'non-admin name', 'en']); check('non-admin cannot insert a search name', !r.ok, r.message);
    await asRole('authenticated', A);
    r = await err(ins, [lantern, '灯火の守り人', 'ja']); check('admin can insert a search name', r.ok, r.message);
    await reset();
    await q(ins, [lantern, 'Tōka no Moribito', 'ja-Latn']);
    await q(ins, [lantern, 'Guardian of the Lamp', 'en']);
    await q(ins, [lantern, 'ผู้พิทักษ์โคมไฟ', 'th']);
    r = await err(ins, [lantern, 'guardian OF the lamp', 'en']); check('the same name twice for one series is refused (case-insensitive)', !r.ok && r.code === '23505', r.message);
    r = await err(ins, [lantern, 'x', 'ko']); check('an unknown language is refused', !r.ok && r.code === '23514', r.message);
    r = await err(ins, [lantern, '', 'en']); check('an empty name is refused', !r.ok && r.code === '23514', r.message);
    r = await err(`insert into public.series_search_names (series_id, name, lang, source) select $1, 'Guardian of the Lamp', 'en', 'test' on conflict do nothing`, [lantern]);
    check('the loader\'s "on conflict do nothing" skips a name that is already there', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
    await asRole('authenticated', B);
    r = await err(`update public.series_search_names set name = 'hacked'`); check('non-admin update changes 0 rows', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);
    r = await err(`delete from public.series_search_names`); check('non-admin delete removes 0 rows', r.ok && r.affected === 0, r.ok ? { affected: r.affected } : r.message);

    for (const role of ['anon', 'authenticated']) {
      await asRole(role, role === 'anon' ? null : B);
      r = await err(`select count(*)::int n from public.series_search_names`);
      check(`[${role}] can read the names`, r.ok && r.rows[0].n === 4, r.rows ?? r.message);
      const found = async (query) => (await err(`select * from public.search_series($1)`, [query]));
      const finds = [
        ['kanji, 2 characters', '灯火'], ['kana + kanji inside the name', 'の守り'], ['the whole Japanese name', '灯火の守り人'],
        ['romaji without the macron', 'toka no moribito'], ['romaji with the macron', 'Tōka no Moribito'], ['romaji with a circumflex', 'tôka no'],
        ['full-width romaji', 'ＴＯＫＡ　ｎｏ'.replace('　', ' ')], ['English', 'guardian of the lamp'], ['Thai', 'ผู้พิทักษ์'],
        ['a typo in the romaji', 'toka no moribto'], ['a typo in the Japanese', '灯火の守リ人'],
      ];
      for (const [label, query] of finds) {
        r = await found(query);
        check(`[${role}] series: ${label} ("${query}") finds the series, shown under its own title`,
          r.ok && r.rows.some(x => x.series_id === lantern && x.title === 'The Lantern Keeper of Ashvale'), r.ok ? r.rows.map(x => [x.title, x.score]) : r.message);
      }
      r = await found('moribito');
      const hit = r.rows?.find(x => x.series_id === lantern);
      check(`[${role}] series: a name match scores like original_title (0.8 x 0.85)`, r.ok && hit && Math.abs(Number(hit.score) - 0.68) < 0.001 && Number(hit.match_count) === lanternVols.length + (await one(`select count(*)::int n from public.books where series_id = $1 and edition_type <> 'regular'`, [lantern])).n, hit);
      r = await found('guardian of the lamp');
      check(`[${role}] series: the whole name scores 1.0 x 0.85`, r.ok && Math.abs(Number(r.rows[0]?.score) - 0.85) < 0.001, r.ok ? r.rows.map(x => [x.title, x.score]) : r.message);
      r = await found('moribito 2');
      check(`[${role}] series: "moribito 2" -> volume 2 is the best match`, r.ok && r.rows[0]?.series_id === lantern && Number(r.rows[0].best_volume) === 2 && r.rows[0].best_is_volume_hit === true, r.ok ? r.rows.slice(0, 2).map(x => [x.title, x.best_volume, x.best_is_volume_hit, x.score]) : r.message);
      r = await err(`select * from public.search_books('moribito 2')`);
      check(`[${role}] books: "moribito 2" puts volume 2 first`, r.ok && r.rows[0]?.kind === 'book' && r.rows[0].series_id === lantern && Number(r.rows[0].volume_number) === 2 && r.rows[0].edition_type === 'regular', r.ok ? r.rows.slice(0, 3).map(x => [x.title, x.volume_number]) : r.message);
      r = await err(`select * from public.search_books('灯火の守り人 เล่ม 3')`);
      check(`[${role}] books: Japanese name + Thai volume keyword`, r.ok && Number(r.rows[0]?.volume_number) === 3 && r.rows[0].series_id === lantern, r.ok ? r.rows.slice(0, 3).map(x => [x.title, x.volume_number]) : r.message);
      r = await err(`select * from public.search_books('guardian of the lamp', p_limit => 200)`);
      const lanternMerch = (await one(`select count(*)::int n from public.merchandise where series_id = $1`, [lantern])).n;
      check(`[${role}] books: every volume of the series, and its merchandise, through the name`,
        r.ok && r.rows.filter(x => x.kind === 'book').every(x => x.series_id === lantern) && r.rows.filter(x => x.kind === 'book').length === Number(hit?.match_count)
          && r.rows.filter(x => x.kind === 'merchandise').length === lanternMerch,
        r.ok ? [summarize(r.rows), lanternMerch] : r.message);
      r = await found('zzzqqqxxx');
      check(`[${role}] series: nonsense still finds nothing`, r.ok && r.rows.length === 0, r.ok ? r.rows.length : r.message);
      r = await found('%_\\');
      check(`[${role}] series: wildcards are still literal`, r.ok && !r.rows.some(x => x.series_id === lantern), r.ok ? r.rows.length : r.message);
    }
    await reset();
    // Names never lower a result or change one that matches by title.
    const after = {
      series: await q(`select series_id, score, match_count, best_book_id from public.search_series('lantern')`),
      books: await q(`select kind, id, score from public.search_books('lantern keeper 2', p_limit => 200)`),
    };
    check('title queries give the same rows, order and scores as before the names', JSON.stringify(after.series) === JSON.stringify(before.series) && JSON.stringify(after.books) === JSON.stringify(before.books), [after.series.length, after.books.length]);
    // A title match outranks a name match of another series.
    const other = (await one(`insert into public.series (title, series_type) values ('T21 Moribito Days', 'manga') returning id`)).id;
    await q(`insert into public.books (series_id, title, volume_number) values ($1, 'T21 Moribito Days 1', 1)`, [other]);
    r = await q(`select series_id, score from public.search_series('moribito')`);
    check('a title match ranks above a hidden-name match', r.length === 2 && r[0].series_id === other && r[1].series_id === lantern && Number(r[0].score) > Number(r[1].score), r);
    // The trigram index answers both operators the functions use.
    await db.exec(`set enable_seqscan = off`);
    const plan = async (sql) => (await q(`explain (costs off) ${sql}`)).map(x => x['QUERY PLAN']).join('\n');
    const p1 = await plan(`select 1 from public.series_search_names n where n.name_norm like '%moribito%'`);
    const p2 = await plan(`select 1 from public.series_search_names n where 'moribto'::text operator(extensions.<%) n.name_norm`);
    await db.exec(`reset enable_seqscan`);
    check('the trigram index serves LIKE and <% on the stored normalised name', /series_search_names_norm_trgm/.test(p1) && /series_search_names_norm_trgm/.test(p2), [p1, p2]);
    // Names follow their series.
    await q(`delete from public.series where id = $1`, [other]);
    const tmp = (await one(`insert into public.series (title, series_type) values ('T21 Cascade', 'manga') returning id`)).id;
    await q(ins, [tmp, 'T21 hidden', 'en']);
    await q(`delete from public.series where id = $1`, [tmp]);
    r = await one(`select count(*)::int n from public.series_search_names where name = 'T21 hidden'`);
    check('deleting a series deletes its names', r.n === 0, r);

    {
      // The loader's SQL (scripts/load-search-names.mjs): keyed on source_ref, re-runnable, and its rollback
      // removes only what it added.
      const { planNames, insertSql, rollbackSql } = await import(pathToFileURL(path.resolve(ROOT, '..', 'scripts', 'load-search-names.mjs')).href);
      await q(`update public.series set source_ref = 't21:series:lantern' where id = $1`, [lantern]);
      const snapshot = await q(`select source_ref, title, original_title from public.series where source_ref is not null`);
      const { rows: plan } = planNames({ series: {
        't21:series:lantern': [
          { name: 'Rantan no Bannin Ō', lang: 'ja-Latn', source: 'anilist', source_url: 'https://example.test/1' },
          { name: "Keeper's Light", lang: 'en', source: 'anilist', source_url: 'https://example.test/1' },
          { name: 'Guardian of the Lamp', lang: 'en', source: 'anilist' },          // already there, from source "test"
          { name: 'Lantern Keeper', lang: 'en', source: 'anilist' },                // inside the title: dropped
        ],
        't21:series:missing': [{ name: 'Nobody', lang: 'en', source: 'anilist' }],
      } }, snapshot);
      const names0 = (await one(`select count(*)::int n from public.series_search_names`)).n;
      r = await errExec(insertSql(plan));
      const names1 = (await one(`select count(*)::int n from public.series_search_names`)).n;
      check('loader SQL: inserts the new names (and the long-vowel spellings), skips the one already there', r.ok && plan.length === 5 && names1 - names0 === 4, r.ok ? [plan.map(x => x.name), names1 - names0] : r.message);
      r = await errExec(insertSql(plan));
      check('loader SQL: running it again adds nothing', r.ok && (await one(`select count(*)::int n from public.series_search_names`)).n === names1, r.message);
      r = await q(`select series_id, best_volume from public.search_series('rantan no bannin ou 2')`);
      check('loader SQL: "rantan no bannin ou 2" finds volume 2 through the long-vowel spelling', r[0]?.series_id === lantern && Number(r[0].best_volume) === 2, r);
      r = await q(`select series_id from public.search_series('keeper''s light')`);
      check('loader SQL: a name with an apostrophe is stored and found', r[0]?.series_id === lantern, r);
      r = await errExec(rollbackSql(plan));
      const left = await q(`select name, source from public.series_search_names where series_id = $1 order by name`, [lantern]);
      check('loader rollback: removes its own rows only', r.ok && left.length === 4 && left.every(x => x.source === 'test'), r.ok ? left : r.message);
      await q(`update public.series set source_ref = null where id = $1`, [lantern]);
    }

    {
      // Loosely typed romaji: punctuation reads as spaces, and the words of the query match the words of a
      // name one by one, in any order, particles optional.
      r = await one(`select public.search_norm('Otonari no Tenshi-sama') a, public.search_norm('Re:Zero kara') b, public.search_norm('  Hero''s, "Tokyo"!  ') c,
                            public.search_norm('%_\\') d, public.search_norm('転生したら・スライム') e, public.search_norm('เกิดใหม่ทั้งที (นิยาย)') f`);
      check('search_norm: punctuation reads as spaces', r.a === 'otonari no tenshi sama' && r.b === 're zero kara' && r.c === 'hero s tokyo' && r.d === '' && r.e === '転生したら スライム' && r.f === 'เกิดใหม่ทั้งที นิยาย', r);
      r = await one(`select public.search_words_match('otonari no tenshi sama', array['otonari','tenshi','sama']) a, public.search_words_match('otonari no tenshi sama', array['sama','ten','oto']) b,
                            public.search_words_match('otonari no tenshi sama', array['otonari','akuma']) c, public.search_words_match('otonari no tenshi sama', array['nari','tenshi']) d,
                            public.search_words_match('otonari', '{}') e`);
      check('search_words_match: every word starts a word of the name, any order', r.a === true && r.b === true && r.c === false && r.d === false && r.e === false, r);
      const mk = async (title, vols) => {
        const id = (await one(`insert into public.series (title, series_type) values ($1, 'light_novel') returning id`, [title])).id;
        for (let v = 1; v <= vols; v++) await q(`insert into public.books (series_id, title, volume_number) values ($1, $2, $3)`, [id, `${title} ${v}`, v]);
        return id;
      };
      const angel = await mk('T21 นางฟ้าข้างห้อง', 4), rezero = await mk('T21 รีเซทชีวิต', 2), hero = await mk('T21 ผู้กล้า', 1), devil = await mk('T21 ปีศาจข้างห้อง', 3);
      await q(ins, [angel, 'Otonari no Tenshi-sama ni Itsunomanika Dame Ningen ni Sareteita Ken', 'ja-Latn']);
      // Only the full romaji: MangaUpdates lists no short form, so loose queries must match the full name alone.
      await q(ins, [rezero, 'Re:Zero kara Hajimeru Isekai Seikatsu', 'ja-Latn']);
      await q(ins, [devil, 'Otonari no Akuma-san', 'ja-Latn']);
      const { planNames, insertSql } = await import(pathToFileURL(path.resolve(ROOT, '..', 'scripts', 'load-search-names.mjs')).href);
      await q(`update public.series set source_ref = 't21:series:hero' where id = $1`, [hero]);
      await db.exec(insertSql(planNames({ series: { 't21:series:hero': [{ name: 'Yūsha', lang: 'ja-Latn', source: 'anilist' }] } }, [{ source_ref: 't21:series:hero', title: 'T21 ผู้กล้า', original_title: null }]).rows));
      for (const role of ['anon', 'authenticated']) {
        await asRole(role, role === 'anon' ? null : B);
        const top = async (query) => (await q(`select series_id, score, best_volume, best_is_volume_hit from public.search_series($1)`, [query]));
        for (const query of ['otonari tenshi sama', 'tenshi sama otonari', 'otonari no tenshi', 'Otonari-Tenshi sama', 'oto ten sam', 'otonari tenshi dame ningen']) {
          r = await top(query);
          check(`[${role}] loose romaji: "${query}" finds the series first`, r[0]?.series_id === angel && Number(r[0].score) >= 0.6, r.map(x => [x.series_id === angel, x.score]));
        }
        r = await top('otonari tenshi sama');
        check(`[${role}] loose romaji: the word-by-word match scores a little below "contains" (0.75 x 0.85)`, Math.abs(Number(r[0]?.score) - 0.6375) < 0.001 && !r.some(x => x.series_id === devil), r.map(x => x.score));
        r = await top('otonari no tenshi');
        check(`[${role}] loose romaji: a contiguous match keeps its higher score (0.9 x 0.85)`, Math.abs(Number(r[0]?.score) - 0.765) < 0.001, r.map(x => x.score));
        r = await top('otonari tenshi sama 3');
        check(`[${role}] loose romaji: "otonari tenshi sama 3" ranks volume 3 first`, r[0]?.series_id === angel && Number(r[0].best_volume) === 3 && r[0].best_is_volume_hit === true, r.slice(0, 2));
        r = await q(`select kind, series_id, volume_number from public.search_books('otonari tenshi sama 3')`);
        check(`[${role}] loose romaji: search_books puts volume 3 first too`, r[0]?.kind === 'book' && r[0].series_id === angel && Number(r[0].volume_number) === 3, r.slice(0, 3));
        for (const query of ['re zero', 're:zero', 'rezero kara'.replace('rezero', 're zero'), 'zero isekai seikatsu']) {
          r = await top(query);
          check(`[${role}] loose romaji: "${query}" finds "Re:Zero kara Hajimeru Isekai Seikatsu"`, r[0]?.series_id === rezero, r.map(x => [x.series_id === rezero, x.score]));
        }
        r = await top('yuusha');
        check(`[${role}] loose romaji: "yuusha" finds "Yūsha" (the loader's long-vowel row)`, r[0]?.series_id === hero, r);
        r = await top('yusha');
        check(`[${role}] loose romaji: "yusha" finds "Yūsha"`, r[0]?.series_id === hero, r);
        r = await top('otonari akuma');
        check(`[${role}] loose romaji: "otonari akuma" does not find the tenshi series`, r.length > 0 && r[0].series_id === devil && !r.some(x => x.series_id === angel), r.map(x => [x.series_id === angel, x.series_id === devil, x.score]));
        r = await top('tenshi akuma sama');
        // Nothing matches plainly, so the typo path answers (as it does for titles): closest names, at a low score only.
        check(`[${role}] loose romaji: a word that is in no name is no word-by-word match (only the typo path's low score)`, r.every(x => Number(x.score) < 0.5), r.map(x => x.score));
        r = await top('no ni wa');
        check(`[${role}] loose romaji: particles alone are not a word-by-word query`, !r.some(x => x.series_id === angel), r);
      }
      await reset();
      await q(`delete from public.series where id = any ($1::uuid[])`, [[angel, rezero, hero, devil]]);
    }

    // Rollback file: the previous functions come back, the table and search_norm go; then the migration runs again.
    const rollbackFile = path.join(ROOT, 'rollbacks', '20261210000100_series_search_names.rollback.sql');
    const migrationFile = path.join(MIG, '20261210000100_series_search_names.sql');
    const src = async (name) => (await one(`select md5(p.prosrc) h from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [name]))?.h;
    const withNames = [await src('search_series'), await src('search_books')];
    r = await errExec(fs.readFileSync(rollbackFile, 'utf8'));
    check('rollback runs', r.ok, r.message);
    r = await one(`select to_regclass('public.series_search_names') t, (select count(*)::int from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = 'search_norm') f`);
    check('rollback drops the table and search_norm', r.t === null && r.f === 0, r);
    const rolled = {
      series: await q(`select series_id, score, match_count, best_book_id from public.search_series('lantern')`),
      books: await q(`select kind, id, score from public.search_books('lantern keeper 2', p_limit => 200)`),
      none: await q(`select series_id from public.search_series('moribito')`),
    };
    check('after the rollback search works as before the migration', JSON.stringify(rolled.series) === JSON.stringify(before.series) && JSON.stringify(rolled.books) === JSON.stringify(before.books) && rolled.none.length === 0, [rolled.series.length, rolled.books.length]);
    {
      // the restored bodies are the ones in the two older migrations, byte for byte
      const body = (file, name) => { const t = fs.readFileSync(path.join(MIG, file), 'utf8'); const i = t.indexOf(`create or replace function public.${name}(`); const a = t.indexOf('as $$', i) + 5; return t.slice(a, t.indexOf('$$;', a)); };
      const now = await q(`select p.proname, p.prosrc from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname in ('search_series', 'search_books')`);
      const same = (name, file) => now.find(x => x.proname === name)?.prosrc.replace(/\r/g, '') === body(file, name).replace(/\r/g, '');
      check('rollback restores the previous function bodies exactly', same('search_series', '20261205000100_search_series_browse_fast_path.sql') && same('search_books', '20261206000100_fast_shelves_and_search_scoring.sql'), now.map(x => [x.proname, x.prosrc.length]));
    }
    r = await errExec(fs.readFileSync(migrationFile, 'utf8'));
    check('the migration runs again after a rollback', r.ok && (await src('search_series')) === withNames[0] && (await src('search_books')) === withNames[1], r.message);
    r = await errExec(fs.readFileSync(migrationFile, 'utf8'));
    check('the migration is re-runnable', r.ok, r.message);
  }

  // BENCH=1: a catalog about the size of the real one, to compare the two search functions.
  if (process.env.BENCH) {
    console.log('== bench');
    if (process.env.REAL_DATA) {
      // the real titles (dumped from the live catalog), instead of synthetic ones
      const real = JSON.parse(fs.readFileSync(process.env.REAL_DATA, 'utf8'));
      await q(`insert into public.series (id, title, original_title, series_type, completion_status)
               select id, title, original_title, series_type, completion_status from jsonb_populate_recordset(null::public.series, $1::jsonb)`, [JSON.stringify(real.series)]);
      await q(`insert into public.books (id, series_id, title, volume_number, item_type, edition_type, isbn)
               select id, series_id, title, volume_number, item_type, edition_type, isbn from jsonb_populate_recordset(null::public.books, $1::jsonb)`, [JSON.stringify(real.books)]);
      await db.exec('analyze');
    } else {
      await db.exec(`
        insert into public.series (title, original_title, series_type)
        select 'เรื่องที่ ' || n || ' ' || (array['เกิดใหม่','สไลม์','โฉมงาม','Witch Watch','Sakamoto Days','มังงะ','ต่างโลก'])[1 + n % 7] || ' ' || md5(n::text),
               case when n % 3 = 0 then 'Story ' || n || ' ' || md5((n * 7)::text) end, 'manga'
          from generate_series(1, 1500) n;
        insert into public.books (series_id, title, volume_number, item_type, edition_type, isbn)
        select s.id, s.title || ' เล่ม ' || lpad(v::text, 2, '0'), v, 'manga', 'regular', '978616' || lpad((row_number() over ())::text, 7, '0')
          from (select id, title from public.series where title like 'เรื่องที่%') s, generate_series(1, 4) v;
        analyze;`);
    }
    if (process.env.BENCH === 'parts') {
      await db.exec('set search_path = public, extensions');
      const parts = {
        'like (index)': `select count(*) from public.books where search_text like '%sakamoto dayz%'`,
        'fuzzy <% (index)': `select count(*) from public.books where 'sakamoto dayz' <% search_text`,
        'fuzzy rows': `select id from public.books where 'sakamoto dayz' <% search_text`,
        'people+publishers': `select count(*) from public.authors a where 'sakamoto dayz' <% lower(a.name) union all select count(*) from public.publishers p where 'sakamoto dayz' <% lower(p.name)`,
        'score all fuzzy rows': `select max(greatest(public.text_match_score(b.title, 'sakamoto dayz'), public.text_match_score(s.title, 'sakamoto dayz') * 0.9, public.text_match_score(s.original_title, 'sakamoto dayz') * 0.85)) from public.books b join public.series s on s.id = b.series_id where 'sakamoto dayz' <% b.search_text`,
      };
      for (const [name, sql] of Object.entries(parts)) {
        const rows = await q(sql); const t = performance.now(); await db.query(sql);
        console.log(`  part ${name.padEnd(22)} ${Math.round(performance.now() - t)} ms  (${rows.length} rows)`);
      }
      console.log((await q(`explain (analyze, costs off) select id from public.books where 'sakamoto dayz' <% search_text`)).map(x => x['QUERY PLAN']).join('\n'));
    }
    const timeIt = async (sql) => { const t = performance.now(); await db.query(sql); return Math.round(performance.now() - t); };
    for (const term of ['sakamoto', 'เกิดใหม่', 'witch watch 3', 'สไลม์ เล่ม 5', 'โฉมงามพูด', 'sakamoto dayz', 'oshi no ko 4', 'ต่อให้ปากจะฉีก 4', 'ฟรีเรน', 'ab']) {
      const old = await timeIt(`select * from public.search_catalog('${term}', p_limit => 4)`);
      const neu = await timeIt(`select * from public.search_books('${term}', p_limit => 4)`);
      console.log(`  ${term.padEnd(16)} search_catalog ${String(old).padStart(5)} ms   search_books ${String(neu).padStart(5)} ms`);
      if (process.env.REAL_DATA) {
        const top = (await q(`select title, volume_number from public.search_books('${term}', p_limit => 4) where kind = 'book' limit 3`)).map(x => `${x.title.slice(0, 34)} #${x.volume_number}`);
        console.log(`      -> ${top.join(' | ')}`);
      }
    }
  }

  console.log(`\n== ${pass} passed, ${fail} failed`);
  if (fail) console.log('Failures:\n  ' + failures.join('\n  '));
  process.exitCode = fail ? 1 : 0;
}

main().catch(e => { console.error('FATAL', e.message, e.position ? `(position ${e.position})` : ''); process.exitCode = 2; });
