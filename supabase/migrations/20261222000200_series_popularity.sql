-- =============================================================================
-- Book Shelf :: 20261222 0200 :: how many readers have a series on their shelf
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Until it is applied the Librarian chat gets PGRST202 (function not found) and orders its
-- recommendations by catalog facts alone (supabase/functions/chat/core/recommendScore.ts).
--
-- public.series_popularity(p_series_ids) returns one row per requested series:
--   readers = the number of distinct users who have any book or merchandise item of the series on
--             their shelf, as owned or as want (the two values of public.collection_status).
--
-- PRIVACY
--   * user_collections is owner-only under row level security. This function is SECURITY DEFINER so
--     that it can count across users; it returns COUNTS ONLY: never a user id, a book, a status or a date.
--   * A series with fewer than 5 readers returns 0, exactly like a series nobody has. A count can
--     therefore never point at one person or a small group of friends ("someone has this obscure
--     series"), and "one more reader since yesterday" is not visible below the threshold either.
--   * The caller chooses only which series to count. There is no user parameter and no way to ask
--     about a single book, a status or a time span.
--
-- COST (the public role has a 3 s statement timeout)
--   At most 100 series per call; more ids are ignored. Per series: one range scan of
--   books_series_order_idx (series_id is its leading column) and of merchandise_series_idx, then one
--   probe per item into the partial indexes user_collections_book_idx / user_collections_merch_idx.
--   No new index is needed: every step is an index lookup, and the work grows with the catalog rows
--   of the 100 series (a few thousand books at most), not with the size of user_collections.
--
-- Stores nothing and changes nothing. Can be run twice.
--
-- Rollback:
--   drop function if exists public.series_popularity(uuid[]);
-- =============================================================================

create or replace function public.series_popularity(p_series_ids uuid[])
returns table (
  series_id uuid,
  readers   integer   -- distinct users with the series on their shelf; 0 when fewer than 5
)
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
  shelved as (            -- UNION (not UNION ALL): one row per (series, user), books and merchandise together
    select b.series_id, uc.user_id
      from ids
      join public.books b on b.series_id = ids.id
      join public.user_collections uc on uc.book_id = b.id
     where uc.status in ('owned', 'want')
    union
    select m.series_id, uc.user_id
      from ids
      join public.merchandise m on m.series_id = ids.id
      join public.user_collections uc on uc.merchandise_id = m.id
     where uc.status in ('owned', 'want')
  ),
  counted as (
    select s.series_id, count(*)::integer as n
      from shelved s
     group by s.series_id
  )
  select ids.id,
         case when coalesce(c.n, 0) >= 5 then c.n else 0 end   -- the privacy threshold, see the header
    from ids
    left join counted c on c.series_id = ids.id
$$;

comment on function public.series_popularity(uuid[]) is
  'Readers (distinct users, owned or want) per series, for at most 100 series. Counts only; 0 below 5 readers so that a count never points at one person.';

revoke execute on function public.series_popularity(uuid[]) from public;
grant execute on function public.series_popularity(uuid[]) to anon, authenticated;
