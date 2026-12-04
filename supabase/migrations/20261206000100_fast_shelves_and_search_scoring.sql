-- =============================================================================
-- Book Shelf :: 20261206 0100 :: Fast home shelves, cheaper search scoring, admin series list
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Works whether or not 20261203000200_slim_genre_shelves.sql was applied: it replaces get_genre_shelves()
-- with the same slim card shape (that file's change is folded in here; the app already reads that shape).
--
-- Measured on production (8,317 series / 37,694 books, read-only EXPLAIN ANALYZE):
--   * get_genre_shelves() built series_overview for every series (five lateral aggregates each, 3.3 s),
--     then sorted those whole rows (external merge on disk): 3.6-7 s, over the 3 s anon timeout.
--     Now: one grouped pass over the credit tables, a narrow per-genre ranking, and cards built only for
--     the rows sent. Same rows, same order (a series id is the last tie-break, where the old order was
--     arbitrary), same JSON keys and values.
--   * text_match_score2() pinned search_path with SET, which stops PostgreSQL from inlining it: every
--     call paid a function call plus a GUC save/restore (~12 us). search_series('รัก') scores 6,773
--     volumes x 8 fields, twice (filter and output): 1.5 s of its 1.6-2.8 s. The body is now a
--     SQL-standard body (RETURN ...): its names are bound when the function is created, so it needs no
--     search_path to be safe, and the planner inlines it into the caller. Same results.
--   * search_books() with no text ranked every volume (1.6-7.2 s); it now reads the newest few.
--   * The admin series list (series_overview order by title, 20 per page) computed every series' card
--     before sorting: 8.1 s. A btree index on series.title lets it read the first rows in title order.
-- Also adds get_merch_facets() (counts for the merchandise filters in one small response).
--
-- Rollback: re-run 20261203000300_search_books.sql (sections 2 and 3 only: text_match_score2 and
-- search_books), then 20261125000200 section 4 (get_genre_shelves as production ran it before this
-- file; 20261203000200 was never applied there, re-running it instead would keep the slim shape); then
--   drop index if exists public.series_title_idx, public.books_id_series_idx;
--   drop function if exists public.get_merch_facets();
-- (The reviewed rollback, extracted from production with pg_get_functiondef, restores those three
-- definitions byte-for-byte.)
-- =============================================================================

-- 1. Search scoring, inlinable ------------------------------------------------------
create or replace function public.text_match_score2(p_field text, p_query text, p_fuzzy boolean)
returns real
language sql
immutable
parallel safe
return (case
  when p_field is null or p_query is null or p_query = '' then 0
  when lower(p_field) = p_query then 1.0
  when left(lower(p_field), char_length(p_query)) = p_query then 0.9
  when strpos(lower(p_field), p_query) > 0 then 0.8
  when p_fuzzy then greatest(
    extensions.word_similarity(p_query, lower(p_field)),
    extensions.similarity(p_query, lower(p_field))
  ) * 0.7
  else 0
end)::real;

-- 1b. search_books(): a browse fast path ----------------------------------------------
-- The search page calls search_books() next to search_series() on every visit, also with no text (for
-- the merchandise row). Without text it ranked all 37,700 volumes: 1.6-7.2 s on production. The body
-- below is 20261203000300_search_books.sql unchanged, plus the "Browsing" block before the general path.
create or replace function public.search_books(
  p_query           text default '',
  p_publisher_ids   uuid[] default null,
  p_item_types      text[] default null,
  p_genre_ids       uuid[] default null,
  p_statuses        public.completion_status[] default null,
  p_collection      public.collection_status[] default null,
  p_author_ids      uuid[] default null,
  p_illustrator_ids uuid[] default null,
  p_translator_ids  uuid[] default null,
  p_limit           integer default 24
)
returns table (
  kind              text,
  id                uuid,
  title             text,
  subtitle          text,
  image_url         text,
  series_id         uuid,
  series_title      text,
  item_type         text,
  edition_type      text,
  volume_number     numeric,
  publisher_name    text,
  completion_status text,
  genre_names       text[],
  price             numeric,
  my_status         text,
  score             real,
  kind_total        bigint
)
language plpgsql
stable
set search_path = public, extensions
as $$
#variable_conflict use_column
declare
  v_q            text := left(lower(btrim(coalesce(p_query, ''))), 100);
  v_has_q        boolean;
  v_core         text;     -- the query without a trailing volume number
  v_vol          numeric;  -- the volume number asked for, if any
  v_m            text[];
  v_pat          text;
  v_core_pat     text;
  v_uid          uuid := auth.uid();
  v_limit        integer := least(greatest(coalesce(p_limit, 24), 1), 200);
  v_types_set    boolean := coalesce(cardinality(p_item_types), 0) > 0;
  v_formats      public.book_format[] := '{}';
  v_want_special boolean := false;
  v_want_merch   boolean := true;
  v_people_set   boolean;
  v_fuzzy        boolean := false;
  v_hits         integer;
  v_min_score    constant real := 0.3;
begin
  v_has_q := char_length(v_q) > 0;
  -- A single character matches nearly everything: wait for a second one.
  if v_has_q and char_length(v_q) < 2 then
    return;
  end if;

  v_core := v_q;
  if v_has_q and v_q !~ '^[0-9x-]{10,17}$' then       -- an ISBN is not a volume number
    v_m := regexp_match(v_q, '^(.*?)\s*(?:(?:เล่มที่|เล่ม|volume|vol\.?|v\.?|no\.?|#)\s*)?(\d{1,3}(?:\.\d)?)\s*$');
    if v_m is not null and char_length(btrim(v_m[1])) >= 2 then
      v_core := btrim(v_m[1]);
      v_vol := v_m[2]::numeric;
    end if;
  end if;

  v_pat := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_core_pat := '%' || replace(replace(replace(v_core, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  perform set_config('pg_trgm.word_similarity_threshold', '0.3', true);
  perform set_config('pg_trgm.similarity_threshold', '0.3', true);

  if coalesce(cardinality(p_publisher_ids), 0) = 0 then p_publisher_ids := null; end if;
  if coalesce(cardinality(p_genre_ids), 0) = 0 then p_genre_ids := null; end if;
  if coalesce(cardinality(p_statuses), 0) = 0 then p_statuses := null; end if;
  if coalesce(cardinality(p_collection), 0) = 0 then p_collection := null; end if;
  if coalesce(cardinality(p_author_ids), 0) = 0 then p_author_ids := null; end if;
  if coalesce(cardinality(p_illustrator_ids), 0) = 0 then p_illustrator_ids := null; end if;
  if coalesce(cardinality(p_translator_ids), 0) = 0 then p_translator_ids := null; end if;
  v_people_set := p_author_ids is not null or p_illustrator_ids is not null or p_translator_ids is not null;

  if v_types_set then
    select coalesce(array_agg(t::public.book_format), '{}')
      into v_formats
      from unnest(p_item_types) as t
     where t in ('light_novel', 'manga', 'novel', 'artbook', 'other');
    v_want_special := 'special_edition' = any (p_item_types);
    v_want_merch := 'merchandise' = any (p_item_types);
  end if;

  -- Typo-tolerant matching only when the plain text finds (almost) nothing: not a volume, not a
  -- creator, not a publisher.
  if v_has_q then
    select (select count(*) from (select 1 from public.books b where b.search_text like v_core_pat or b.search_text like v_pat limit 3) x)
         + (select count(*) from (select 1 from public.authors a where lower(a.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.illustrators i where lower(i.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.translators t where lower(t.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.publishers p where lower(p.name) like v_core_pat limit 3) x)
      into v_hits;
    v_fuzzy := v_hits < 3;
  end if;

  -- Browsing (no text, no people / collection filter): the volumes are simply the newest first, so read
  -- the newest few in that order and count the rest, instead of ranking all 37,700 with a window over
  -- every row (1.6-7 s on production). Same rows, same order, same totals as the general path below,
  -- whose "not v_has_q" branch gives every row score 0 and orders by created_at desc, edition, series
  -- title, volume, title. Merchandise rows are built exactly as there.
  if not v_has_q and not v_people_set and p_collection is null then
    return query
    with
    fb as not materialized (
      select b.id, b.series_id, b.title, b.cover_url, b.item_type, b.edition_type, b.volume_number, b.price, b.created_at,
             s.title as s_title, s.completion_status as s_status, coalesce(pb.name, ps.name) as pub_name
        from public.books b
        join public.series s on s.id = b.series_id
        left join public.publishers pb on pb.id = b.publisher_id
        left join public.publishers ps on ps.id = s.publisher_id
       where (p_genre_ids is null or exists (
                select 1 from public.series_genres sg where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
         and (p_statuses is null or s.completion_status = any (p_statuses))
         and (p_publisher_ids is null or coalesce(b.publisher_id, s.publisher_id) = any (p_publisher_ids))
         and (not v_types_set
              or b.item_type = any (v_formats)
              or (v_want_special and b.edition_type <> 'regular'))
    ),
    fb_top as (
      select f.*, row_number() over (
               order by f.created_at desc nulls last, (f.edition_type <> 'regular')::int, lower(f.s_title),
                        f.volume_number nulls last, lower(f.title)) as rn
        from (select * from fb
               order by fb.created_at desc nulls last, (fb.edition_type <> 'regular')::int, lower(fb.s_title),
                        fb.volume_number nulls last, lower(fb.title)
               limit v_limit) f
    ),
    fb_total as (select count(*) as n from fb),
    fm as (
      select m.id, m.series_id, m.title, m.image_url, m.merch_type, m.price, m.created_at,
             s.title as s_title, s.completion_status as s_status, coalesce(pm.name, ps.name) as pub_name
        from public.merchandise m
        join public.series s on s.id = m.series_id
        left join public.publishers pm on pm.id = m.publisher_id
        left join public.publishers ps on ps.id = s.publisher_id
       where v_want_merch
         and (p_genre_ids is null or exists (
                select 1 from public.series_genres sg where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
         and (p_statuses is null or s.completion_status = any (p_statuses))
         and (p_publisher_ids is null or coalesce(m.publisher_id, s.publisher_id) = any (p_publisher_ids))
    ),
    fm_ranked as (
      select f.*, row_number() over (order by f.created_at desc nulls last, lower(f.s_title), lower(f.title)) as rn,
             count(*) over () as total
        from fm f
    )
    select x.k, x.id, x.title, x.sub, x.img, x.sid, x.stitle, x.typ, x.edition, x.vol, x.pub, x.status, x.genres,
           x.price, x.mine, x.score, x.total
      from (
        select 'book'::text as k, b.rn, b.id, b.title, b.s_title as sub, b.cover_url as img, b.series_id as sid,
               b.s_title as stitle, b.item_type::text as typ, b.edition_type::text as edition, b.volume_number as vol,
               b.pub_name as pub, b.s_status::text as status, null::text[] as genres, b.price,
               (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.book_id = b.id) as mine,
               0::real as score, t.n as total
          from fb_top b cross join fb_total t
        union all
        select 'merchandise', m.rn, m.id, m.title, m.s_title, m.image_url, m.series_id, m.s_title, m.merch_type::text,
               null, null, m.pub_name, m.s_status::text, null, m.price,
               (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.merchandise_id = m.id),
               0::real, m.total
          from fm_ranked m
         where m.rn <= v_limit
      ) x
     order by x.k, x.rn;
    return;
  end if;

  return query
  with
  mp as (
    select 'author'::text as r, a.id as pid, a.name as pname, public.text_match_score2(a.name, v_core, v_fuzzy) as sc
      from public.authors a
     where v_has_q and (lower(a.name) like v_core_pat or (v_fuzzy and v_core <% lower(a.name)))
    union all
    select 'illustrator', i.id, i.name, public.text_match_score2(i.name, v_core, v_fuzzy)
      from public.illustrators i
     where v_has_q and (lower(i.name) like v_core_pat or (v_fuzzy and v_core <% lower(i.name)))
    union all
    select 'translator', t.id, t.name, public.text_match_score2(t.name, v_core, v_fuzzy)
      from public.translators t
     where v_has_q and (lower(t.name) like v_core_pat or (v_fuzzy and v_core <% lower(t.name)))
  ),
  mpub as (
    select p.id as pid, p.name as pname, public.text_match_score2(p.name, v_core, v_fuzzy) as sc
      from public.publishers p
     where v_has_q and (lower(p.name) like v_core_pat or (v_fuzzy and v_core <% lower(p.name)))
  ),
  -- A typo is almost always in the series name: look for it in the (much smaller) series table.
  s_fuzzy as (
    select s.id from public.series s
     where v_has_q and v_fuzzy and (v_core <% lower(s.title) or v_core <% lower(s.original_title))
  ),
  bps as (
    select x.book_id, max(x.sc) as sc
      from (
        select ba.book_id, mp.sc from mp join public.book_authors ba on mp.r = 'author' and ba.author_id = mp.pid
        union all
        select bi.book_id, mp.sc from mp join public.book_illustrators bi on mp.r = 'illustrator' and bi.illustrator_id = mp.pid
        union all
        select bt.book_id, mp.sc from mp join public.book_translators bt on mp.r = 'translator' and bt.translator_id = mp.pid
      ) x
     group by x.book_id
  ),
  b_cand as (
    select b.id from public.books b where not v_has_q
    union
    select b.id from public.books b where v_has_q and (b.search_text like v_core_pat or b.search_text like v_pat)
    union
    select b.id from public.books b where b.series_id in (select id from s_fuzzy)
    union
    select bps.book_id from bps
    union
    select b.id from public.books b join mpub on mpub.pid = b.publisher_id
  ),
  b_res as (
    select
      b.id, b.series_id, b.title, b.cover_url, b.item_type, b.edition_type, b.volume_number, b.price, b.created_at,
      s.title as s_title,
      s.completion_status as s_status,
      coalesce(pb.name, ps.name) as pub_name,
      case when not v_has_q then 0::real else greatest(
        public.text_match_score2(b.title, v_core, v_fuzzy),
        public.text_match_score2(b.title, v_q, false),
        public.text_match_score2(s.title, v_core, v_fuzzy) * 0.9,
        public.text_match_score2(s.original_title, v_core, v_fuzzy) * 0.85,
        case when b.isbn is not null and replace(lower(b.isbn), '-', '') = replace(v_q, '-', '') then 1.0 else 0 end,
        case when b.search_text like v_core_pat then 0.7 else 0 end,
        coalesce(bps.sc, 0) * 0.85,
        public.text_match_score2(coalesce(pb.name, ps.name), v_core, false) * 0.6
      )::real end as sc,
      (v_vol is not null and b.volume_number = v_vol and b.edition_type = 'regular') as vol_hit
    from b_cand c
    join public.books b on b.id = c.id
    join public.series s on s.id = b.series_id
    left join public.publishers pb on pb.id = b.publisher_id
    left join public.publishers ps on ps.id = s.publisher_id
    left join bps on bps.book_id = b.id
    where (p_genre_ids is null or exists (
             select 1 from public.series_genres sg where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
      and (p_statuses is null or s.completion_status = any (p_statuses))
      and (p_publisher_ids is null or coalesce(b.publisher_id, s.publisher_id) = any (p_publisher_ids))
      and (not v_types_set
           or b.item_type = any (v_formats)
           or (v_want_special and b.edition_type <> 'regular'))
      and (p_author_ids is null or exists (
             select 1 from public.book_authors x where x.book_id = b.id and x.author_id = any (p_author_ids)))
      and (p_illustrator_ids is null or exists (
             select 1 from public.book_illustrators x where x.book_id = b.id and x.illustrator_id = any (p_illustrator_ids)))
      and (p_translator_ids is null or exists (
             select 1 from public.book_translators x where x.book_id = b.id and x.translator_id = any (p_translator_ids)))
      and (p_collection is null or (v_uid is not null and exists (
             select 1 from public.user_collections uc
              where uc.user_id = v_uid and uc.book_id = b.id and uc.status = any (p_collection))))
  ),
  m_res as (
    select
      m.id, m.series_id, m.title, m.image_url, m.merch_type, m.price, m.created_at,
      s.title as s_title,
      s.completion_status as s_status,
      coalesce(pm.name, ps.name) as pub_name,
      case when not v_has_q then 0::real else greatest(
        public.text_match_score2(m.title, v_core, v_fuzzy),
        public.text_match_score2(s.title, v_core, v_fuzzy) * 0.85,
        public.text_match_score2(coalesce(pm.name, ps.name), v_core, false) * 0.6
      )::real end as sc
    from public.merchandise m
    join public.series s on s.id = m.series_id
    left join public.publishers pm on pm.id = m.publisher_id
    left join public.publishers ps on ps.id = s.publisher_id
    where v_want_merch
      and not v_people_set
      and (p_genre_ids is null or exists (
             select 1 from public.series_genres sg where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
      and (p_statuses is null or s.completion_status = any (p_statuses))
      and (not v_has_q
           or lower(m.title) like v_core_pat or lower(s.title) like v_core_pat
           or (v_fuzzy and (v_core <% lower(m.title) or s.id in (select id from s_fuzzy)))
           or exists (select 1 from mpub where mpub.pid = coalesce(m.publisher_id, s.publisher_id)))
      and (p_publisher_ids is null or coalesce(m.publisher_id, s.publisher_id) = any (p_publisher_ids))
      and (p_collection is null or (v_uid is not null and exists (
             select 1 from public.user_collections uc
              where uc.user_id = v_uid and uc.merchandise_id = m.id and uc.status = any (p_collection))))
  ),
  results as (
    select 'book'::text as k, b.id as rid, b.title as rtitle, b.s_title as rsub, b.cover_url as rimg,
           b.series_id as rsid, b.s_title as rstitle, b.item_type::text as rtype,
           b.edition_type::text as redition, b.volume_number as rvol, b.pub_name as rpub,
           b.s_status::text as rstatus, null::text[] as rgenres, b.price as rprice,
           (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.book_id = b.id) as rmine,
           b.sc as rscore,
           -- a volume asked for by number outranks weaker matches of other volumes
           (b.sc + case when b.vol_hit then 0.3 else 0 end)::real as rk,
           case when v_has_q then null else b.created_at end as rcreated,
           (b.edition_type <> 'regular')::int as ered,
           lower(b.s_title) as o1, b.volume_number as o2
      from b_res b
     where not v_has_q or b.sc >= v_min_score
    union all
    select 'merchandise', m.id, m.title, m.s_title, m.image_url, m.series_id, m.s_title, m.merch_type::text,
           null, null, m.pub_name, m.s_status::text, null::text[], m.price,
           (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.merchandise_id = m.id),
           m.sc, m.sc, case when v_has_q then null else m.created_at end, 0, lower(m.s_title), null
      from m_res m
     where not v_has_q or m.sc >= v_min_score
    union all
    select mp.r, mp.pid, mp.pname,
           (case mp.r
              when 'author' then (select count(*) from public.book_authors x where x.author_id = mp.pid)
              when 'illustrator' then (select count(*) from public.book_illustrators x where x.illustrator_id = mp.pid)
              else (select count(*) from public.book_translators x where x.translator_id = mp.pid)
            end)::text,
           null, null, null, mp.r, null, null, null, null, null, null, null,
           mp.sc, mp.sc, null, 0, lower(mp.pname), null
      from mp
     where mp.sc >= v_min_score
    union all
    select 'publisher', mpub.pid, mpub.pname,
           ((select count(*) from public.series s where s.publisher_id = mpub.pid))::text,
           (select p.logo_url from public.publishers p where p.id = mpub.pid),
           null, null, null, null, null, null, null, null, null, null,
           mpub.sc, mpub.sc, null, 0, lower(mpub.pname), null
      from mpub
     where mpub.sc >= v_min_score
  ),
  ranked as (
    select r.*,
           row_number() over (
             partition by r.k
             order by r.rk desc, r.rcreated desc nulls last, r.ered, r.o1, r.o2 nulls last, lower(r.rtitle)
           ) as rn,
           count(*) over (partition by r.k) as total
      from results r
  )
  select r.k, r.rid, r.rtitle, r.rsub, r.rimg, r.rsid, r.rstitle, r.rtype, r.redition, r.rvol,
         r.rpub, r.rstatus, r.rgenres, r.rprice, r.rmine, r.rscore, r.total
    from ranked r
   where r.rn <= v_limit
   order by r.k, r.rn;
end;
$$;

grant execute on function public.search_books(
  text, uuid[], text[], uuid[], public.completion_status[], public.collection_status[],
  uuid[], uuid[], uuid[], integer
) to anon, authenticated;

-- 2. Home shelves ---------------------------------------------------------------------
create or replace function public.get_genre_shelves(
  p_per_genre integer default 24,
  p_group_by  text default 'author'
)
returns table (
  genre_id    uuid,
  genre_name  text,
  genre_slug  text,
  genre_total bigint,
  series      jsonb
)
language sql
stable
set search_path = public
set work_mem = '16MB'     -- the per-genre ranking sort (11k rows) still spilled 2.2 MB to disk on production
as $$
  with
  -- How many times each name is credited in each series. series_overview lists a series' names most
  -- credited first, then by name; the shelves sort by the first one.
  au_n as (
    select bk.series_id, a.name, count(*) as n
      from public.books bk
      join public.book_authors ba on ba.book_id = bk.id
      join public.authors a on a.id = ba.author_id
     group by bk.series_id, a.name
  ),
  au as (
    select x.series_id, array_agg(x.name order by x.n desc, x.name) as names from au_n x group by x.series_id
  ),
  il as (
    select distinct on (x.series_id) x.series_id, x.name
      from (select bk.series_id, i.name, count(*) as n
              from public.books bk
              join public.book_illustrators bi on bi.book_id = bk.id
              join public.illustrators i on i.id = bi.illustrator_id
             group by bk.series_id, i.name) x
     order by x.series_id, x.n desc, x.name
  ),
  tr as (
    select distinct on (x.series_id) x.series_id, x.name
      from (select bk.series_id, t.name, count(*) as n
              from public.books bk
              join public.book_translators bt on bt.book_id = bk.id
              join public.translators t on t.id = bt.translator_id
             group by bk.series_id, t.name) x
     order by x.series_id, x.n desc, x.name
  ),
  -- Only series with at least one book are shelved (merchandise-only series live under /merchandise).
  vols as (
    select bk.series_id,
           count(*) filter (where bk.edition_type = 'regular')::integer  as regular_count,
           count(*) filter (where bk.edition_type <> 'regular')::integer as special_count
      from public.books bk
     group by bk.series_id
  ),
  -- Only what the ordering needs: the window sort stays small (the full cards are built for the
  -- selected rows only).
  shelf as (
    select s.id, lower(s.title) as title_l, p.name as publisher_name,
           au.names[1] as author1, il.name as illustrator1, tr.name as translator1
      from vols v
      join public.series s on s.id = v.series_id
      left join public.publishers p on p.id = s.publisher_id
      left join au on au.series_id = s.id
      left join il on il.series_id = s.id
      left join tr on tr.series_id = s.id
  ),
  base as (
    select g.id as gid, g.name as gname, g.slug as gslug, g.sort_order as gsort, sh.*
      from public.genres g
      join public.series_genres sg on sg.genre_id = g.id
      join shelf sh on sh.id = sg.series_id
    union all
    select null::uuid, 'Uncategorized', 'uncategorized', 2147483647, sh.*
      from shelf sh
     where not exists (select 1 from public.series_genres sg where sg.series_id = sh.id)
  ),
  keyed as (
    select b.*,
           case p_group_by
             when 'translator'  then b.translator1
             when 'publisher'   then b.publisher_name
             when 'illustrator' then b.illustrator1
             else b.author1
           end as group_key
      from base b
  ),
  ranked as (
    select k.gid, k.gname, k.gslug, k.gsort, k.id, k.group_key,
           count(*) over (partition by k.gid) as total,
           row_number() over (
             partition by k.gid
             order by lower(k.group_key) nulls last,
                      lower(k.author1) nulls last,
                      lower(k.translator1) nulls last,
                      lower(k.publisher_name) nulls last,
                      lower(k.illustrator1) nulls last,
                      k.title_l,
                      k.id
           ) as rn
      from keyed k
  )
  select r.gid, r.gname, r.gslug, max(r.total) as genre_total,
         jsonb_agg(
           jsonb_build_object(
             'id',                   s.id,
             'title',                s.title,
             'original_title',       s.original_title,
             'cover_url',            s.cover_url,
             'series_type',          s.series_type,
             'completion_status',    s.completion_status,
             'regular_volume_count', v.regular_count,
             'special_volume_count', v.special_count,
             'publisher_name',       p.name,
             'author_names',         coalesce(au.names, '{}'),
             'group_key',            r.group_key)
           order by r.rn)
    from ranked r
    join public.series s on s.id = r.id
    join vols v on v.series_id = r.id
    left join public.publishers p on p.id = s.publisher_id
    left join au on au.series_id = r.id
   where r.rn <= least(greatest(p_per_genre, 1), 100)
   group by r.gid, r.gname, r.gslug, r.gsort
   order by r.gsort, r.gname;
$$;

grant execute on function public.get_genre_shelves(integer, text) to anon, authenticated;

-- Book -> series lookups for the credit tables from a small index instead of the wide books heap
-- (synopses make it ~75 MB on production).
create index if not exists books_id_series_idx on public.books (id, series_id);

-- 3. Admin series list: first page in title order without building every card --------------
create index if not exists series_title_idx on public.series (title);

-- 4. Merchandise filter counts ----------------------------------------------------------------
-- {"total": n, "types": {"figure": n, ...}, "series": [{"id", "title", "count"}, ...]} (series by title)
create or replace function public.get_merch_facets()
returns jsonb
language sql
stable
security invoker
set search_path = public
as $$
  select jsonb_build_object(
    'total', (select count(*) from public.merchandise),
    'types', coalesce((select jsonb_object_agg(t.merch_type, t.n)
                         from (select m.merch_type, count(*) as n from public.merchandise m group by m.merch_type) t), '{}'::jsonb),
    'series', coalesce((select jsonb_agg(jsonb_build_object('id', s.id, 'title', s.title, 'count', c.n) order by s.title, s.id)
                          from (select m.series_id, count(*) as n from public.merchandise m group by m.series_id) c
                          join public.series s on s.id = c.series_id), '[]'::jsonb)
  )
$$;

grant execute on function public.get_merch_facets() to anon, authenticated;
