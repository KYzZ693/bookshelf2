-- =============================================================================
-- Book Shelf :: 20261222 0100 :: Librarian chat rate limit (chat_usage, chat_take)
--
-- NOT APPLIED. APPLYING IT TO PRODUCTION REQUIRES THE OWNER'S EXPLICIT APPROVAL.
-- The `chat` Edge Function (supabase/functions/chat) needs it: without chat_take the function
-- answers every message with "unavailable" (it fails closed, so nothing is spent on the model).
--
-- chat_usage counts chat messages per subject per clock hour. The subject is "user:<uid>" for a
-- signed-in visitor and "ip:<sha256 of address + secret salt>" for a signed-out one: no address
-- and no message text is stored. Only the Edge Function's service-role client may call chat_take;
-- anon and authenticated can neither read the table nor run the function.
--
-- Rollback:
--   drop function if exists public.chat_take(text, integer);
--   drop table if exists public.chat_usage;
-- =============================================================================

create table if not exists public.chat_usage (
  subject      text        not null,
  window_start timestamptz not null,
  count        integer     not null default 0,
  primary key (subject, window_start)
);

-- No policies: with row level security on, only roles that bypass it (service_role) and the
-- security definer function below can touch the rows.
alter table public.chat_usage enable row level security;
revoke all on table public.chat_usage from public, anon, authenticated;

-- Takes one message from the subject's allowance for the current hour.
-- true  = counted, the message may run.
-- false = the subject already used p_limit messages in this hour (nothing is counted).
-- Atomic: one INSERT ... ON CONFLICT DO UPDATE, so two simultaneous messages cannot both take the last slot.
create or replace function public.chat_take(p_subject text, p_limit integer)
returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_window timestamptz := date_trunc('hour', now());
  v_count  integer;
begin
  if p_subject is null or btrim(p_subject) = '' or p_limit is null or p_limit < 1 then
    return false;
  end if;

  insert into public.chat_usage as u (subject, window_start, count)
  values (p_subject, v_window, 1)
  on conflict (subject, window_start)
    do update set count = u.count + 1
    where u.count < p_limit
  returning u.count into v_count;

  -- Housekeeping, about once in fifty calls: windows older than two days are of no use.
  if random() < 0.02 then
    delete from public.chat_usage where window_start < now() - interval '2 days';
  end if;

  return v_count is not null;
end;
$$;

revoke all on function public.chat_take(text, integer) from public, anon, authenticated;
grant execute on function public.chat_take(text, integer) to service_role;
