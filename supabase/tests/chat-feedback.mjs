// Tests migration 20261226000100_chat_feedback.sql on PGlite (real PostgreSQL compiled to WASM), with the same
// Supabase emulation as run.mjs, and src/api/chatFeedback.ts against a fake client.
//   npm run test:chat:feedback
// The database part runs twice: with strict grants, and with Supabase's default privileges (everything new in
// public is granted to anon and authenticated), which is what the hosted project does.
import { PGlite } from '@electric-sql/pglite';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { transformWithOxc } from 'vite';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const MIG = path.resolve(HERE, '../migrations');
const FEEDBACK = '20261226000100_chat_feedback.sql';

let pass = 0;
const failures = [];
let label = '';
function check(name, ok, evidence) {
  const text = evidence === undefined ? '' : ` :: ${JSON.stringify(evidence)?.slice(0, 300)}`;
  if (ok) pass++;
  else failures.push(`${label} ${name}`);
  console.log(`  ${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : text}`);
}

// The emulation is taken from run.mjs, so there is one copy of it.
const runner = fs.readFileSync(path.join(HERE, 'run.mjs'), 'utf8');
const template = (name) => {
  const m = runner.match(new RegExp('const ' + name + ' = `([\\s\\S]*?)`;'));
  if (!m) throw new Error(`run.mjs no longer has the ${name} block`);
  return m[1];
};

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const ADMIN = uuid(1);
const user = (n) => uuid(100 + n);
const DEVICE = 'device-aaaaaaaaaaaaaaaa';
const DEVICE_2 = 'device-bbbbbbbbbbbbbbbb';

let nextId = 0;
const newId = () => `feedback-${++nextId}`;
const feedback = (over = {}) => ({
  id: newId(), conversationId: 'conv-1', verdict: 'down', question: 'อยากอ่านแนวแฟนตาซี', reply: 'ลองดูเรื่องนี้', cards: [], ...over,
});

async function database(defaultPrivs) {
  label = defaultPrivs ? '[default privileges]' : '[strict grants]';
  console.log(`== Database ${label}`);
  const db = new PGlite({ extensions: { pg_trgm } });
  const rows = async (sql, params) => (await db.query(sql, params)).rows;
  const attempt = async (sql, params) => {
    try { return { ok: true, rows: await rows(sql, params) }; }
    catch (e) { return { ok: false, code: e.code, message: e.message }; }
  };
  const as = async (role, uid = '') => {
    await db.exec('reset role');
    await rows(`select set_config('request.jwt.claim.sub', $1, false)`, [uid]);
    if (role) await db.exec(`set role ${role}`);
  };
  const save = (f, device = null) => attempt('select public.chat_feedback_save($1::jsonb, $2) as r', [JSON.stringify(f), device]);
  const saveAs = async (uid, f) => { await as('authenticated', uid); return save(f); };
  const adjust = async (ids) => {
    await as('anon');
    const r = await attempt('select * from public.chat_feedback_adjustments($1::uuid[])', [ids]);
    await as();
    return r;
  };
  const clearLimits = async () => { await as(); await db.exec('delete from public.chat_feedback_usage'); };
  const wipe = async () => { await clearLimits(); await db.exec('delete from public.chat_feedback'); };

  await db.exec(template('bootstrap'));
  if (defaultPrivs) await db.exec(template('defaultPrivs'));
  for (const f of fs.readdirSync(MIG).filter((x) => x.endsWith('.sql')).sort()) await db.exec(fs.readFileSync(path.join(MIG, f), 'utf8'));
  const again = await db.exec(fs.readFileSync(path.join(MIG, FEEDBACK), 'utf8')).then(() => true, (e) => e.message);
  check('the migration can be run twice', again === true, again);

  await rows(`insert into auth.users (id, email) select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, 'u' || n || '@x.com'
                from unnest(array[1] || array(select generate_series(100, 130))) n`);
  await rows(`insert into public.user_roles (user_id, role) values ($1, 'admin')`, [ADMIN]);
  const [S1, S2, S3, S4] = (await rows(`insert into public.series (title) values ('One'), ('Two'), ('Three'), ('Four') returning id`)).map((r) => r.id);
  const [B1] = (await rows(`insert into public.books (series_id, title, volume_number) values ($1, 'One 1', 1) returning id`, [S1])).map((r) => r.id);
  const down = (id, over = {}) => feedback({ item: { kind: 'series', id }, ...over });

  // --- direct access -------------------------------------------------------
  await saveAs(user(1), feedback({ note: 'private words' }));
  for (const [role, uid] of [['anon', ''], ['authenticated', user(1)], ['authenticated', ADMIN]]) {
    const who = uid === ADMIN ? 'admin' : role;
    for (const table of ['chat_feedback', 'chat_feedback_usage']) {
      await as(role, uid);
      const got = [];
      for (const sql of [`select * from public.${table}`, `insert into public.${table} default values`, `update public.${table} set user_id = null`, `delete from public.${table}`]) got.push((await attempt(sql)).code);
      check(`${who} cannot read or write ${table} directly`, got.every((c) => c === '42501'), got);
    }
    const inner = await attempt(`select public.chat_feedback_take('x', null, now(), 5)`);
    check(`${who} cannot call the limit counter`, inner.code === '42501', inner);
    const owner = await attempt(`select public.chat_feedback_owner('device-aaaaaaaaaaaaaaaa')`);
    check(`${who} cannot call the ownership rule`, owner.code === '42501', owner);
  }
  await as();
  const rls = await rows(`select relname, relrowsecurity from pg_class where relname in ('chat_feedback', 'chat_feedback_usage')`);
  check('row level security is on for both tables', rls.length === 2 && rls.every((r) => r.relrowsecurity), rls);
  const fns = await rows(`select proname, prosecdef, proconfig from pg_proc where proname like 'chat\\_feedback\\_%'`);
  check('every function has an empty search_path', fns.length === 7 && fns.every((f) => f.prosecdef && f.proconfig?.includes('search_path=""')), fns);

  // --- admin-only reads ----------------------------------------------------
  for (const [role, uid] of [['anon', ''], ['authenticated', user(1)]]) {
    await as(role, uid);
    const a = await attempt('select public.chat_feedback_summary(30)');
    const b = await attempt('select * from public.chat_feedback_list()');
    check(`${role} cannot read the summary or the list`, a.code === '42501' && b.code === '42501', [a, b]);
  }

  // --- saving, changing, ownership -----------------------------------------
  await wipe();
  const f = down(S1, { reason: 'wrong_genre', note: '  not for me ', cards: [{ kind: 'series', id: S1, score: 82, extra: 'x' }, { kind: 'book', id: B1 }] });
  let r = await saveAs(user(1), f);
  check('a signed-in visitor can save', r.rows?.[0].r === 'saved', r);
  await as();
  let [row] = await rows('select * from public.chat_feedback');
  check('stored trimmed, with only the known card fields', row.note === 'not for me' && row.user_id === user(1) && row.series_id === S1
    && JSON.stringify(row.cards.map((c) => Object.keys(c).sort())) === '[["id","kind","score"],["id","kind"]]', row);
  check('cards are resolved to their catalog series', JSON.stringify(row.card_series_ids) === JSON.stringify([S1]), row.card_series_ids);
  await saveAs(user(1), { ...f, verdict: 'up', reason: 'wrong_genre', note: undefined });
  await as();
  let all = await rows('select * from public.chat_feedback');
  check('the same id again changes the one row, and "up" drops the reason', all.length === 1 && all[0].verdict === 'up' && all[0].reason === null && all[0].note === null, all);
  await saveAs(user(2), { ...f, note: 'overwritten' });
  await as('anon');
  const g1 = await save({ ...f, note: 'guest one' }, DEVICE);
  const g2 = await save({ ...f, note: 'guest two' }, DEVICE_2);
  await as();
  all = await rows('select * from public.chat_feedback order by created_at');
  check('another user or guest sending the same id gets a row of their own', g1.ok && g2.ok && all.length === 4
    && all.find((x) => x.user_id === user(1))?.note === null, all.map((x) => [x.owner, x.note]));
  check('the guest id is stored only as a hash', all.filter((x) => !x.user_id).every((x) => /^guest:[0-9a-f]{64}$/.test(x.owner)) && !JSON.stringify(all).includes(DEVICE));
  await as('anon');
  r = await save({ ...f, note: 'guest one, changed' }, DEVICE);
  await as();
  check('the same guest device changes its own row', (await rows(`select 1 from public.chat_feedback`)).length === 4
    && (await rows(`select 1 from public.chat_feedback where note = 'guest one, changed'`)).length === 1, r);
  await as('anon');
  r = [await save(feedback(), null), await save(feedback(), 'short'), await save(feedback({ item: { kind: 'series', id: S1 } }), user(1))];
  await as();
  check('a guest needs a proper device id', r[0].code === '22023' && r[1].code === '22023', r);
  check('a user id sent as a device id does not make it that user', (await rows('select 1 from public.chat_feedback where user_id = $1', [user(1)])).length === 1);
  await saveAs(user(3), feedback({ item: { kind: 'book', id: B1, seriesId: S2 } }));
  await as();
  [row] = await rows('select * from public.chat_feedback where user_id = $1', [user(3)]);
  check('a book\'s series comes from the catalog, not from the client', row.series_id === S1, row);
  r = await saveAs(user(3), feedback({ item: { kind: 'series', id: uuid(999) } }));
  check('an item that is not in the catalog is kept without a series', r.ok, r);
  r = await saveAs(uuid(777), feedback());
  check('a session of a deleted account saves nothing', !r.ok, r);

  // --- undo ----------------------------------------------------------------
  await wipe();
  const undo = (id, device = null) => attempt('select public.chat_feedback_delete($1, $2) as r', [id, device]);
  const owners = async () => { await as(); return (await rows('select owner from public.chat_feedback order by owner')).map((x) => x.owner.slice(0, 6)).join(); };
  for (const n of [1, 2]) await saveAs(user(n), f);
  await as('anon');
  for (const d of [DEVICE, DEVICE_2]) await save(f, d);
  check('undo: four people have a row with the same id', (await owners()) === 'guest:,guest:,user:0,user:0', await owners());
  await as('authenticated', user(3));
  r = [await undo(f.id), await undo(f.id, DEVICE), await undo(f.id, user(1))];
  await as('anon');
  r.push(await undo(f.id, 'device-cccccccccccccccc'), await undo(f.id, user(1)));
  check('undo: nobody deletes another person\'s row, whatever device id they send', r.every((x) => x.rows?.[0].r === false) && (await owners()).split(',').length === 4, r);
  await as('anon');
  r = [await undo(f.id, null), await undo(f.id, 'short')];
  check('undo: a guest needs a proper device id', r.every((x) => x.code === '22023') && (await owners()).split(',').length === 4, r);
  await as('authenticated', user(1));
  r = await undo(f.id);
  await as();
  check('undo: the owner\'s row goes, the others stay', r.rows?.[0].r === true && (await rows('select user_id from public.chat_feedback where user_id is not null')).map((x) => x.user_id).join() === user(2) && (await owners()).split(',').length === 3, r);
  await as('anon');
  r = [await undo(f.id, DEVICE), await undo(f.id, DEVICE)];
  check('undo: a guest takes back their own, once', r[0].rows?.[0].r === true && r[1].rows?.[0].r === false && (await owners()) === 'guest:,user:0', r);
  await db.exec('update public.chat_feedback_usage set count = 100000');
  await as('authenticated', user(2));
  r = await undo(f.id);
  check('undo works for someone over the limit', r.rows?.[0].r === true, r);

  // --- validation ----------------------------------------------------------
  await clearLimits();
  const bad = {
    'not an object': [], 'short id': feedback({ id: 'x' }), 'id with SQL': feedback({ id: `aaaaaaaa'; drop table x` }), 'no conversation': feedback({ conversationId: undefined }),
    'unknown verdict': feedback({ verdict: 'maybe' }), 'unknown reason': feedback({ reason: 'boring' }), 'note over 300': feedback({ note: 'ก'.repeat(301) }),
    'note as object': feedback({ note: { a: 1 } }), 'question over 800': feedback({ question: 'q'.repeat(801) }), 'no question': feedback({ question: undefined }),
    'reply over 2000': feedback({ reply: 'r'.repeat(2001) }), 'item of another kind': feedback({ item: { kind: 'merch', id: S1 } }), 'item id not a uuid': feedback({ item: { kind: 'series', id: 'x' } }),
    'cards not a list': feedback({ cards: {} }), '25 cards': feedback({ cards: Array(25).fill({ kind: 'series', id: S1 }) }), 'score 101': feedback({ cards: [{ kind: 'series', id: S1, score: 101 }] }),
    'score as text': feedback({ cards: [{ kind: 'series', id: S1, score: '80' }] }), 'huge extra field': feedback({ junk: 'x'.repeat(40000) }),
  };
  await as('authenticated', user(4));
  for (const [name, value] of Object.entries(bad)) { r = await save(value); check(`refused: ${name}`, r.code === '22023', r); }
  r = await save(null);
  check('refused: null', !r.ok && r.code === '22023', r);
  r = await save(feedback({ note: 'ก'.repeat(300), question: 'ก'.repeat(800), reply: 'ก'.repeat(2000), cards: Array(24).fill({ kind: 'series', id: S1, score: 100 }) }));
  check('accepted: every field at its limit, in Thai', r.rows?.[0].r === 'saved', r);
  r = await save(feedback({ note: `'); delete from public.chat_feedback; -- <img src=x onerror=alert(1)>` }));
  await as();
  check('SQL and HTML in a note are stored as plain characters', r.ok && (await rows(`select 1 from public.chat_feedback where note like '%<img src=x onerror=alert(1)>'`)).length === 1);

  // --- limits --------------------------------------------------------------
  const results = async (n, call) => { const out = []; for (let i = 0; i < n; i++) out.push((await call(i)).rows?.[0].r); return out; };
  await wipe();
  await as('authenticated', user(5));
  const same = feedback();
  let got = await results(61, () => save(same));
  check('60 writes an hour for one user, changes included', got.slice(0, 60).every((x) => x === 'saved') && got[60] === 'limited', got.at(-1));
  r = await saveAs(user(6), feedback());
  check('one user over the limit does not stop another', r.rows?.[0].r === 'saved', r);
  await as('anon');
  got = await results(21, () => save(feedback(), DEVICE));
  check('20 writes an hour for one guest device', got.slice(0, 20).every((x) => x === 'saved') && got[20] === 'limited', got.at(-1));
  got = await results(185, (i) => save(feedback(), `rotating-device-${String(i).padStart(6, '0')}`));
  check('200 guest writes a day in total, however many device ids', got.filter((x) => x === 'saved').length === 180 && got.at(-1) === 'limited', got.filter((x) => x === 'saved').length);
  r = await saveAs(user(6), feedback());
  check('a flood of guests does not use up the signed-in allowance', r.rows?.[0].r === 'saved', r);
  await as();
  await db.exec(`update public.chat_feedback_usage set count = 1000 where subject = 'all:user'`);
  r = await saveAs(user(7), feedback());
  check('1000 signed-in writes a day in total', r.rows?.[0].r === 'limited', r);

  // --- shared learning -----------------------------------------------------
  await wipe();
  for (let i = 1; i <= 4; i++) await saveAs(user(i), down(S1, { reason: 'wrong_genre' }));
  await as('anon');
  for (let i = 0; i < 8; i++) await save(down(S1), `guest-voice-device-${i}`);
  for (let i = 0; i < 5; i++) await saveAs(user(1), down(S1));
  check('4 people, 8 guests and one person repeating are not enough', (await adjust([S1])).rows?.length === 0);
  await saveAs(user(5), down(S1));
  r = await adjust([S1, S2]);
  check('the 5th person moves it, by at most 5', JSON.stringify(r.rows) === JSON.stringify([{ series_id: S1, adjustment: -5 }]), r);
  check('it returns only the series and the adjustment', JSON.stringify(Object.keys(r.rows[0])) === '["series_id","adjustment"]');
  for (let i = 6; i <= 20; i++) await saveAs(user(i), down(S1));
  check('20 people still move it by 5 at most', (await adjust([S1])).rows[0]?.adjustment === -5);
  for (let i = 1; i <= 6; i++) await saveAs(user(i), down(S2, { reason: i % 2 ? 'already_read' : 'wrong_info' }));
  check('already_read and wrong_info do not count against a book', (await adjust([S2])).rows.length === 0);
  for (let i = 1; i <= 6; i++) await saveAs(user(i), down(S4, { reason: 'not_the_one' }));
  check('neither does not_the_one: they were looking for another book', (await adjust([S4])).rows.length === 0);
  for (let i = 1; i <= 6; i++) await saveAs(user(i), feedback({ verdict: 'up', cards: [{ kind: 'series', id: S3 }] }));
  check('"fits" on replies that showed it counts for a book, up to +5', (await adjust([S3])).rows[0]?.adjustment === 5);
  for (let i = 1; i <= 2; i++) await saveAs(user(i), down(S3));
  check('a person\'s own word on the card replaces their "fits" on the reply', (await adjust([S3])).rows.length === 0, (await adjust([S3])).rows);
  await saveAs(user(7), feedback({ verdict: 'up', cards: [{ kind: 'series', id: S3 }] }));
  check('the adjustment is the balance: 5 for and 2 against give +2', (await adjust([S3])).rows[0]?.adjustment === 2, (await adjust([S3])).rows);
  for (let i = 1; i <= 6; i++) await saveAs(user(i), feedback({ cards: [{ kind: 'series', id: S4 }] }));
  check('"does not fit" on a whole reply is not held against its books', (await adjust([S4])).rows.length === 0);
  r = await adjust(null);
  check('no ids: nothing, no error', r.ok && r.rows.length === 0, r);
  r = await adjust([...Array.from({ length: 100 }, (_, i) => uuid(5000 + i)), S1]);
  check('only the first 100 ids are read', r.ok && r.rows.length === 0, r);

  // --- admin view ----------------------------------------------------------
  await as('authenticated', ADMIN);
  const sum = (await attempt('select public.chat_feedback_summary(30) as s')).rows?.[0].s;
  const t = sum.over_time;
  check('summary: 30 days, and the days add up to the totals', sum.unit === 'day' && t.length === 30 && t.reduce((a, x) => a + x.up, 0) === sum.up && t.reduce((a, x) => a + x.down, 0) === sum.down && sum.down > 0, sum);
  check('summary: reasons add up to the downs', sum.reasons.reduce((a, x) => a + x.count, 0) === sum.down, sum.reasons);
  check('summary: guests counted, most rejected first with its adjustment', sum.guests === 8 && sum.series[0].series_id === S1 && sum.series[0].adjustment === -5, sum.series);
  check('summary: already read and wrong info shown apart', sum.series.find((s) => s.series_id === S2)?.already_read === 3 && sum.series.find((s) => s.series_id === S2)?.wrong_info === 3);
  const weeks = (await attempt('select public.chat_feedback_summary(84) as s')).rows[0].s;
  check('summary: 12 weeks for 84 days, same totals', weeks.unit === 'week' && weeks.over_time.length === 12 && weeks.up === sum.up && weeks.over_time.at(-1).down === sum.down, weeks.over_time);
  await saveAs(user(8), down(S1, { note: 'newest note', cards: [{ kind: 'series', id: S1, score: 71 }] }));
  await as('authenticated', ADMIN);
  const list = (await attempt('select * from public.chat_feedback_list()')).rows;
  check('list: notes only by default, with the title and the score shown', list.length === 1 && list[0].note === 'newest note' && list[0].item_title === 'One' && list[0].item_score === 71 && list[0].signed_in === true, list);
  check('list: no user id, owner or device', !JSON.stringify(list).includes(user(8)) && !('owner' in list[0]) && !('user_id' in list[0]));
  const page = (await attempt(`select * from public.chat_feedback_list(30, 'up', false, 3, 3)`)).rows;
  check('list: filter and paging', page.length === 3 && page.every((x) => x.verdict === 'up') && Number(page[0].total) === 7, page.map((x) => x.total));
  r = (await attempt(`select * from public.chat_feedback_list(100000, null, false, 100000, -5)`)).rows;
  check('list: at most 50 a page', r.length === 50, r.length);

  // --- retention and account deletion --------------------------------------
  await as();
  await rows(`update public.chat_feedback set created_at = now() - interval '181 days' where user_id = any($1)`, [[1, 2, 3].map(user)]);
  check('rows past 180 days no longer count, even before they are deleted', (await rows(`select 1 from public.chat_feedback where created_at < now() - interval '180 days'`)).length > 0 && (await adjust([S3])).rows.length === 0);
  await clearLimits();
  await saveAs(user(9), feedback());
  await as();
  check('the next write deletes them', (await rows(`select 1 from public.chat_feedback where created_at < now() - interval '180 days'`)).length === 0);
  const before = (await rows('select 1 from public.chat_feedback where user_id = $1', [user(9)])).length;
  await rows('delete from auth.users where id = $1', [user(9)]);
  check('deleting an account deletes its feedback and its counters', before > 0
    && (await rows(`select 1 from public.chat_feedback where owner like '%' || $1`, [user(9)])).length === 0
    && (await rows(`select 1 from public.chat_feedback_usage where subject like '%' || $1`, [user(9)])).length === 0);
  await rows('delete from public.series where id = $1', [S2]);
  check('deleting a series keeps the feedback, without the series', (await rows('select 1 from public.chat_feedback where item_id = $1 and series_id is null', [S2])).length > 0);

  // --- the row ceilings (the housekeeping runs in 2% of writes) --------------
  await wipe();
  await db.exec(`insert into public.chat_feedback (owner, id, conversation_id, verdict, question, reply, created_at)
    select 'guest:' || encode(sha256(convert_to(n::text, 'UTF8')), 'hex'), 'bulk-row-' || n, 'c', 'up', '', '', now() - n * interval '1 second' from generate_series(1, 5100) n`);
  let left = 5100;
  for (let i = 0; i < 2000 && left > 5001; i++) {
    if (i % 50 === 0) await clearLimits();
    await saveAs(user(10), same);
    await as();
    left = (await rows('select count(*)::int as n from public.chat_feedback where user_id is null'))[0].n;
  }
  check('guest rows are cut to the newest 5000', left === 5000 && (await rows(`select 1 from public.chat_feedback where id = 'bulk-row-1'`)).length === 1, left);

  // --- rollback ------------------------------------------------------------
  await as();
  const sql = fs.readFileSync(path.join(MIG, FEEDBACK), 'utf8');
  await db.exec(sql.split('\n').filter((l) => /^--\s+drop /.test(l)).map((l) => l.replace(/^--\s+/, '')).join('\n'));
  const rest = await rows(`select proname as n from pg_proc where proname like 'chat\\_feedback%' union all select relname from pg_class where relname like 'chat\\_feedback%'`);
  check('the rollback in the header removes everything', rest.length === 0, rest);
  await db.close();
}

// The browser side, compiled as Vite would, with its imports replaced by a fake client.
async function browser() {
  label = '[browser]';
  console.log('== src/api/chatFeedback.ts');
  const file = path.resolve(HERE, '../../src/api/chatFeedback.ts');
  const { code } = await transformWithOxc(fs.readFileSync(file, 'utf8'), file);
  const body = code.replace(/^import .*supabase.*$/m, 'const { isSupabaseConfigured, supabase } = globalThis.__fake;');
  let copies = 0;
  const load = async (respond, session = null) => {
    const calls = [];
    globalThis.__fake = {
      isSupabaseConfigured: true,
      supabase: {
        auth: { getSession: async () => ({ data: { session } }) },
        rpc: (name, args) => ({ abortSignal: async () => { calls.push({ name, args: JSON.parse(JSON.stringify(args)) }); return respond(calls.length); } }),
      },
    };
    const mod = await import(`data:text/javascript,${encodeURIComponent(`${body}\n// ${++copies}`)}`);
    return { ...mod, calls };
  };
  const f = feedback();

  let m = await load(() => ({ data: 'saved', error: null }));
  check('saved', (await m.saveFeedback(f)) === 'saved' && m.calls[0].name === 'chat_feedback_save');
  check('a guest sends a device id the server accepts, the same one each time', /^[A-Za-z0-9_-]{16,64}$/.test(m.calls[0].args.p_device) && ((await m.saveFeedback(f)), m.calls[1].args.p_device === m.calls[0].args.p_device));
  await m.saveFeedback({ ...f, question: 'a'.repeat(799) + '😀', note: 'n'.repeat(400), reply: 'x\u0000y' });
  const sent = m.calls[2].args.p_feedback;
  check('texts are clipped, without half an emoji or a NUL', sent.question === 'a'.repeat(799) && sent.note.length === 300 && sent.reply === 'xy');
  m = await load(() => ({ data: 'saved', error: null }), { user: {} });
  await m.saveFeedback(f);
  check('signed in: no device id is sent', m.calls[0].args.p_device === null);
  m = await load(() => ({ data: null, error: { code: 'PGRST202' } }));
  check('function missing: local, and no more requests this session', (await m.saveFeedback(f)) === 'local' && (await m.saveFeedback(f)) === 'local' && m.calls.length === 1, m.calls.length);
  m = await load(() => ({ data: 'limited', error: null }));
  check('over the limit: local', (await m.saveFeedback(f)) === 'local');
  m = await load((n) => { if (n === 1) throw new TypeError('Failed to fetch'); return { data: 'saved', error: null }; });
  check('offline: local without throwing, and the next one is tried', (await m.saveFeedback(f)) === 'local' && (await m.saveFeedback(f)) === 'saved');
  m = await load(async (n) => { await new Promise((r) => setTimeout(r, n === 1 ? 50 : 0)); return { data: 'saved', error: null }; });
  await Promise.all([m.saveFeedback({ ...f, verdict: 'up' }), m.saveFeedback(f)]);
  check('two quick changes are sent in order', m.calls.map((c) => c.args.p_feedback.verdict).join() === 'up,down');
  m = await load(async (n) => { await new Promise((r) => setTimeout(r, n === 1 ? 50 : 0)); return { data: n === 1 ? 'saved' : true, error: null }; });
  const both = await Promise.all([m.saveFeedback(f), m.deleteFeedback(f.id)]);
  check('undo is sent after the vote it takes back, by the same guest', both.join() === 'saved,true' && m.calls.map((c) => c.name).join() === 'chat_feedback_save,chat_feedback_delete' && m.calls[1].args.p_id === f.id && m.calls[1].args.p_device === m.calls[0].args.p_device, m.calls);
  m = await load(() => { throw new TypeError('Failed to fetch'); });
  check('undo offline: false, without throwing', (await m.deleteFeedback(f.id)) === false);
  m = await load(() => ({ data: 'saved', error: null }));
  check('a malformed value does not throw or block the next one', (await m.saveFeedback({ ...f, cards: undefined })) === 'local' && (await m.saveFeedback(f)) === 'saved');
}

await database(false);
await database(true);
await browser();
console.log(`\n== ${pass} passed, ${failures.length} failed`);
if (failures.length) console.log('Failures:\n  ' + failures.join('\n  '));
process.exitCode = failures.length ? 1 : 0;
