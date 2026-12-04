-- =============================================================================
-- Book Shelf :: 20261208 0100 :: "New this week" by calendar week (public.get_new_books)
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Until it is applied the /new page says "This page isn't switched on yet." and the home page keeps its
-- "Recently added" row: the client treats the missing function (PGRST202 / 42883) as "not available"
-- (src/api/updates.ts).
--
-- public.get_new_books(week_start, series_per_publisher) lists what is new in one calendar week
-- (Monday to Sunday, Asia/Bangkok), one row per (publisher, series), for everybody (anon included).
-- A book counts in a week when either
--   * ADDED: it was created in that week and is not part of its publisher's initial import (the books created
--     within 48 hours of that publisher's first book). Date shown: the day it was added. Or
--   * RELEASED: it is part of the initial import (a bulk backlist) and its publication_date is in that week
--     and not later than today. Publishers whose every dated book falls on the 1st of a month (Animag) have
--     month precision: date_kind = 'released_month'.
-- The two branches are disjoint, so a book belongs to exactly one week. They are written as a UNION ALL of two
-- index-driven scans: an OR version hit the production statement timeout.
--   * SECURITY INVOKER: the catalog tables are readable by everyone under RLS already. No new table.
--   * get_recent_additions and user_digest_state are NOT changed (deployed clients still call them).
--
-- Rollback:
--   drop function if exists public.get_new_books(date, integer);
--   drop index if exists public.books_publisher_created_idx;
-- (books_publication_date_idx belongs to 20261207000100_recommendations.sql: do not drop it here.)
-- =============================================================================

-- One index probe per publisher finds its first book (the 48 h baseline of the initial import).
create index if not exists books_publisher_created_idx on public.books (publisher_id, created_at);

-- Same definition as 20261207000100_recommendations.sql (whichever runs first creates it).
create index if not exists books_publication_date_idx
  on public.books (publication_date desc)
  include (series_id, edition_type, volume_number, publisher_id)
  where publication_date is not null;

create or replace function public.get_new_books(
  p_week_start           date    default null,
  p_series_per_publisher integer default 200
)
returns table (
  week_start             date,
  publisher_id           uuid,
  publisher_name         text,
  publisher_book_count   integer,
  publisher_series_count integer,
  series_id              uuid,
  series_title           text,
  series_type            text,
  cover_url              text,
  first_book_id          uuid,
  book_count             integer,
  regular_count          integer,
  special_count          integer,
  volumes                numeric[],
  latest_on              date,
  date_kind              text,
  is_new_series          boolean,
  latest_added_at        timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select w.ws,
           (w.ws::timestamp at time zone 'Asia/Bangkok')        as ts_from,
           ((w.ws + 7)::timestamp at time zone 'Asia/Bangkok')  as ts_to,
           t.d                                                  as today,
           least(greatest(coalesce(p_series_per_publisher, 200), 1), 200) as cap
    from (select (now() at time zone 'Asia/Bangkok')::date as d) t
    cross join lateral (
      select least(date_trunc('week', coalesce(p_week_start, t.d)::timestamp)::date,
                   date_trunc('week', t.d::timestamp)::date) as ws) w
  ),
  -- a publisher's initial import = its first 48 hours (one index probe per publisher)
  pubs as materialized (
    select p.id,
           (select min(b.created_at) from public.books b where b.publisher_id = p.id) + interval '48 hours' as initial_until
    from public.publishers p
  ),
  added as (      -- created this week, outside the initial import
    select b.id, b.series_id, b.publisher_id, b.edition_type, b.volume_number, b.cover_url, b.created_at,
           (b.created_at at time zone 'Asia/Bangkok')::date as on_date, 'added'::text as kind
    from params, public.books b left join pubs pu on pu.id = b.publisher_id
    where b.created_at >= params.ts_from and b.created_at < params.ts_to
      and (pu.initial_until is null or b.created_at >= pu.initial_until)
  ),
  released_raw as (  -- initial-import books whose release date is in the week and not in the future
    select b.id, b.series_id, b.publisher_id, b.edition_type, b.volume_number, b.cover_url, b.created_at,
           b.publication_date as on_date
    from params, public.books b join pubs pu on pu.id = b.publisher_id
    where b.publication_date >= params.ws and b.publication_date < params.ws + 7
      and b.publication_date <= params.today
      and b.created_at < pu.initial_until
  ),
  month_only as (    -- publishers whose every dated book is on the 1st (Animag): month precision
    select r.pid,
           not exists (select 1 from public.books b
                       where b.publisher_id = r.pid
                         and b.publication_date is not null
                         and extract(day from b.publication_date) <> 1) as yes
    from (select distinct publisher_id as pid from released_raw) r
  ),
  week_books as (
    select a.* from added a
    union all
    select rr.*, case when mo.yes then 'released_month' else 'released' end
    from released_raw rr join month_only mo on mo.pid = rr.publisher_id
  ),
  per_series as (
    select coalesce(wb.publisher_id, s.publisher_id)                          as publisher_id,
           wb.series_id,
           count(*)::int                                                      as book_count,
           (count(*) filter (where wb.edition_type = 'regular'))::int         as regular_count,
           (count(*) filter (where wb.edition_type <> 'regular'))::int        as special_count,
           coalesce(array_agg(distinct wb.volume_number order by wb.volume_number)
                      filter (where wb.edition_type = 'regular' and wb.volume_number is not null),
                    '{}'::numeric[])                                          as volumes,
           min(wb.volume_number) filter (where wb.edition_type = 'regular')   as min_regular,
           max(wb.on_date)                                                    as latest_on,
           (array_agg(wb.kind order by wb.on_date desc, wb.created_at desc, wb.id))[1] as date_kind,
           max(wb.created_at)                                                 as latest_added_at,
           (array_agg(wb.id order by (wb.edition_type <> 'regular'), wb.volume_number nulls last, wb.created_at, wb.id))[1]
                                                                              as first_book_id,
           (array_agg(wb.cover_url order by wb.volume_number nulls last, wb.created_at, wb.id)
              filter (where wb.edition_type = 'regular' and wb.cover_url is not null))[1] as regular_cover,
           (array_agg(wb.cover_url order by (wb.edition_type <> 'regular'), wb.volume_number nulls last, wb.created_at, wb.id)
              filter (where wb.cover_url is not null))[1]                     as any_cover
    from week_books wb
    join public.series s on s.id = wb.series_id
    group by coalesce(wb.publisher_id, s.publisher_id), wb.series_id
  ),
  ranked as (
    select ps.*,
           (sum(ps.book_count) over (partition by ps.publisher_id))::int      as publisher_book_count,
           (count(*) over (partition by ps.publisher_id))::int                as publisher_series_count,
           row_number() over (partition by ps.publisher_id
                              order by ps.latest_on desc, ps.latest_added_at desc, ps.series_id) as rn
    from per_series ps
  ),
  capped as (
    select r.*, s.title as series_title, s.series_type, s.cover_url as series_cover, p.name as publisher_name
    from ranked r
    join public.series s on s.id = r.series_id
    left join public.publishers p on p.id = r.publisher_id
    where r.rn <= (select cap from params)
  )
  select x.week_start, x.publisher_id, x.publisher_name, x.publisher_book_count, x.publisher_series_count,
         x.series_id, x.series_title, x.series_type, x.cover_url, x.first_book_id,
         x.book_count, x.regular_count, x.special_count, x.volumes, x.latest_on, x.date_kind,
         x.is_new_series, x.latest_added_at
  from (
    select pr.ws                                                              as week_start,
           c.publisher_id,
           c.publisher_name::text                                             as publisher_name,
           c.publisher_book_count,
           c.publisher_series_count,
           c.series_id,
           c.series_title::text                                               as series_title,
           c.series_type::text                                                as series_type,
           coalesce(c.regular_cover, c.series_cover, c.any_cover)::text       as cover_url,
           c.first_book_id,
           c.book_count,
           c.regular_count,
           c.special_count,
           c.volumes,
           c.latest_on,
           c.date_kind,
           -- new = nothing of the series is older than this week (added before it, or backlist of an initial import
           -- that is dated before the week or undated) and it starts at volume 1 (or has only specials)
           ((c.min_regular is null or c.min_regular <= 1)
            and not exists (
              select 1
              from public.books o
              left join pubs po on po.id = o.publisher_id
              where o.series_id = c.series_id
                and ((o.created_at < pr.ts_from and (po.initial_until is null or o.created_at >= po.initial_until))
                     or (po.initial_until is not null
                         and o.created_at < po.initial_until
                         and coalesce(o.publication_date, '-infinity'::date) < pr.ws))
            ))                                                                as is_new_series,
           c.latest_added_at
    from capped c
    cross join params pr
  ) x
  order by x.publisher_book_count desc, x.publisher_name nulls last, x.publisher_id,
           x.latest_on desc, x.latest_added_at desc, x.series_title, x.series_id;
$$;

revoke execute on function public.get_new_books(date, integer) from public;
grant execute on function public.get_new_books(date, integer) to anon, authenticated;
