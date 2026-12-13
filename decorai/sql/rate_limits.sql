-- Rate limits every server shares.
--
-- The limiters on paid AI calls and on anything that sends email (generations,
-- the Claude checks, share links, reports, feedback, design saves) count here,
-- so a limit means the same with one server or ten and survives a deploy.
-- See createSharedRateStore in lib/rateLimit.js.
--
-- Until this file has been run, each server counts in its own memory, as
-- before. Once it has, servers switch to it within a minute, with no restart;
-- the log says "[rate-limit] Rate limits are counted in Supabase".
--
-- Run in the Supabase SQL editor. Safe to re-run.

-- Unlogged: counters only matter for minutes, so they skip the write-ahead
-- log (faster writes). A database crash empties the table, which only resets
-- the limits.
create unlogged table if not exists rate_limit_hits (
    -- An HMAC of "<limiter>:<ip or account>", made on the server: no IP
    -- addresses or account ids are stored.
    key             text    not null,
    window_start_ms bigint  not null,
    reset_ms        bigint  not null,
    hits            integer not null default 0,
    primary key (key, window_start_ms)
);

create index if not exists rate_limit_hits_reset_ms on rate_limit_hits (reset_ms);

alter table rate_limit_hits enable row level security;

drop policy if exists "Service role can manage rate limit hits" on rate_limit_hits;
create policy "Service role can manage rate limit hits" on rate_limit_hits
    for all using (auth.role() = 'service_role');

-- Deliberately NO grant to anon/authenticated: a client must never be able to
-- read or reset its own counter.

-- Count one hit on p_key in the current window and return the new count and
-- when the window ends: {"hits": 3, "reset_ms": 1796580600000}. Windows are
-- aligned to this database's clock, so every server agrees where one ends.
-- The upsert is atomic: two servers counting at once can't both miss a hit.
create or replace function public.hit_rate_limit(
  p_key       text,
  p_window_ms integer
) returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  v_now_ms   bigint := floor(extract(epoch from clock_timestamp()) * 1000);
  v_start_ms bigint;
  v_hits     integer;
begin
  if p_key is null or length(p_key) = 0 or length(p_key) > 128 then
    raise exception 'hit_rate_limit: bad key';
  end if;
  if p_window_ms is null or p_window_ms < 1000 or p_window_ms > 7 * 86400000 then
    raise exception 'hit_rate_limit: window must be 1 second to 7 days';
  end if;

  v_start_ms := v_now_ms - (v_now_ms % p_window_ms);

  insert into rate_limit_hits as r (key, window_start_ms, reset_ms, hits)
  values (p_key, v_start_ms, v_start_ms + p_window_ms, 1)
  on conflict (key, window_start_ms) do update
     set hits = r.hits + 1
  returning r.hits into v_hits;

  -- Housekeeping: about one call in 200 clears windows that have ended, so
  -- the table stays small without a scheduled job.
  if random() < 0.005 then
    delete from rate_limit_hits where reset_ms < v_now_ms - 60000;
  end if;

  return jsonb_build_object('hits', v_hits, 'reset_ms', v_start_ms + p_window_ms);
end;
$$;

revoke execute on function public.hit_rate_limit(text, integer) from public, anon, authenticated;
grant  execute on function public.hit_rate_limit(text, integer) to service_role;
