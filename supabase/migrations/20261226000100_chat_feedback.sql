-- =============================================================================
-- Book Shelf :: 20261226 0100 :: Booky feedback (chat_feedback and its functions)
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Until it is applied, src/api/chatFeedback.ts gets PGRST202 (function not found) and feedback
-- stays on the visitor's own device; the admin view says it is not set up yet.
--
-- WHAT IS HERE
--   chat_feedback              one row per piece of feedback (ChatFeedback in src/types/chat.ts)
--   chat_feedback_usage        writes per subject and window, for the limits
--   chat_feedback_save         anyone: save or change one's own feedback
--   chat_feedback_delete       anyone: take one's own feedback back
--   chat_feedback_adjustments  anyone: the shared score adjustment of the series asked for
--   chat_feedback_summary      admin only
--   chat_feedback_list         admin only
--
-- WHO CAN DO WHAT
--   * Both tables have row level security on, no policy and no grant: neither anon nor authenticated
--     can read or write them directly. Everything goes through the functions below.
--   * The key of a row is (owner, id), where the database works out the owner: "user:<uid>" from the
--     session, or "guest:<sha256 of the random id that browser made for itself>". The client's id is
--     only unique within its owner, so sending somebody else's id can neither change, delete nor reveal their row.
--   * An IP address is never stored. The guest id is random and means nothing outside this table.
--
-- LIMITS (every accepted write counts, changes too, because each rewrites up to ~9 KB)
--   signed in  60 an hour each, 1000 a day together
--   guest      20 an hour per device, 200 a day together. A guest can make up a new device id, so the
--              daily total is what really bounds guests; it is separate so that a flood of guest rows
--              cannot use up the allowance of signed-in visitors.
--   stored     180 days, and at most the newest 20000 signed-in and 5000 guest rows.
--
-- SHARED LEARNING (chat_feedback_adjustments)
--   A series gets an adjustment only when at least 5 different signed-in people agree; it is bounded
--   to -5..+5 and is all that is returned: no counts, no texts, nobody's identity. Guests are never counted.
--
-- Housekeeping runs on write (no pg_cron). Rows past 180 days are also ignored by every reader, so
-- one that waits for the next write to be deleted has no effect and is not shown.
--
-- Rollback (deletes the stored feedback):
--   drop function if exists public.chat_feedback_list(integer, text, boolean, integer, integer);
--   drop function if exists public.chat_feedback_summary(integer);
--   drop function if exists public.chat_feedback_adjustments(uuid[]);
--   drop function if exists public.chat_feedback_delete(text, text);
--   drop function if exists public.chat_feedback_save(jsonb, text);
--   drop function if exists public.chat_feedback_owner(text);
--   drop function if exists public.chat_feedback_take(text, uuid, timestamptz, integer);
--   drop table if exists public.chat_feedback_usage;
--   drop table if exists public.chat_feedback;
-- =============================================================================

create table if not exists public.chat_feedback (
  owner           text        not null,
  id              text        not null check (id ~ '^[A-Za-z0-9_-]{8,64}$'),
  -- A visitor's rows go away with their account. null = a guest.
  user_id         uuid        references auth.users (id) on delete cascade,
  conversation_id text        not null check (conversation_id ~ '^[A-Za-z0-9_-]{1,64}$'),
  verdict         text        not null check (verdict in ('up', 'down')),
  reason          text        check (reason in ('already_read', 'wrong_genre', 'not_the_one', 'wrong_info', 'other')),
  note            text        check (char_length(note) between 1 and 300),
  question        text        not null check (char_length(question) <= 800),
  reply           text        not null check (char_length(reply) <= 2000),
  -- What the feedback is about: one card, or (both null) the whole reply.
  item_kind       text        check (item_kind in ('series', 'book')),
  item_id         uuid,
  -- Looked up in the catalog when saving, never taken from the client. null when the item is not in it.
  series_id       uuid        references public.series (id) on delete set null,
  -- The cards of the reply as [{kind, id, score?}], and the catalog series they belong to.
  cards           jsonb       not null default '[]'::jsonb check (jsonb_typeof(cards) = 'array'),
  card_series_ids uuid[]      not null default '{}',
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now(),
  primary key (owner, id),
  constraint chat_feedback_owner_matches check (
    case when user_id is null then owner ~ '^guest:[0-9a-f]{64}$' else owner = 'user:' || user_id::text end
  ),
  constraint chat_feedback_item_whole check ((item_kind is null) = (item_id is null)),
  constraint chat_feedback_reason_down check (reason is null or verdict = 'down')
);

create index if not exists chat_feedback_created_idx on public.chat_feedback (created_at desc);
create index if not exists chat_feedback_user_idx on public.chat_feedback (user_id) where user_id is not null;
create index if not exists chat_feedback_series_idx on public.chat_feedback (series_id) where series_id is not null;
create index if not exists chat_feedback_cards_idx on public.chat_feedback using gin (card_series_ids)
  where user_id is not null and verdict = 'up' and item_id is null;

create table if not exists public.chat_feedback_usage (
  subject      text        not null,
  window_start timestamptz not null,
  user_id      uuid        references auth.users (id) on delete cascade,
  count        integer     not null default 0,
  primary key (subject, window_start)
);
create index if not exists chat_feedback_usage_user_idx on public.chat_feedback_usage (user_id) where user_id is not null;

alter table public.chat_feedback enable row level security;
alter table public.chat_feedback_usage enable row level security;
revoke all on table public.chat_feedback from public, anon, authenticated;
revoke all on table public.chat_feedback_usage from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Takes one write from a subject's allowance; false when it is used up. Atomic, like chat_take.
-- Internal: only chat_feedback_save (same owner) calls it.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_take(p_subject text, p_user uuid, p_window timestamptz, p_limit integer)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_count integer;
begin
  insert into public.chat_feedback_usage as u (subject, window_start, user_id, count)
  values (p_subject, p_window, p_user, 1)
  on conflict (subject, window_start)
    do update set count = u.count + 1
    where u.count < p_limit
  returning u.count into v_count;
  return v_count is not null;
end;
$$;

revoke all on function public.chat_feedback_take(text, uuid, timestamptz, integer) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Whose rows the caller may touch: the session's user, or else the guest behind this device id.
-- Internal: the one ownership rule of chat_feedback_save and chat_feedback_delete.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_owner(p_device text)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if auth.uid() is not null then
    return 'user:' || auth.uid()::text;
  elsif p_device is not null and p_device ~ '^[A-Za-z0-9_-]{16,64}$' then
    return 'guest:' || encode(sha256(convert_to(p_device, 'UTF8')), 'hex');
  end if;
  raise exception 'Invalid device' using errcode = '22023';
end;
$$;

revoke all on function public.chat_feedback_owner(text) from public, anon, authenticated;

-- -----------------------------------------------------------------------------
-- Saves one piece of feedback, or changes it when the same owner sends the same id again.
-- p_feedback: a ChatFeedback. p_device: the random id of a signed-out browser; ignored when signed in.
-- Returns 'saved', or 'limited' when an allowance is used up. Anything malformed raises 22023; the
-- message names the field and never repeats what was sent.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_save(p_feedback jsonb, p_device text default null)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
  c_uuid    constant text := '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$';
  v_user    uuid := auth.uid();
  v_owner   text;
  v_id      text;
  v_conv    text;
  v_verdict text;
  v_reason  text;
  v_note    text;
  v_quest   text;
  v_reply   text;
  v_item    jsonb;
  v_kind    text;
  v_item_id uuid;
  v_series  uuid;
  v_in      jsonb;
  v_card    jsonb;
  v_cards   jsonb := '[]'::jsonb;
  v_card_series uuid[];
begin
  if p_feedback is null or jsonb_typeof(p_feedback) <> 'object' or octet_length(p_feedback::text) > 32768 then
    raise exception 'Invalid feedback' using errcode = '22023';
  end if;

  v_owner := public.chat_feedback_owner(p_device);

  -- Every text field must be a JSON string where present: ->> would turn an object into its source text.
  if exists (
    select 1 from unnest(array['id', 'conversationId', 'verdict', 'reason', 'note', 'question', 'reply']) as k(name)
     where jsonb_typeof(p_feedback -> k.name) not in ('string', 'null')
  ) then
    raise exception 'Invalid field type' using errcode = '22023';
  end if;

  v_id      := p_feedback ->> 'id';
  v_conv    := p_feedback ->> 'conversationId';
  v_verdict := p_feedback ->> 'verdict';
  v_reason  := p_feedback ->> 'reason';
  v_note    := nullif(btrim(p_feedback ->> 'note', E' \t\r\n'), '');
  v_quest   := p_feedback ->> 'question';
  v_reply   := p_feedback ->> 'reply';

  if v_id is null or v_id !~ '^[A-Za-z0-9_-]{8,64}$' then
    raise exception 'Invalid id' using errcode = '22023';
  end if;
  if v_conv is null or v_conv !~ '^[A-Za-z0-9_-]{1,64}$' then
    raise exception 'Invalid conversationId' using errcode = '22023';
  end if;
  if v_verdict is null or v_verdict not in ('up', 'down') then
    raise exception 'Invalid verdict' using errcode = '22023';
  end if;
  if v_reason is not null and v_reason not in ('already_read', 'wrong_genre', 'not_the_one', 'wrong_info', 'other') then
    raise exception 'Invalid reason' using errcode = '22023';
  end if;
  if char_length(v_note) > 300 then
    raise exception 'Invalid note' using errcode = '22023';
  end if;
  if v_quest is null or char_length(v_quest) > 800 then
    raise exception 'Invalid question' using errcode = '22023';
  end if;
  if v_reply is null or char_length(v_reply) > 2000 then
    raise exception 'Invalid reply' using errcode = '22023';
  end if;
  if v_verdict = 'up' then
    v_reason := null;   -- a reason left over from "not this" that was changed to "fits"
  end if;

  v_item := nullif(p_feedback -> 'item', 'null'::jsonb);
  if v_item is not null then
    if jsonb_typeof(v_item) <> 'object'
       or coalesce(v_item ->> 'kind', '') not in ('series', 'book')
       or coalesce(v_item ->> 'id', '') !~ c_uuid then
      raise exception 'Invalid item' using errcode = '22023';
    end if;
    v_kind := v_item ->> 'kind';
    v_item_id := (v_item ->> 'id')::uuid;
    if v_kind = 'series' then
      select s.id into v_series from public.series s where s.id = v_item_id;
    else
      select b.series_id into v_series from public.books b where b.id = v_item_id;
    end if;
  end if;

  v_in := coalesce(nullif(p_feedback -> 'cards', 'null'::jsonb), '[]'::jsonb);
  if jsonb_typeof(v_in) <> 'array' then
    raise exception 'Invalid cards' using errcode = '22023';
  end if;
  if jsonb_array_length(v_in) > 24 then
    raise exception 'Too many cards' using errcode = '22023';
  end if;
  -- Rebuilt field by field, so nothing but these three fields can be stored.
  for v_card in select x.value from jsonb_array_elements(v_in) as x(value) loop
    if jsonb_typeof(v_card) <> 'object'
       or coalesce(v_card ->> 'kind', '') not in ('series', 'book')
       or coalesce(v_card ->> 'id', '') !~ c_uuid
       or (coalesce(jsonb_typeof(v_card -> 'score'), 'null') <> 'null'
           and (jsonb_typeof(v_card -> 'score') <> 'number' or v_card ->> 'score' !~ '^([0-9]|[1-9][0-9]|100)$')) then
      raise exception 'Invalid card' using errcode = '22023';
    end if;
    v_cards := v_cards || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object(
      'kind', v_card ->> 'kind', 'id', lower(v_card ->> 'id'), 'score', v_card -> 'score')));
  end loop;

  select coalesce(array_agg(distinct r.series_id), '{}') into v_card_series
    from (
      select s.id as series_id
        from jsonb_array_elements(v_cards) as c(value)
        join public.series s on c.value ->> 'kind' = 'series' and s.id = (c.value ->> 'id')::uuid
      union
      select b.series_id
        from jsonb_array_elements(v_cards) as c(value)
        join public.books b on c.value ->> 'kind' = 'book' and b.id = (c.value ->> 'id')::uuid
    ) r
   where r.series_id is not null;

  -- The subject's own allowance first: someone over it takes nothing from the shared one.
  if not public.chat_feedback_take(v_owner, v_user, date_trunc('hour', now()),
                                   case when v_user is null then 20 else 60 end) then
    return 'limited';
  end if;
  if not public.chat_feedback_take(case when v_user is null then 'all:guest' else 'all:user' end, null,
                                   date_trunc('day', now()),
                                   case when v_user is null then 200 else 1000 end) then
    return 'limited';
  end if;

  -- Housekeeping before the insert, so that a row past its 180 days is replaced, not revived.
  delete from public.chat_feedback where created_at < now() - interval '180 days';
  if random() < 0.02 then
    delete from public.chat_feedback_usage where window_start < now() - interval '2 days';
    delete from public.chat_feedback f
     using (select x.owner, x.id from public.chat_feedback x
             where x.user_id is null order by x.created_at desc offset 5000) old
     where f.owner = old.owner and f.id = old.id;
    delete from public.chat_feedback f
     using (select x.owner, x.id from public.chat_feedback x
             where x.user_id is not null order by x.created_at desc offset 20000) old
     where f.owner = old.owner and f.id = old.id;
  end if;

  insert into public.chat_feedback as f
    (owner, id, user_id, conversation_id, verdict, reason, note, question, reply,
     item_kind, item_id, series_id, cards, card_series_ids)
  values
    (v_owner, v_id, v_user, v_conv, v_verdict, v_reason, v_note, v_quest, v_reply,
     v_kind, v_item_id, v_series, v_cards, v_card_series)
  on conflict (owner, id) do update set
    conversation_id = excluded.conversation_id,
    verdict         = excluded.verdict,
    reason          = excluded.reason,
    note            = excluded.note,
    question        = excluded.question,
    reply           = excluded.reply,
    item_kind       = excluded.item_kind,
    item_id         = excluded.item_id,
    series_id       = excluded.series_id,
    cards           = excluded.cards,
    card_series_ids = excluded.card_series_ids,
    updated_at      = now();   -- created_at stays: changing feedback does not extend the 180 days

  return 'saved';
end;
$$;

comment on function public.chat_feedback_save(jsonb, text) is
  'Saves or changes the caller''s own feedback on a Booky reply. Returns saved or limited.';

-- -----------------------------------------------------------------------------
-- Undo: deletes the caller's own feedback. False when they have none with this id, which also is the answer for
-- the id of somebody else's row. It takes nothing from an allowance: taking a vote back must always work, and
-- all it can do is remove one row the caller wrote.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_delete(p_id text, p_device text default null)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.chat_feedback f where f.owner = public.chat_feedback_owner(p_device) and f.id = p_id;
  return found;
end;
$$;

comment on function public.chat_feedback_delete(text, text) is
  'Takes back the caller''s own feedback on a Booky reply. True when there was one.';

-- -----------------------------------------------------------------------------
-- The shared part of the learning: how far a series' match score moves for everyone.
--
-- Each signed-in person has at most one voice per series: their latest feedback on a card of that series,
-- or else a "fits" on a whole reply that showed it. (A "does not fit" on a whole reply says nothing about
-- one book and is not used.) already_read, not_the_one and wrong_info are not a voice: having read a book,
-- looking for another one, or a wrong fact on its card, is nothing against it.
--
-- At least 5 people must be on the same side. The adjustment is 5 * (for - against) / (for + against),
-- rounded: only the balance shows, never how many people there were. Series without one are left out.
-- At most 100 series per call; more ids are ignored.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_adjustments(p_series_ids uuid[])
returns table (series_id uuid, adjustment integer)
language sql
stable
security definer
set search_path = ''
as $$
  with ids as (
    select distinct x.id
      from unnest((coalesce(p_series_ids, '{}'::uuid[]))[1:100]) as x(id)
     where x.id is not null
  ),
  said as (
    select f.series_id, f.user_id, 1 as rank, f.updated_at,
           case when f.verdict = 'up' then 1
                when f.reason in ('already_read', 'not_the_one', 'wrong_info') then 0
                else -1 end as voice
      from ids
      join public.chat_feedback f on f.series_id = ids.id
     where f.user_id is not null and f.created_at >= now() - interval '180 days'
    union all
    select ids.id, f.user_id, 2, f.updated_at, 1
      from ids
      join public.chat_feedback f on f.card_series_ids @> array[ids.id]
     where f.user_id is not null and f.verdict = 'up' and f.item_id is null
       and f.created_at >= now() - interval '180 days'
  ),
  voices as (
    select distinct on (s.series_id, s.user_id) s.series_id, s.voice
      from said s
     order by s.series_id, s.user_id, s.rank, s.updated_at desc
  ),
  sides as (
    select v.series_id,
           count(*) filter (where v.voice = 1)  as pro,
           count(*) filter (where v.voice = -1) as con
      from voices v
     group by v.series_id
  ),
  scored as (
    select s.series_id, greatest(-5, least(5, round(5.0 * (s.pro - s.con) / (s.pro + s.con))))::integer as adjustment
      from sides s
     where greatest(s.pro, s.con) >= 5
  )
  select c.series_id, c.adjustment from scored c where c.adjustment <> 0
$$;

comment on function public.chat_feedback_adjustments(uuid[]) is
  'Shared match-score adjustment (-5..5) per series, only where at least 5 signed-in people agree. No counts, texts or identities.';

-- -----------------------------------------------------------------------------
-- Admin: totals, over time, reasons, and the series most often turned down.
-- Up to 31 days it counts per day, beyond that per week (Bangkok time, Monday first). Every number covers
-- the same span: p_days days, or p_days / 7 weeks of which the last is the current one.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_summary(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v_days  integer := greatest(1, least(coalesce(p_days, 30), 180));
  v_unit  text := case when v_days <= 31 then 'day' else 'week' end;
  v_step  interval := case when v_days <= 31 then interval '1 day' else interval '7 days' end;
  v_last  timestamp := date_trunc(v_unit, now() at time zone 'Asia/Bangkok');
  v_first timestamp := v_last - v_step * (case when v_days <= 31 then v_days else ceil(v_days / 7.0)::integer end - 1);
  v_from  timestamptz := greatest(v_first at time zone 'Asia/Bangkok', now() - interval '180 days');
  v_out   jsonb;
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required' using errcode = '42501';
  end if;

  with f as materialized (
    select x.verdict, x.reason, x.user_id, x.item_id, x.series_id, x.created_at
      from public.chat_feedback x
     where x.created_at >= v_from
  ),
  turned_down as (
    select f.series_id,
           count(*) as total,
           count(*) filter (where f.reason = 'already_read') as already_read,
           count(*) filter (where f.reason = 'wrong_info') as wrong_info
      from f
     where f.verdict = 'down' and f.item_id is not null and f.series_id is not null
     group by f.series_id
     order by total desc, f.series_id
     limit 10
  )
  select jsonb_build_object(
    'unit', v_unit,
    'up', (select count(*) from f where f.verdict = 'up'),
    'down', (select count(*) from f where f.verdict = 'down'),
    'guests', (select count(*) from f where f.user_id is null),
    'over_time', (
      select jsonb_agg(jsonb_build_object('start', to_char(t.start, 'YYYY-MM-DD'), 'up', t.up, 'down', t.down) order by t.start)
        from (
          select g.start,
                 count(*) filter (where f.verdict = 'up') as up,
                 count(*) filter (where f.verdict = 'down') as down
            from generate_series(v_first, v_last, v_step) as g(start)
            left join f on date_trunc(v_unit, f.created_at at time zone 'Asia/Bangkok') = g.start
           group by g.start
        ) t),
    'reasons', coalesce((
      select jsonb_agg(jsonb_build_object('reason', r.reason, 'count', r.n) order by r.n desc, r.reason)
        from (select coalesce(f.reason, 'none') as reason, count(*) as n from f where f.verdict = 'down' group by 1) r), '[]'::jsonb),
    'series', coalesce((
      select jsonb_agg(jsonb_build_object(
               'series_id', d.series_id, 'title', s.title, 'total', d.total,
               'already_read', d.already_read, 'wrong_info', d.wrong_info,
               'adjustment', coalesce(a.adjustment, 0)) order by d.total desc, s.title)
        from turned_down d
        join public.series s on s.id = d.series_id
        left join public.chat_feedback_adjustments(array(select t.series_id from turned_down t)) a on a.series_id = d.series_id), '[]'::jsonb)
  ) into v_out;
  return v_out;
end;
$$;

-- -----------------------------------------------------------------------------
-- Admin: the newest feedback, one page at a time. It says whether the sender was signed in, not who.
-- total = all rows that match, for the page numbers.
-- -----------------------------------------------------------------------------
create or replace function public.chat_feedback_list(
  p_days       integer default 30,
  p_verdict    text    default null,
  p_notes_only boolean default true,
  p_limit      integer default 20,
  p_offset     integer default 0
)
returns table (
  created_at timestamptz,
  verdict    text,
  reason     text,
  note       text,
  question   text,
  reply      text,
  item_kind  text,
  item_id    uuid,
  item_title text,
  item_score integer,
  signed_in  boolean,
  total      bigint
)
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Administrator privileges required' using errcode = '42501';
  end if;

  return query
    select f.created_at, f.verdict, f.reason, f.note, f.question, f.reply, f.item_kind, f.item_id,
           coalesce(b.title, s.title),
           (select (c.value ->> 'score')::integer
              from jsonb_array_elements(f.cards) as c(value)
             where c.value ->> 'id' = f.item_id::text and c.value ->> 'kind' = f.item_kind
             limit 1),
           f.user_id is not null,
           count(*) over ()
      from public.chat_feedback f
      left join public.books b on f.item_kind = 'book' and b.id = f.item_id
      left join public.series s on f.item_kind = 'series' and s.id = f.item_id
     where f.created_at >= now() - make_interval(days => greatest(1, least(coalesce(p_days, 30), 180)))
       and (p_verdict is null or f.verdict = p_verdict)
       and (not coalesce(p_notes_only, true) or f.note is not null)
     order by f.created_at desc, f.owner, f.id
     limit greatest(1, least(coalesce(p_limit, 20), 50))
    offset greatest(0, coalesce(p_offset, 0));
end;
$$;

revoke all on function public.chat_feedback_save(jsonb, text) from public;
revoke all on function public.chat_feedback_delete(text, text) from public;
revoke all on function public.chat_feedback_adjustments(uuid[]) from public;
revoke all on function public.chat_feedback_summary(integer) from public, anon;
revoke all on function public.chat_feedback_list(integer, text, boolean, integer, integer) from public, anon;
grant execute on function public.chat_feedback_save(jsonb, text) to anon, authenticated;
grant execute on function public.chat_feedback_delete(text, text) to anon, authenticated;
grant execute on function public.chat_feedback_adjustments(uuid[]) to anon, authenticated;
grant execute on function public.chat_feedback_summary(integer) to authenticated;
grant execute on function public.chat_feedback_list(integer, text, boolean, integer, integer) to authenticated;
