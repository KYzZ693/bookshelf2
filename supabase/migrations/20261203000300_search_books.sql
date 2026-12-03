-- =============================================================================
-- Book Shelf :: 20261203 0300 :: Book-first search
--
-- search_catalog() answers "series, books, merchandise, people and publishers" in one go and
-- joins series, authors and publishers for every candidate; it takes ~1.2 s in the database and
-- times out on a one-letter query. The search box wants the *volume* the reader is thinking of,
-- so this adds search_books():
--   * results are volumes (and merchandise / creators / publishers), never series pages
--   * "witch watch 3", "สไลม์ เล่ม 5", "vol.12" put that volume first
--   * the text to search (volume title + series title + original title + ISBN) is kept on the
--     book itself and has its own trigram index, so no join is needed to find candidates
--   * a plain substring match is tried first; fuzzy (typo) matching only runs when that finds
--     almost nothing
--   * one-letter queries are refused instead of scanning everything
-- search_catalog() is left in place (nothing else is changed).
-- =============================================================================

-- 1. The text a volume is found by --------------------------------------------
alter table public.books add column if not exists search_text text;

create or replace function public.book_search_text(p_title text, p_isbn text, p_series_title text, p_series_original text)
returns text
language sql
immutable
parallel safe
as $$
  select lower(
    coalesce(p_title, '') || ' ' || coalesce(p_series_title, '') || ' ' || coalesce(p_series_original, '') || ' ' ||
    coalesce(p_isbn, '') || ' ' || replace(coalesce(p_isbn, ''), '-', '')
  )
$$;

create or replace function public.books_set_search_text()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  select public.book_search_text(new.title, new.isbn, s.title, s.original_title)
    into new.search_text
    from public.series s
   where s.id = new.series_id;
  return new;
end;
$$;

drop trigger if exists books_search_text on public.books;
create trigger books_search_text
  before insert or update of title, isbn, series_id on public.books
  for each row execute function public.books_set_search_text();

-- Renaming a series changes the text its volumes are found by.
create or replace function public.series_refresh_book_search()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  update public.books b
     set search_text = public.book_search_text(b.title, b.isbn, new.title, new.original_title)
   where b.series_id = new.id;
  return null;
end;
$$;

drop trigger if exists series_refresh_book_search on public.series;
create trigger series_refresh_book_search
  after update of title, original_title on public.series
  for each row
  when (old.title is distinct from new.title or old.original_title is distinct from new.original_title)
  execute function public.series_refresh_book_search();

update public.books b
   set search_text = public.book_search_text(b.title, b.isbn, s.title, s.original_title)
  from public.series s
 where s.id = b.series_id;

create index if not exists books_search_text_trgm on public.books using gin (search_text extensions.gin_trgm_ops);

-- 2. A cheaper ranking helper: the fuzzy (trigram) branch only runs when asked for.
create or replace function public.text_match_score2(p_field text, p_query text, p_fuzzy boolean)
returns real
language sql
immutable
parallel safe
set search_path = public, extensions
as $$
  select case
    when p_field is null or p_query is null or p_query = '' then 0
    when lower(p_field) = p_query then 1.0
    when left(lower(p_field), char_length(p_query)) = p_query then 0.9
    when strpos(lower(p_field), p_query) > 0 then 0.8
    when p_fuzzy then greatest(
      extensions.word_similarity(p_query, lower(p_field)),
      extensions.similarity(p_query, lower(p_field))
    ) * 0.7
    else 0
  end::real
$$;

-- 3. The search ------------------------------------------------------------------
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
