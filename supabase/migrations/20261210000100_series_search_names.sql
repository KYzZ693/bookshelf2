-- =============================================================================
-- Book Shelf :: 20261210 0100 :: Hidden search names (Thai, English, Japanese)
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Rollback: supabase/rollbacks/20261210000100_series_search_names.rollback.sql
--
-- Owner request (2026-12-10): every book can be found by its Thai, English and Japanese name, and the
-- series and book names shown on the site do not change. So the extra names are hidden search keys:
-- they live in their own table (series_search_names), search matches them, and they are never a title.
--
--   1. search_norm(text): one immutable normaliser for the stored names and for the query (NFKC, lower case,
--      romaji macrons and circumflexes folded, punctuation read as spaces ("tenshi-sama" = "tenshi sama",
--      "Re:Zero" = "re zero"); Thai and Japanese characters untouched).
--      search_words_match(): the word-by-word match for loosely typed romaji ("otonari tenshi sama").
--   2. series_search_names: the table, its indexes, RLS (public read, admin-only writes).
--   3. search_series() and search_books(): a query also matches the hidden names. A name match scores
--      like original_title (x0.85 of a title match) and the best of title, original title and names
--      wins. Books match through their series' names, so the volume logic is unchanged ("kusuriya 3"
--      ranks volume 3 first). Merchandise matches through its series' names too.
--      Signatures, return tables, language, volatility, search_path and grants are unchanged; the
--      bodies are those production runs today (20261205000100 and 20261206000100, checked against
--      pg_proc.prosrc on 2026-12-10) plus the lines that mention v_ncore / nm.
--      search_catalog() (the fallback the app only uses when search_books is missing) is not changed.
--
-- With an empty table the functions return exactly what they returned before.
-- The weekly importer never writes this table. Rows follow their series (on delete cascade), so if an
-- import ever re-creates a series, re-run the names upload: it is keyed on series.source_ref.
-- =============================================================================

-- 1. One normaliser for names and queries ------------------------------------------------
-- SQL-standard body: the names are bound at creation, the planner inlines it, and it can be indexed.
create or replace function public.search_norm(p_text text)
returns text
language sql
immutable
parallel safe
return btrim(regexp_replace(
  translate(lower(normalize(p_text, NFKC)), 'āâīîūûēêōô', 'aaiiuueeoo'),
  '[-\s!-/:-@\[-`{-~‐-―‘’‚“”„‥…・･、。「」『』〜]+', ' ', 'g'));

-- Loose romaji: true when every word of the query equals or starts some word of the (normalised) name, in any
-- order. The name may hold words the query leaves out (particles, a subtitle).
create or replace function public.search_words_match(p_name_norm text, p_words text[])
returns boolean
language sql
immutable
parallel safe
return cardinality(p_words) > 0 and not exists (
  select 1 from unnest(p_words) as q (word)
   where not exists (select 1 from unnest(string_to_array(p_name_norm, ' ')) as n (word) where starts_with(n.word, q.word)));

grant execute on function public.search_words_match(text, text[]) to anon, authenticated;

grant execute on function public.search_norm(text) to anon, authenticated;

-- 2. The table ---------------------------------------------------------------------------
create table if not exists public.series_search_names (
  id         uuid primary key default gen_random_uuid(),
  series_id  uuid not null references public.series (id) on delete cascade,
  name       text not null check (char_length(name) between 1 and 300),
  lang       text not null check (lang in ('th', 'en', 'ja', 'ja-Latn')),   -- ja-Latn = romaji
  source     text not null check (char_length(source) between 1 and 60),    -- anilist, wikidata, mangaupdates, publisher-page, ...
  source_url text,
  created_at timestamptz not null default now(),
  -- What search compares: search_norm(name), stored. Without it every query that the trigram index cannot
  -- narrow (2 characters, as in most kanji queries) would normalise every name again, ~8 us a row.
  -- If search_norm() ever changes, rewrite this column (update ... set name = name).
  name_norm  text generated always as (public.search_norm(name)) stored
);

comment on table public.series_search_names is
  'Hidden search keys: other names (Thai, English, Japanese, romaji) a series is found by. Never shown as a title.';

-- One name once per series. It leads with series_id, so it is also the index for "the names of a series"
-- (the app's Matches line, the cascade from series) - a second index on series_id alone would be a copy.
create unique index if not exists series_search_names_series_name_key
  on public.series_search_names (series_id, lower(name));

create index if not exists series_search_names_norm_trgm
  on public.series_search_names using gin (name_norm extensions.gin_trgm_ops);

alter table public.series_search_names enable row level security;

grant select on public.series_search_names to anon, authenticated;
grant insert, update, delete on public.series_search_names to authenticated;

drop policy if exists "series_search_names: public read" on public.series_search_names;
drop policy if exists "series_search_names: admin insert" on public.series_search_names;
drop policy if exists "series_search_names: admin update" on public.series_search_names;
drop policy if exists "series_search_names: admin delete" on public.series_search_names;

create policy "series_search_names: public read" on public.series_search_names
  for select to anon, authenticated using (true);
create policy "series_search_names: admin insert" on public.series_search_names
  for insert to authenticated with check ((select public.is_admin()));
create policy "series_search_names: admin update" on public.series_search_names
  for update to authenticated using ((select public.is_admin())) with check ((select public.is_admin()));
create policy "series_search_names: admin delete" on public.series_search_names
  for delete to authenticated using ((select public.is_admin()));

-- 3. search_series(): also matches the hidden names -------------------------------------------
create or replace function public.search_series(
  p_query           text default '',
  p_publisher_ids   uuid[] default null,
  p_item_types      text[] default null,
  p_genre_ids       uuid[] default null,
  p_statuses        public.completion_status[] default null,
  p_collection      public.collection_status[] default null,
  p_author_ids      uuid[] default null,
  p_illustrator_ids uuid[] default null,
  p_translator_ids  uuid[] default null,
  p_limit           integer default 24,
  p_offset          integer default 0
)
returns table (
  series_id         uuid,
  title             text,
  original_title    text,
  series_type       text,
  completion_status text,
  publisher_name    text,
  cover_url         text,
  cover_is_special  boolean,   -- true only when the cover is a special edition's (square) photo, the last resort
  best_book_id      uuid,
  best_volume       numeric,
  best_edition_type text,
  best_is_volume_hit boolean,
  match_count       bigint,
  score             real,
  latest_added_at   timestamptz,
  total_series      bigint,
  total_books       bigint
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
  v_ncore        text;     -- v_core through search_norm(): what the hidden names are compared with
  v_ncore_pat    text;
  v_name_q       boolean;  -- the normalised query still has 2+ characters
  v_toks         text[];   -- its words (2+ characters, no particles), for the word-by-word name match
  v_tok_pats     text[];
  v_tok_long     text;     -- LIKE pattern of the longest word: the one the trigram index narrows best
  v_uid          uuid := auth.uid();
  v_limit        integer := least(greatest(coalesce(p_limit, 24), 1), 100);
  v_offset       integer;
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
  v_ncore := public.search_norm(v_core);
  v_ncore_pat := '%' || replace(replace(replace(v_ncore, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_name_q := char_length(v_ncore) >= 2;
  -- Loose romaji ("otonari tenshi sama"): the words of the query, without particles. search_norm() has
  -- already turned punctuation (and with it %, _ and the backslash) into spaces, so the patterns need no escaping.
  select coalesce(array_agg(w.t order by w.ord), '{}')
    into v_toks
    from (select t, ord from unnest(string_to_array(v_ncore, ' ')) with ordinality as u (t, ord)
           where char_length(t) >= 2 and t <> all (array['no', 'ni', 'wa', 'ga', 'wo', 'to', 'de', 'ka', 'mo'])
           limit 8) w;
  if cardinality(v_toks) < 2 then v_toks := '{}'; end if;   -- one word is the plain substring match
  select coalesce(array_agg('%' || t || '%'), '{}') into v_tok_pats from unnest(v_toks) t;
  select '%' || t || '%' into v_tok_long from unnest(v_toks) t order by char_length(t) desc limit 1;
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
         -- volumes of the series a hidden name finds. Names first, then their books: as "series_id in (...)" the
         -- name filter ran once per book (20 s on production, measured read-only).
         + (select count(*) from (select 1
                                    from (select distinct n.series_id from public.series_search_names n
                                           where v_name_q and (n.name_norm like v_ncore_pat
                                              or (n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats)
                                                  and public.search_words_match(n.name_norm, v_toks)))) m
                                    join public.books b on b.series_id = m.series_id limit 3) x)
         + (select count(*) from (select 1 from public.authors a where lower(a.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.illustrators i where lower(i.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.translators t where lower(t.name) like v_core_pat limit 3) x)
         + (select count(*) from (select 1 from public.publishers p where lower(p.name) like v_core_pat limit 3) x)
      into v_hits;
    v_fuzzy := v_hits < 3;
  end if;

  v_offset := greatest(coalesce(p_offset, 0), 0);

  -- Browsing (no text): start from series, not from all 37k books. Same filters, same ordering as the
  -- general path's "not v_has_q" branch (latest_added_at desc, title, id). People / collection filters
  -- still go through the general path (they are rare and selective).
  -- The publisher filter uses s.publisher_id here, the general path uses coalesce(b.publisher_id,
  -- s.publisher_id): in production every book's publisher equals its series' publisher (checked: 0 mixed
  -- series), so the two are equivalent.
  if not v_has_q and not v_people_set and p_collection is null then
    return query
    with ss as (
      select s.id, s.title, s.original_title, s.series_type, s.completion_status, s.cover_url, p.name as pub
        from public.series s
        left join public.publishers p on p.id = s.publisher_id
       where (p_publisher_ids is null or s.publisher_id = any (p_publisher_ids))
         and (p_statuses is null or s.completion_status = any (p_statuses))
         and (p_genre_ids is null or exists (
               select 1 from public.series_genres sg where sg.series_id = s.id and sg.genre_id = any (p_genre_ids)))
    ),
    agg as (
      select ss.*, x.n, x.latest
        from ss
        cross join lateral (
          select count(*) as n, max(b.created_at) as latest
            from public.books b
           where b.series_id = ss.id
             and (not v_types_set or b.item_type = any (v_formats) or (v_want_special and b.edition_type <> 'regular'))
        ) x
       where x.n > 0
    ),
    counted as (
      select a.*, count(*) over () as ts, (sum(a.n) over ())::bigint as tb from agg a
    ),
    pg as (
      select * from counted c order by c.latest desc nulls last, lower(c.title), c.id limit v_limit offset v_offset
    )
    select pg.id, pg.title, pg.original_title, pg.series_type::text, pg.completion_status::text, pg.pub,
           coalesce(br.cover_url, nullif(pg.cover_url, ''), nullif(fb.cover_url, '')),
           (br.cover_url is null and nullif(pg.cover_url, '') is null and nullif(fb.cover_url, '') is not null and fb.edition_type <> 'regular'),
           fb.id, fb.volume_number, fb.edition_type::text, false, pg.n, 0::real, pg.latest, pg.ts, pg.tb
      from pg
      left join lateral (
        select b.id, b.volume_number, b.edition_type, b.cover_url
          from public.books b
         where b.series_id = pg.id
           and (not v_types_set or b.item_type = any (v_formats) or (v_want_special and b.edition_type <> 'regular'))
         order by (b.edition_type <> 'regular'), b.volume_number nulls last, b.id
         limit 1
      ) fb on true
      -- Same cover rule as the general path: the first matching regular volume with a cover (so a
      -- "light novel" filter shows the LN cover of a series that also has manga), then the series cover.
      left join lateral (
        select nullif(b.cover_url, '') as cover_url
          from public.books b
         where b.series_id = pg.id
           and b.edition_type = 'regular'
           and nullif(b.cover_url, '') is not null
           and (not v_types_set or b.item_type = any (v_formats) or (v_want_special and b.edition_type <> 'regular'))
         order by b.volume_number nulls last, b.id
         limit 1
      ) br on true
     order by pg.latest desc nulls last, lower(pg.title), pg.id;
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
  -- Hidden search names (series_search_names): each series' best-matching name. Never shown as a title.
  nm as (
    select n.series_id as sid,
           max(greatest(public.text_match_score2(n.name_norm, v_ncore, v_fuzzy),
                        -- every word of the query starts a word of the name, in any order: a little below "contains" (0.8)
                        case when n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats)
                                  and public.search_words_match(n.name_norm, v_toks) then 0.75 else 0 end))::real as sc
      from public.series_search_names n
     where v_has_q and v_name_q
       and (n.name_norm like v_ncore_pat
            or (v_fuzzy and v_ncore <% n.name_norm)
            or (n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats) and public.search_words_match(n.name_norm, v_toks)))
     group by n.series_id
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
    select b.id from public.books b where b.series_id in (select sid from nm)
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
        coalesce(nm.sc, 0) * 0.85,       -- a hidden name counts like the original title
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
    left join nm on nm.sid = b.series_id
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
  -- Every volume that matches, as search_books() would list it. A volume asked for by number outranks
  -- weaker matches of other volumes.
  matched as (
    select b.*, (b.sc + case when b.vol_hit then 0.3 else 0 end)::real as rk
      from b_res b
     where not v_has_q or b.sc >= v_min_score
  ),
  agg as (
    select m.series_id as sid, count(*) as n, max(m.rk) as top_rk, max(m.created_at) as latest
      from matched m
     group by m.series_id
  ),
  -- The best match of each series: best rank, a regular volume before a special edition, lowest volume.
  best as (
    select distinct on (m.series_id) m.series_id as sid, m.id as bid, m.volume_number as bvol, m.edition_type::text as bed,
           m.vol_hit as bhit, m.cover_url as bcover, m.pub_name as bpub
      from matched m
     order by m.series_id, m.rk desc, (m.edition_type <> 'regular'), m.volume_number nulls last, m.id
  ),
  -- The cover of the best matching regular volume that has one (regular covers share one 2:3 shape).
  best_regular as (
    select distinct on (m.series_id) m.series_id as sid, m.cover_url as rcover
      from matched m
     where m.edition_type = 'regular' and nullif(m.cover_url, '') is not null
     order by m.series_id, m.rk desc, m.volume_number nulls last, m.id
  ),
  grouped as (
    select s.id as g_id, s.title as g_title, s.original_title as g_original, s.series_type::text as g_type,
           s.completion_status::text as g_status,
           coalesce(ps.name, bst.bpub) as g_pub,
           coalesce(br.rcover, nullif(s.cover_url, ''), nullif(bst.bcover, '')) as g_cover,
           (br.rcover is null and nullif(s.cover_url, '') is null and nullif(bst.bcover, '') is not null and bst.bed <> 'regular') as g_special_cover,
           bst.bid, bst.bvol, bst.bed, bst.bhit,
           a.n as g_n, a.top_rk as g_score, a.latest as g_latest
      from agg a
      join public.series s on s.id = a.sid
      join best bst on bst.sid = a.sid
      left join best_regular br on br.sid = a.sid
      left join public.publishers ps on ps.id = s.publisher_id
  ),
  counted as (
    select g.*, count(*) over () as g_total_series, (sum(g.g_n) over ())::bigint as g_total_books
      from grouped g
  )
  select c.g_id, c.g_title, c.g_original, c.g_type, c.g_status, c.g_pub, c.g_cover, c.g_special_cover,
         c.bid, c.bvol, c.bed, c.bhit, c.g_n, c.g_score, c.g_latest, c.g_total_series, c.g_total_books
    from counted c
   order by
     case when v_has_q then c.g_score end desc nulls last,
     case when v_has_q then c.g_n end desc nulls last,
     case when not v_has_q then c.g_latest end desc nulls last,
     lower(c.g_title),
     c.g_id
   limit v_limit offset v_offset;
end;
$$;

grant execute on function public.search_series(
  text, uuid[], text[], uuid[], public.completion_status[], public.collection_status[],
  uuid[], uuid[], uuid[], integer, integer
) to anon, authenticated;

-- 4. search_books(): also matches the hidden names ---------------------------------------------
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
  v_ncore        text;     -- v_core through search_norm(): what the hidden names are compared with
  v_ncore_pat    text;
  v_name_q       boolean;  -- the normalised query still has 2+ characters
  v_toks         text[];   -- its words (2+ characters, no particles), for the word-by-word name match
  v_tok_pats     text[];
  v_tok_long     text;     -- LIKE pattern of the longest word: the one the trigram index narrows best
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
  v_ncore := public.search_norm(v_core);
  v_ncore_pat := '%' || replace(replace(replace(v_ncore, '\', '\\'), '%', '\%'), '_', '\_') || '%';
  v_name_q := char_length(v_ncore) >= 2;
  -- Loose romaji ("otonari tenshi sama"): the words of the query, without particles. search_norm() has
  -- already turned punctuation (and with it %, _ and the backslash) into spaces, so the patterns need no escaping.
  select coalesce(array_agg(w.t order by w.ord), '{}')
    into v_toks
    from (select t, ord from unnest(string_to_array(v_ncore, ' ')) with ordinality as u (t, ord)
           where char_length(t) >= 2 and t <> all (array['no', 'ni', 'wa', 'ga', 'wo', 'to', 'de', 'ka', 'mo'])
           limit 8) w;
  if cardinality(v_toks) < 2 then v_toks := '{}'; end if;   -- one word is the plain substring match
  select coalesce(array_agg('%' || t || '%'), '{}') into v_tok_pats from unnest(v_toks) t;
  select '%' || t || '%' into v_tok_long from unnest(v_toks) t order by char_length(t) desc limit 1;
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
         -- volumes of the series a hidden name finds. Names first, then their books: as "series_id in (...)" the
         -- name filter ran once per book (20 s on production, measured read-only).
         + (select count(*) from (select 1
                                    from (select distinct n.series_id from public.series_search_names n
                                           where v_name_q and (n.name_norm like v_ncore_pat
                                              or (n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats)
                                                  and public.search_words_match(n.name_norm, v_toks)))) m
                                    join public.books b on b.series_id = m.series_id limit 3) x)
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
  -- Hidden search names (series_search_names): each series' best-matching name. Never shown as a title.
  nm as (
    select n.series_id as sid,
           max(greatest(public.text_match_score2(n.name_norm, v_ncore, v_fuzzy),
                        -- every word of the query starts a word of the name, in any order: a little below "contains" (0.8)
                        case when n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats)
                                  and public.search_words_match(n.name_norm, v_toks) then 0.75 else 0 end))::real as sc
      from public.series_search_names n
     where v_has_q and v_name_q
       and (n.name_norm like v_ncore_pat
            or (v_fuzzy and v_ncore <% n.name_norm)
            or (n.name_norm like v_tok_long and n.name_norm like all (v_tok_pats) and public.search_words_match(n.name_norm, v_toks)))
     group by n.series_id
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
    select b.id from public.books b where b.series_id in (select sid from nm)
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
        coalesce(nm.sc, 0) * 0.85,       -- a hidden name counts like the original title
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
    left join nm on nm.sid = b.series_id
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
        coalesce((select nm.sc from nm where nm.sid = s.id), 0) * 0.72,   -- 0.85 (series) x 0.85 (hidden name)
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
           or s.id in (select sid from nm)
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
