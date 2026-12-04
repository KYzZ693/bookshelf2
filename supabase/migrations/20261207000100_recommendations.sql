-- =============================================================================
-- Book Shelf :: 20261207 0100 :: "Recommended for you" row on the search page
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Until it is applied the search page gets PGRST202 (function not found) and hides the row
-- (src/api/recommendations.ts treats that as "feature off for this session").
--
-- public.get_recommendations(p_limit, p_viewed_series) returns one card per series:
--   * Continuations: series the caller owns a volume of (or only owns merchandise of) -> the next / a
--     missing / a newly released / an upcoming volume. Want-only and viewed-only series never continue.
--   * Discovery: series that share an author, illustrator or genre with the caller's "seed" series
--     (owned 1.0, wanted 0.7, merchandise 0.6 / 0.4, device-local viewed list 0.35 and falling), weighted
--     by rarity (genre idf). Never a seed series itself. No release-date term here.
--   * New releases (cold start: a caller without any signal; also the tail of a personal list): by
--     books.publication_date (the release date), NEVER by created_at (the import time says nothing about
--     newness) and never by sales: no sales data exists. For a cold start the rows are grouped BY PUBLISHER:
--     up to 12 series per publisher with a dated release in the window (newest first, one card per series),
--     publishers ordered by their newest release. Publishers without dated releases are not listed (no
--     invented dates); undated and future-dated (pre-order) volumes are never "new releases".
--     For a personal list the tail is simply the newest releases overall.
--
-- SECURITY INVOKER, no user-id parameter: the caller's collection is read through auth.uid() under the
-- existing owner-only policies on user_collections (anon: zero rows). Creates no table and stores nothing.
-- The viewed list is only an argument; the client keeps it on the device.
--
-- Rollback:
--   drop function if exists public.get_recommendations(integer, uuid[]);
--   drop index if exists public.books_publication_date_idx;
-- =============================================================================

-- Release window scans (the newest regular volume per series) read this instead of the 75 MB heap.
create index if not exists books_publication_date_idx
  on public.books (publication_date desc)
  include (series_id, edition_type, volume_number, publisher_id)
  where publication_date is not null;

create or replace function public.get_recommendations(
  p_limit         integer default 24,
  p_viewed_series uuid[]  default null
)
returns table (
  series_id           uuid,
  title               text,
  original_title      text,
  series_type         text,
  publisher_id        uuid,     -- cold start: the publisher whose row the card belongs to
  publisher_name      text,
  cover_url           text,     -- coalesce(series.cover_url, target book cover)
  regular_count       integer,  -- regular volumes in the catalog
  target_book_id      uuid,     -- the volume the card points at (always a regular volume)
  target_volume       numeric,
  target_date         date,     -- target's publication_date (null if undated)
  reason              text,     -- next_volume | missing_volume | new_volume | upcoming_volume | start_series
                                -- | author | illustrator | genre | new_release
  reason_label        text,     -- author / illustrator / genre name, else null
  reason_series_id    uuid,     -- the caller's seed series behind a discovery reason, else null
  reason_series_title text,
  reason_source       text,     -- 'owned' | 'want' | 'merch' | 'viewed' | null
  score               real,
  personalized        boolean   -- true when the caller had any seed (collection or viewed list)
)
language plpgsql
stable
security invoker
set search_path = public
as $$
#variable_conflict use_column
declare
  v_uid    uuid    := auth.uid();
  v_limit  integer := least(greatest(coalesce(p_limit, 24), 1), 48);
  v_viewed uuid[]  := (coalesce(p_viewed_series, '{}'::uuid[]))[1:20];
  v_today  date    := current_date;
  v_days   integer := 180;   -- release window of the new-releases list
  v_n      integer;
  v_per_pub integer := least(12, least(greatest(coalesce(p_limit, 24), 1), 48));  -- cold start: series per publisher row
begin
  -- Window: 180 days; widened to 365, then to every dated volume, when fewer series than v_limit qualify.
  select count(distinct b.series_id) into v_n
    from public.books b
   where b.edition_type = 'regular' and b.publication_date <= v_today and b.publication_date > v_today - v_days;
  if v_n < v_limit then
    v_days := 365;
    select count(distinct b.series_id) into v_n
      from public.books b
     where b.edition_type = 'regular' and b.publication_date <= v_today and b.publication_date > v_today - v_days;
    if v_n < v_limit then v_days := 100000; end if;
  end if;

  return query
  with
  -- ---- 1. seeds: the series the caller has signals for ------------------------------------------
  my_items as (
    select uc.book_id, uc.merchandise_id, uc.status, uc.updated_at
      from public.user_collections uc
     where v_uid is not null and uc.user_id = v_uid           -- RLS enforces the same
  ),
  seed_raw as (
    select b.series_id, (case when mi.status = 'owned' then 1.0 else 0.7 end)::float8 as w, mi.updated_at as at,
           (case when mi.status = 'owned' then 'owned' else 'want' end)::text as src,
           (mi.status = 'owned') as owns_book, true as has_book, false as is_merch
      from my_items mi join public.books b on b.id = mi.book_id
    union all
    select m.series_id, (case when mi.status = 'owned' then 0.6 else 0.4 end)::float8, mi.updated_at, 'merch'::text, false, false, true
      from my_items mi join public.merchandise m on m.id = mi.merchandise_id
    union all
    select v.sid, (0.35 * (1 - (v.ord - 1) / 40.0))::float8, now(), 'viewed'::text, false, false, false
      from unnest(v_viewed) with ordinality as v(sid, ord)
  ),
  seeds as (            -- one row per series; unknown viewed ids drop out on the join
    select x.series_id,
           x.w0 * (0.5 + 0.5 * x.recency) as w,
           x.recency, x.src, x.owns as owns, x.has_book, x.has_merch
      from (
        select sr.series_id,
               max(sr.w) as w0,
               exp(-extract(epoch from now() - max(sr.at))::float8 / 86400.0 / 90) as recency,
               (array_agg(sr.src order by case sr.src when 'owned' then 1 when 'want' then 2 when 'merch' then 3 else 4 end))[1] as src,
               bool_or(sr.owns_book) as owns, bool_or(sr.has_book) as has_book, bool_or(sr.is_merch) as has_merch,
               max(sr.at) as last_at
          from seed_raw sr join public.series s on s.id = sr.series_id
         group by sr.series_id
      ) x
     order by x.last_at desc, x.series_id
     limit 200
  ),
  tot as (select coalesce(sum(sd.w), 0) as w_sum from seeds sd),

  -- ---- 2. taste profile -------------------------------------------------------------------------
  p_auth as (
    select x.author_id, sum(x.w) as a
      from (select distinct sd.series_id, sd.w, ba.author_id
              from seeds sd
              join public.books b on b.series_id = sd.series_id
              join public.book_authors ba on ba.book_id = b.id) x
     group by x.author_id
  ),
  p_ill as (
    select x.illustrator_id, sum(x.w) as a
      from (select distinct sd.series_id, sd.w, bi.illustrator_id
              from seeds sd
              join public.books b on b.series_id = sd.series_id
              join public.book_illustrators bi on bi.book_id = b.id) x
     group by x.illustrator_id
  ),
  n_series as (select count(*)::float8 as n from public.series),
  p_genre as (
    select sg.genre_id,
           sum(sd.w) / nullif((select t.w_sum from tot t), 0) as p,
           sqrt(greatest(
             ln((select ns.n from n_series ns) / greatest((select count(*) from public.series_genres g2 where g2.genre_id = sg.genre_id), 1))
             / ln(greatest((select ns.n from n_series ns), 2)), 0)) as idf        -- dampened rarity, 0..1
      from seeds sd join public.series_genres sg on sg.series_id = sd.series_id
     group by sg.genre_id
  ),
  p_type as (
    select s.series_type, sum(sd.w) / nullif((select t.w_sum from tot t), 0) as p
      from seeds sd join public.series s on s.id = sd.series_id
     group by s.series_type
  ),
  p_pub as (
    select s.publisher_id, sum(sd.w) / nullif((select t.w_sum from tot t), 0) as p
      from seeds sd join public.series s on s.id = sd.series_id
     where s.publisher_id is not null
     group by s.publisher_id
  ),

  -- ---- 3. continuations (owned a book of, or merchandise only; never want-only or viewed-only) ----
  cont as (
    select sd.series_id, sd.src, t.id as book_id,
           case
             when not sd.has_book                          then 'start_series'     -- merchandise only: start at vol. 1
             when t.publication_date > v_today             then 'upcoming_volume'  -- a pre-order the reader is waiting for
             when t.volume_number < mx.max_vol             then 'missing_volume'   -- a gap
             when t.publication_date > v_today - 90        then 'new_volume'
             else 'next_volume' end as reason,
           (0.55 + 0.25 * sd.recency
                 + 0.20 * coalesce(t.publication_date > v_today - 90 and t.publication_date <= v_today, false)::int
                 - 0.15 * coalesce(t.volume_number < mx.max_vol, false)::int)::float8 as score
      from seeds sd
      left join lateral (select max(b.volume_number) as max_vol
                           from my_items mi join public.books b on b.id = mi.book_id
                          where b.series_id = sd.series_id and b.edition_type = 'regular') mx on true
      join lateral (select b.id, b.volume_number, b.publication_date
                      from public.books b
                     where b.series_id = sd.series_id and b.edition_type = 'regular'
                       and not exists (select 1 from my_items mi where mi.book_id = b.id)
                     order by (b.volume_number > coalesce(mx.max_vol, -1)) desc nulls last,
                              b.volume_number nulls last, b.publication_date nulls last, b.id
                     limit 1) t on true                    -- a fully collected series produces no row
     where sd.owns or (sd.has_merch and not sd.has_book)
  ),
  cont_keep as (
    select c.*, row_number() over (order by c.score desc, c.series_id) as rn
      from cont c
  ),

  -- ---- 4. discovery (never a seed series) --------------------------------------------------------
  c_auth as (
    select y.series_id, sum(y.a) as a, (array_agg(y.author_id order by y.a desc, y.author_id))[1] as best_author
      from (select distinct b.series_id, pa.author_id, pa.a
              from p_auth pa
              join public.book_authors ba on ba.author_id = pa.author_id
              join public.books b on b.id = ba.book_id) y
     group by y.series_id
  ),
  c_ill as (
    select y.series_id, sum(y.a) as i, (array_agg(y.illustrator_id order by y.a desc, y.illustrator_id))[1] as best_ill
      from (select distinct b.series_id, pi.illustrator_id, pi.a
              from p_ill pi
              join public.book_illustrators bi on bi.illustrator_id = pi.illustrator_id
              join public.books b on b.id = bi.book_id) y
     group by y.series_id
  ),
  c_genre as (          -- NOT normalised by the profile's own mass: one huge genre must not drown author matches
    select sg.series_id, least(1, sum(pg.p * pg.idf)) as g,
           (array_agg(pg.genre_id order by pg.p * pg.idf desc, pg.genre_id))[1] as best_genre
      from p_genre pg join public.series_genres sg on sg.genre_id = pg.genre_id
     group by sg.series_id
  ),
  cand as (
    select k.series_id, ca.a, ca.best_author, ci.i, ci.best_ill, cg.g, cg.best_genre
      from (select a0.series_id from c_auth a0
            union select i0.series_id from c_ill i0
            union select g0.series_id from c_genre g0) k
      left join c_auth ca on ca.series_id = k.series_id
      left join c_ill ci on ci.series_id = k.series_id
      left join c_genre cg on cg.series_id = k.series_id
     where not exists (select 1 from seeds sd where sd.series_id = k.series_id)
  ),
  cvol as (             -- one index lookup per candidate: no sequential scan of the books heap
    select c.series_id, v.reg
      from cand c
     cross join lateral (select count(*)::int as reg from public.books b
                          where b.series_id = c.series_id and b.edition_type = 'regular') v
  ),
  d0 as (
    select c.series_id, s.publisher_id, s.series_type, (s.cover_url is not null) as has_cover, v.reg,
           c.best_author, c.best_ill, c.best_genre,
           0.38 * least(1, coalesce(c.a, 0)) as ta,
           0.10 * least(1, coalesce(c.i, 0)) as ti,
           0.30 * coalesce(c.g, 0)           as tg
      from cand c
      join public.series s on s.id = c.series_id
      join cvol v on v.series_id = c.series_id and v.reg > 0
     where coalesce(c.a, 0) > 0 or coalesce(c.i, 0) > 0 or coalesce(c.g, 0) > 0
  ),
  d1 as (
    select d.series_id, d.publisher_id, d.best_author, d.best_ill, d.best_genre,
           case when d.ta >= d.ti and d.ta >= d.tg then 'author'
                when d.ti >= d.tg then 'illustrator'
                else 'genre' end as reason,
           (d.ta + d.ti + d.tg
            + 0.07 * coalesce(pt.p, 0) + 0.05 * coalesce(pp.p, 0)
            + 0.06 * least(1, ln(1 + d.reg) / ln(31)) + 0.04 * d.has_cover::int
            -- daily rotation of near-ties: stable within a day, so the answer caches
            + 0.03 * (abs(hashtext(d.series_id::text || v_today::text)::bigint) / 2147483647.0))::float8 as score
      from d0 d
      left join p_type pt on pt.series_type = d.series_type
      left join p_pub  pp on pp.publisher_id = d.publisher_id
  ),
  d2 as (select d.*, row_number() over (partition by d.best_author order by d.score desc, d.series_id) as ra
           from d1 d where d.score >= 0.12),
  d3 as (select d.*, row_number() over (partition by d.publisher_id order by d.score desc, d.series_id) as rp
           from d2 d where d.best_author is null or d.ra <= 2),
  disc_keep as (
    select d.*, row_number() over (order by d.score desc, d.series_id) as rn
      from d3 d where d.publisher_id is null or d.rp <= ceil(v_limit / 3.0)
  ),

  -- ---- 5. personal rows: continuations at odd positions, discovery at even ones --------------------
  personal as (
    select c.series_id, c.book_id as target_id, c.reason, null::uuid as ref_id, c.src, (2 * c.rn - 1)::bigint as pos, c.score
      from cont_keep c where c.rn <= ceil(v_limit / 3.0)
    union all
    select d.series_id, null::uuid, d.reason,
           case d.reason when 'author' then d.best_author when 'illustrator' then d.best_ill else d.best_genre end,
           null::text, (2 * d.rn)::bigint, d.score
      from disc_keep d where d.rn <= v_limit
  ),
  personal_top as (select p.* from personal p order by p.pos, p.series_id limit v_limit),

  -- ---- 6. fill / cold start: release date, never created_at ---------------------------------------
  rel as (              -- per series: its newest RELEASED regular volume inside the window
    select distinct on (b.series_id) b.series_id, b.id as book_id, b.publication_date as d,
           coalesce(b.publisher_id, s.publisher_id) as pub
      from public.books b join public.series s on s.id = b.series_id
     where b.publication_date is not null
       and b.publication_date <= v_today                  -- pre-orders (future dates) are not "new releases"
       and b.publication_date > v_today - v_days
       and b.edition_type = 'regular'
     order by b.series_id, b.publication_date desc, b.volume_number desc nulls last, b.id
  ),
  rel_x as (            -- minus the caller's own series and the personal rows (both empty for a cold start)
    select r0.*, row_number() over (partition by r0.pub order by r0.d desc, r0.series_id) as prank
      from rel r0
     where not exists (select 1 from seeds sd where sd.series_id = r0.series_id)
       and not exists (select 1 from personal_top pt where pt.series_id = r0.series_id)
  ),
  pub_rank as (         -- publishers by their newest release, newest first
    select x.pub, row_number() over (order by max(x.d) desc, x.pub) as pr
      from rel_x x group by x.pub
  ),
  fill as (
    select x.series_id, x.book_id as target_id, 'new_release'::text as reason, x.pub as ref_id,
           case when hs.personal then x.gpos
                else pr.pr * 1000 + x.prank end::bigint as cpos
      from (select r.*, row_number() over (order by r.d desc, r.series_id) as gpos from rel_x r) x
      join pub_rank pr on pr.pub is not distinct from x.pub
     cross join (select exists (select 1 from seeds) as personal) hs
     where case when hs.personal then x.gpos <= v_limit
                else x.pub is not null and x.prank <= v_per_pub end
  ),

  -- ---- 7. output: personal rows first, then the fill, first v_limit ---------------------------------
  final_top as (
    select u.* from (
      select 0 as grp, p.pos as ord, p.series_id, p.target_id, p.reason, p.ref_id, p.src, p.score
        from personal_top p
      union all
      select 1, f.cpos, f.series_id, f.target_id, f.reason, f.ref_id, null::text, 0::float8
        from fill f
    ) u
    order by u.grp, u.ord, u.series_id
    limit v_limit
  )
  select ft.series_id, s.title, s.original_title, s.series_type::text, pb.id, pb.name,
         coalesce(s.cover_url, tb.cover_url),
         rc.n, tb.id, tb.volume_number::numeric, tb.publication_date,
         ft.reason,
         case ft.reason
           when 'author'         then (select a.name from public.authors a where a.id = ft.ref_id)
           when 'illustrator'    then (select i.name from public.illustrators i where i.id = ft.ref_id)
           when 'genre'          then (select g.name from public.genres g where g.id = ft.ref_id)
         end,
         rs.series_id, rst.title,
         coalesce(ft.src, rs.src),
         ft.score::real,
         exists (select 1 from seeds)
    from final_top ft
    join public.series s on s.id = ft.series_id
    left join public.publishers pb on pb.id = case when ft.reason = 'new_release' then coalesce(ft.ref_id, s.publisher_id) else s.publisher_id end
    left join lateral (
      select coalesce(ft.target_id, (select b.id from public.books b
                                      where b.series_id = ft.series_id and b.edition_type = 'regular'
                                      order by b.volume_number nulls last, b.id limit 1)) as id
    ) tg on true
    left join public.books tb on tb.id = tg.id
    left join lateral (select count(*)::integer as n from public.books b
                        where b.series_id = ft.series_id and b.edition_type = 'regular') rc on true
    -- the caller's own series behind a discovery reason: only for the returned rows
    left join lateral (
      select sd.series_id, sd.src
        from seeds sd
       where ft.reason in ('author', 'illustrator', 'genre')
         and case ft.reason
               when 'author' then exists (select 1 from public.books b
                                            join public.book_authors ba on ba.book_id = b.id
                                           where b.series_id = sd.series_id and ba.author_id = ft.ref_id)
               when 'illustrator' then exists (select 1 from public.books b
                                                 join public.book_illustrators bi on bi.book_id = b.id
                                                where b.series_id = sd.series_id and bi.illustrator_id = ft.ref_id)
               else exists (select 1 from public.series_genres sg
                             where sg.series_id = sd.series_id and sg.genre_id = ft.ref_id)
             end
       order by sd.w desc, sd.series_id
       limit 1) rs on true
    left join public.series rst on rst.id = rs.series_id
   order by ft.grp, ft.ord, ft.series_id;
end
$$;

revoke execute on function public.get_recommendations(integer, uuid[]) from public;
grant execute on function public.get_recommendations(integer, uuid[]) to anon, authenticated;
