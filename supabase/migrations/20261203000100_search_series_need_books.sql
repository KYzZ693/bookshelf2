-- =============================================================================
-- Book Shelf :: 20261203 0100 :: Search lists only series that have books
-- search_catalog() is unchanged except for one condition in the series results:
-- a series with no books at all (merchandise only) is not offered as a series page.
-- Its merchandise still appears in the merchandise results.
-- =============================================================================

create or replace function public.search_catalog(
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
  v_pat          text;
  v_tsq          tsquery;
  v_uid          uuid := auth.uid();
  v_limit        integer := least(greatest(coalesce(p_limit, 24), 1), 200);
  v_types_set    boolean := coalesce(cardinality(p_item_types), 0) > 0;
  v_formats      public.book_format[] := '{}';
  v_want_special boolean := false;
  v_want_merch   boolean := true;
  v_people_set   boolean;
  v_min_score    constant real := 0.3;
begin
  v_has_q := char_length(v_q) > 0;
  v_pat := '%' || replace(replace(replace(v_q, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_tsq := case when v_has_q then websearch_to_tsquery('simple', v_q) end;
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

  return query
  with
  -- People / publishers that match the text query -----------------------------
  mp as (
    select 'author'::text as r, a.id as pid, a.name as pname, public.text_match_score(a.name, v_q) as sc
      from public.authors a
     where v_has_q and (lower(a.name) like v_pat or v_q <% lower(a.name))
    union all
    select 'illustrator', i.id, i.name, public.text_match_score(i.name, v_q)
      from public.illustrators i
     where v_has_q and (lower(i.name) like v_pat or v_q <% lower(i.name))
    union all
    select 'translator', t.id, t.name, public.text_match_score(t.name, v_q)
      from public.translators t
     where v_has_q and (lower(t.name) like v_pat or v_q <% lower(t.name))
  ),
  mpub as (
    select p.id as pid, p.name as pname, public.text_match_score(p.name, v_q) as sc
      from public.publishers p
     where v_has_q and (lower(p.name) like v_pat or v_q <% lower(p.name))
  ),
  -- Best people-match per book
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
  -- Series-level filters shared by every result kind (genre, status) ----------
  s_ok as (
    select s.*
      from public.series s
     where (p_genre_ids is null or exists (
              select 1 from public.series_genres sg
               where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
       and (p_statuses is null or s.completion_status = any (p_statuses))
  ),
  -- Books ---------------------------------------------------------------------
  b_cand as (
    select b.id from public.books b where not v_has_q
    union
    select b.id from public.books b
     where v_has_q and (lower(b.title) like v_pat or v_q <% lower(b.title) or b.search_tsv @@ v_tsq
                        or lower(b.isbn) = v_q)
    union
    select b.id from public.books b
      join public.series s on s.id = b.series_id
     where v_has_q and (lower(s.title) like v_pat or v_q <% lower(s.title)
                        or lower(s.original_title) like v_pat or s.search_tsv @@ v_tsq)
    union
    select bps.book_id from bps
    union
    select b.id from public.books b join mpub on mpub.pid = b.publisher_id
  ),
  b_res as (
    select
      b.*,
      s.title as s_title,
      s.completion_status as s_status,
      coalesce(pb.name, ps.name) as pub_name,
      case when not v_has_q then 0::real else greatest(
        public.text_match_score(b.title, v_q),
        case when b.search_tsv @@ v_tsq then 0.75 else 0 end,
        case when lower(b.isbn) = v_q then 1.0 else 0 end,
        public.text_match_score(s.title, v_q) * 0.9,
        public.text_match_score(s.original_title, v_q) * 0.85,
        coalesce(bps.sc, 0) * 0.85,
        public.text_match_score(coalesce(pb.name, ps.name), v_q) * 0.6
      )::real end as sc
    from b_cand c
    join public.books b on b.id = c.id
    join s_ok s on s.id = b.series_id
    left join public.publishers pb on pb.id = b.publisher_id
    left join public.publishers ps on ps.id = s.publisher_id
    left join bps on bps.book_id = b.id
    where (p_publisher_ids is null or coalesce(b.publisher_id, s.publisher_id) = any (p_publisher_ids))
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
  -- Series --------------------------------------------------------------------
  s_cand as (
    select s.id from public.series s where not v_has_q
    union
    select s.id from public.series s
     where v_has_q and (lower(s.title) like v_pat or v_q <% lower(s.title)
                        or lower(s.original_title) like v_pat or v_q <% lower(s.original_title)
                        or s.search_tsv @@ v_tsq)
    union
    select b.series_id from bps join public.books b on b.id = bps.book_id
    union
    select s.id from public.series s join mpub on mpub.pid = s.publisher_id
  ),
  s_res as (
    select
      s.*,
      p.name as pub_name,
      case when not v_has_q then 0::real else greatest(
        public.text_match_score(s.title, v_q),
        public.text_match_score(s.original_title, v_q) * 0.95,
        case when s.search_tsv @@ v_tsq then 0.75 else 0 end,
        coalesce((select max(bps.sc) from bps join public.books b on b.id = bps.book_id
                   where b.series_id = s.id), 0) * 0.85,
        public.text_match_score(p.name, v_q) * 0.6
      )::real end as sc
    from s_cand c
    join s_ok s on s.id = c.id
    left join public.publishers p on p.id = s.publisher_id
    -- A series is a page of volumes. Series that only hold merchandise are reached through the
    -- merchandise results (and the Merchandise gallery), so they are not listed as series.
    where exists (select 1 from public.books bk where bk.series_id = s.id)
      and (p_publisher_ids is null or s.publisher_id = any (p_publisher_ids)
           or exists (select 1 from public.books b
                       where b.series_id = s.id and b.publisher_id = any (p_publisher_ids)))
      and (not v_types_set or s.series_type = any (v_formats))
      and (not v_people_set or exists (
             select 1 from public.books b
              where b.series_id = s.id
                and (p_author_ids is null or exists (
                       select 1 from public.book_authors x where x.book_id = b.id and x.author_id = any (p_author_ids)))
                and (p_illustrator_ids is null or exists (
                       select 1 from public.book_illustrators x where x.book_id = b.id and x.illustrator_id = any (p_illustrator_ids)))
                and (p_translator_ids is null or exists (
                       select 1 from public.book_translators x where x.book_id = b.id and x.translator_id = any (p_translator_ids)))))
      and (p_collection is null or (v_uid is not null and exists (
             select 1
               from public.user_collections uc
               left join public.books b on b.id = uc.book_id
               left join public.merchandise m on m.id = uc.merchandise_id
              where uc.user_id = v_uid
                and uc.status = any (p_collection)
                and coalesce(b.series_id, m.series_id) = s.id)))
  ),
  -- Merchandise ---------------------------------------------------------------
  m_res as (
    select
      m.*,
      s.title as s_title,
      s.completion_status as s_status,
      coalesce(pm.name, ps.name) as pub_name,
      case when not v_has_q then 0::real else greatest(
        public.text_match_score(m.title, v_q),
        public.text_match_score(s.title, v_q) * 0.85,
        public.text_match_score(coalesce(pm.name, ps.name), v_q) * 0.6
      )::real end as sc
    from public.merchandise m
    join s_ok s on s.id = m.series_id
    left join public.publishers pm on pm.id = m.publisher_id
    left join public.publishers ps on ps.id = s.publisher_id
    where v_want_merch
      and not v_people_set
      and (not v_has_q
           or lower(m.title) like v_pat or v_q <% lower(m.title)
           or lower(s.title) like v_pat or v_q <% lower(s.title)
           or exists (select 1 from mpub where mpub.pid = coalesce(m.publisher_id, s.publisher_id)))
      and (p_publisher_ids is null or coalesce(m.publisher_id, s.publisher_id) = any (p_publisher_ids))
      and (p_collection is null or (v_uid is not null and exists (
             select 1 from public.user_collections uc
              where uc.user_id = v_uid and uc.merchandise_id = m.id and uc.status = any (p_collection))))
  ),
  results as (
    select 'series'::text as k, s.id as rid, s.title as rtitle, s.original_title as rsub,
           s.cover_url as rimg, s.id as rsid, s.title as rstitle, s.series_type::text as rtype,
           null::text as redition, null::numeric as rvol, s.pub_name as rpub,
           s.completion_status::text as rstatus,
           (select array_agg(g.name order by g.sort_order, g.name)
              from public.series_genres sg join public.genres g on g.id = sg.genre_id
             where sg.series_id = s.id) as rgenres,
           null::numeric as rprice, null::text as rmine, s.sc as rscore,
           lower(s.title) as o1, null::numeric as o2
      from s_res s
     where not v_has_q or s.sc >= v_min_score
    union all
    select 'book', b.id, b.title, b.s_title, b.cover_url, b.series_id, b.s_title, b.item_type::text,
           b.edition_type::text, b.volume_number, b.pub_name, b.s_status::text, null::text[],
           b.price,
           (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.book_id = b.id),
           b.sc, lower(b.s_title), b.volume_number
      from b_res b
     where not v_has_q or b.sc >= v_min_score
    union all
    select 'merchandise', m.id, m.title, m.s_title, m.image_url, m.series_id, m.s_title, m.merch_type::text,
           null, null, m.pub_name, m.s_status::text, null::text[], m.price,
           (select uc.status::text from public.user_collections uc where uc.user_id = v_uid and uc.merchandise_id = m.id),
           m.sc, lower(m.s_title), null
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
           mp.sc, lower(mp.pname), null
      from mp
     where mp.sc >= v_min_score
    union all
    select 'publisher', mpub.pid, mpub.pname,
           ((select count(*) from public.series s where s.publisher_id = mpub.pid))::text,
           (select p.logo_url from public.publishers p where p.id = mpub.pid),
           null, null, null, null, null, null, null, null, null, null,
           mpub.sc, lower(mpub.pname), null
      from mpub
     where mpub.sc >= v_min_score
  ),
  ranked as (
    select r.*,
           row_number() over (partition by r.k order by r.rscore desc, r.o1, r.o2 nulls last, lower(r.rtitle)) as rn,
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
