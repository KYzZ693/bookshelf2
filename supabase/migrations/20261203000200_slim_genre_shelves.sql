-- =============================================================================
-- Book Shelf :: 20261203 0200 :: Smaller home shelves
-- get_genre_shelves() returned every column of series_overview for each of the ~550 series on
-- the home page (description, dates, ids ...), about 520 KB of JSON. A shelf card only shows the
-- fields below, so only those are sent (about half the size). Same rows, same order, same result
-- columns; the series items simply carry fewer keys.
-- =============================================================================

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
as $$
  with shelf_series as (
    select so.* from public.series_overview so
     where so.regular_volume_count + so.special_volume_count > 0
  ),
  base as (
    select g.id as gid, g.name as gname, g.slug as gslug, g.sort_order as gsort, so as srow
      from public.genres g
      join public.series_genres sg on sg.genre_id = g.id
      join shelf_series so on so.id = sg.series_id
    union all
    select null::uuid, 'Uncategorized', 'uncategorized', 2147483647, so
      from shelf_series so
     where cardinality(so.genre_ids) = 0
  ),
  keyed as (
    select b.*,
           case p_group_by
             when 'translator'  then (b.srow).translator_names[1]
             when 'publisher'   then (b.srow).publisher_name
             when 'illustrator' then (b.srow).illustrator_names[1]
             else (b.srow).author_names[1]
           end as group_key
      from base b
  ),
  ranked as (
    select k.*,
           row_number() over (
             partition by k.gid
             order by lower(k.group_key) nulls last,
                      lower((k.srow).author_names[1]) nulls last,
                      lower((k.srow).translator_names[1]) nulls last,
                      lower((k.srow).publisher_name) nulls last,
                      lower((k.srow).illustrator_names[1]) nulls last,
                      lower((k.srow).title)
           ) as rn
      from keyed k
  )
  select r.gid, r.gname, r.gslug, count(*) as genre_total,
         coalesce(
           jsonb_agg(
                    jsonb_build_object(
                      'id',                   (r.srow).id,
                      'title',                (r.srow).title,
                      'original_title',       (r.srow).original_title,
                      'cover_url',            (r.srow).cover_url,
                      'series_type',          (r.srow).series_type,
                      'completion_status',    (r.srow).completion_status,
                      'regular_volume_count', (r.srow).regular_volume_count,
                      'special_volume_count', (r.srow).special_volume_count,
                      'publisher_name',       (r.srow).publisher_name,
                      'author_names',         (r.srow).author_names,
                      'group_key',            r.group_key)
                  order by r.rn)
             filter (where r.rn <= least(greatest(p_per_genre, 1), 100)),
           '[]'::jsonb)
    from ranked r
   group by r.gid, r.gname, r.gslug, r.gsort
   order by r.gsort, r.gname;
$$;
