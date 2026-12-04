-- =============================================================================
-- Book Shelf :: 20261204 0300 :: "New this week" pop-up
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- Until it is applied the pop-up stays silently off: the client treats the missing function (PGRST202)
-- and the missing table (PGRST205 / 42P01) as "nothing to show" (src/api/updates.ts).
--
-- Signed-in users get a pop-up listing the books added in the past week, grouped by publisher and series.
--   * There is no import log, so "added on" is books.created_at (default now(), never changed by the
--     importer's upsert, indexed by books_created_idx).
--   * public.get_recent_additions() returns one row per (publisher, series) with the new books of the
--     window, the publisher totals (before the per-publisher cap) and the newest series first.
--     SECURITY INVOKER: the catalog tables are readable by everyone anyway. Executable by `authenticated` only.
--   * public.user_digest_state remembers, per user, up to which "added on" time the pop-up was acknowledged,
--     so it only shows again when something newer was added. Owner-only RLS.
-- Nothing else changes (no change to books, the importer or the weekly workflow).
-- =============================================================================

-- -----------------------------------------------------------------------------
-- Per-user "seen" state
-- -----------------------------------------------------------------------------
create table if not exists public.user_digest_state (
  user_id                uuid primary key references auth.users (id) on delete cascade,
  additions_seen_through timestamptz not null,
  updated_at             timestamptz not null default now()
);

drop trigger if exists user_digest_state_updated_at on public.user_digest_state;
create trigger user_digest_state_updated_at
  before update on public.user_digest_state
  for each row execute function public.set_updated_at();

alter table public.user_digest_state enable row level security;
revoke all on public.user_digest_state from public, anon, authenticated;
grant select, insert, update on public.user_digest_state to authenticated;

drop policy if exists "digest state: owner read" on public.user_digest_state;
create policy "digest state: owner read" on public.user_digest_state
  for select to authenticated using (user_id = (select auth.uid()));

drop policy if exists "digest state: owner insert" on public.user_digest_state;
create policy "digest state: owner insert" on public.user_digest_state
  for insert to authenticated with check (user_id = (select auth.uid()));

drop policy if exists "digest state: owner update" on public.user_digest_state;
create policy "digest state: owner update" on public.user_digest_state
  for update to authenticated
  using (user_id = (select auth.uid()))
  with check (user_id = (select auth.uid()));

-- -----------------------------------------------------------------------------
-- The week's additions
-- -----------------------------------------------------------------------------
create or replace function public.get_recent_additions(
  p_days                 integer default 7,
  p_series_per_publisher integer default 8
)
returns table (
  publisher_id           uuid,
  publisher_name         text,
  publisher_book_count   bigint,
  publisher_series_count bigint,
  series_id              uuid,
  series_title           text,
  series_type            text,
  cover_url              text,
  first_book_id          uuid,
  book_count             bigint,
  regular_count          bigint,
  special_count          bigint,
  min_volume             numeric,
  max_volume             numeric,
  latest_added_at        timestamptz
)
language sql
stable
security invoker
set search_path = public
as $$
  with params as (
    select least(greatest(coalesce(p_days, 7), 1), 31)                    as days,
           least(greatest(coalesce(p_series_per_publisher, 8), 1), 50)    as cap
  ),
  new_books as (
    select b.id,
           b.series_id,
           coalesce(b.publisher_id, s.publisher_id) as publisher_id,
           b.edition_type,
           b.volume_number,
           b.cover_url,
           b.created_at
    from public.books b
    join public.series s on s.id = b.series_id
    where b.created_at >= now() - make_interval(days => (select days from params))
  ),
  per_series as (
    select nb.publisher_id,
           nb.series_id,
           count(*)                                                        as book_count,
           count(*) filter (where nb.edition_type = 'regular')             as regular_count,
           count(*) filter (where nb.edition_type <> 'regular')            as special_count,
           min(nb.volume_number) filter (where nb.edition_type = 'regular') as min_volume,
           max(nb.volume_number) filter (where nb.edition_type = 'regular') as max_volume,
           max(nb.created_at)                                              as latest_added_at,
           (array_agg(nb.id order by (nb.edition_type <> 'regular'), nb.volume_number nulls last, nb.created_at, nb.id))[1]
                                                                           as first_book_id,
           (array_agg(nb.cover_url order by nb.volume_number nulls last, nb.created_at, nb.id)
              filter (where nb.edition_type = 'regular' and nb.cover_url is not null))[1]
                                                                           as regular_cover,
           (array_agg(nb.cover_url order by (nb.edition_type <> 'regular'), nb.volume_number nulls last, nb.created_at, nb.id)
              filter (where nb.cover_url is not null))[1]                  as any_cover
    from new_books nb
    group by nb.publisher_id, nb.series_id
  ),
  ranked as (
    select ps.*,
           sum(ps.book_count) over (partition by ps.publisher_id)          as publisher_book_count,
           count(*)           over (partition by ps.publisher_id)          as publisher_series_count,
           row_number() over (partition by ps.publisher_id
                              order by ps.latest_added_at desc, ps.series_id) as rn
    from per_series ps
  )
  select r.publisher_id,
         p.name::text,
         r.publisher_book_count::bigint,
         r.publisher_series_count::bigint,
         r.series_id,
         s.title::text,
         s.series_type::text,
         coalesce(r.regular_cover, s.cover_url, r.any_cover)::text,
         r.first_book_id,
         r.book_count,
         r.regular_count,
         r.special_count,
         r.min_volume,
         r.max_volume,
         r.latest_added_at
  from ranked r
  join public.series s on s.id = r.series_id
  left join public.publishers p on p.id = r.publisher_id
  where r.rn <= (select cap from params)
  order by r.publisher_book_count desc, p.name nulls last, r.publisher_id, r.latest_added_at desc, r.series_id;
$$;

revoke execute on function public.get_recent_additions(integer, integer) from public, anon;
grant execute on function public.get_recent_additions(integer, integer) to authenticated;
