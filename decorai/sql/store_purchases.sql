-- What was bought in the iPhone and Android apps, one row per purchase.
--
-- The apps and the stores both tell the server about a purchase, in any order
-- and more than once. The row makes each one count once, remembers whose it
-- is, and remembers a refund so that an old receipt can't undo it.
--
-- Until this file has been run the apps have nothing for sale.
--
-- Run in the Supabase SQL editor, after sql/subscription_entitlements.sql.
-- Safe to re-run.

do $$ begin
  if to_regclass('public.subscription_entitlements') is null then
    raise exception 'Run sql/subscription_entitlements.sql first';
  end if;
end $$;

create table if not exists store_purchases (
    provider     text not null check (provider in ('apple', 'google')),
    -- Apple: transaction id (tokens), original transaction id (plan). Google: purchase token
    external_id  text not null,
    -- Kept without the person when an account is deleted, so its receipts can't be used again
    user_id      uuid references auth.users(id) on delete set null,
    product      text not null,
    -- Tokens bought, how many of them were refunded, and how many of those were still there to take back
    tokens       integer not null default 0,
    refunded     integer not null default 0,
    taken_back   integer not null default 0,
    -- Plans: the end of the latest period seen
    covers       timestamptz,
    is_test      boolean not null default false,
    -- When the store said the latest refund or plan change; older news is ignored
    state_at     timestamptz not null default '-infinity',
    created_at   timestamptz not null default now(),
    primary key (provider, external_id)
);

create index if not exists store_purchases_user_idx on store_purchases(user_id);

alter table store_purchases enable row level security;
drop policy if exists "Service role can manage store purchases" on store_purchases;
create policy "Service role can manage store purchases" on store_purchases
    for all using (auth.role() = 'service_role');

-- Add bought tokens, once. Returns 'added', 'already', 'refunded' or 'other'
-- (someone else's, or a deleted account's).
create or replace function public.credit_store_tokens(
  p_user_id      uuid,
  p_provider     text,
  p_external_id  text,
  p_product      text,
  p_tokens       integer,
  p_is_test      boolean
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row store_purchases%rowtype;
begin
  insert into store_purchases (provider, external_id, user_id, product, tokens, is_test)
  values (p_provider, p_external_id, p_user_id, p_product, p_tokens, p_is_test)
  on conflict (provider, external_id) do nothing;

  if not found then
    select * into v_row from store_purchases where provider = p_provider and external_id = p_external_id;
    if v_row.user_id is distinct from p_user_id then return 'other'; end if;
    if v_row.refunded >= v_row.tokens then return 'refunded'; end if;
    return 'already';
  end if;

  insert into user_credits (user_id, credits) values (p_user_id, p_tokens)
  on conflict (user_id) do update set credits = user_credits.credits + excluded.credits;
  return 'added';
end;
$$;

-- p_refunded of a purchase's tokens are refunded, in all. Takes back what
-- hasn't been spent; a balance never goes below zero. Fewer than before means
-- a refund was reversed, and gives back what was taken.
create or replace function public.refund_store_tokens(
  p_provider     text,
  p_external_id  text,
  p_refunded     integer,
  p_at           timestamptz
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row     store_purchases%rowtype;
  v_wanted  integer;
  v_balance integer;
  v_change  integer;
begin
  select * into v_row from store_purchases
   where provider = p_provider and external_id = p_external_id for update;
  if not found then return 'unknown'; end if;
  if p_at < v_row.state_at then return 'stale'; end if;

  v_wanted := least(greatest(p_refunded, 0), v_row.tokens);
  select credits into v_balance from user_credits where user_id = v_row.user_id for update;
  if v_wanted >= v_row.refunded then
    v_change := -least(v_wanted - v_row.refunded, greatest(coalesce(v_balance, 0), 0));
  else
    v_change := least(v_row.refunded - v_wanted, v_row.taken_back);
  end if;

  update user_credits set credits = credits + v_change where user_id = v_row.user_id;
  update store_purchases
     set refunded = v_wanted, taken_back = taken_back - v_change, state_at = p_at
   where provider = p_provider and external_id = p_external_id;
  return 'ok';
end;
$$;

-- Record how a plan stands. p_covers is the end of the period this news is
-- about, so that a refund of an earlier month leaves this month alone; null
-- when the news is always about the whole plan. p_user_id may be null when
-- the store didn't say: then it's whoever the plan was recorded for.
-- Returns 'ok', 'stale', 'other' or 'unknown'.
create or replace function public.record_store_plan(
  p_user_id      uuid,
  p_provider     text,
  p_external_id  text,
  p_product      text,
  p_status       text,
  p_is_active    boolean,
  p_period_end   timestamptz,
  p_covers       timestamptz,
  p_at           timestamptz,
  p_is_test      boolean
) returns text
language plpgsql
security definer
set search_path = public
as $$
declare
  v_row store_purchases%rowtype;
begin
  if p_user_id is not null then
    insert into store_purchases (provider, external_id, user_id, product, is_test)
    values (p_provider, p_external_id, p_user_id, p_product, p_is_test)
    on conflict (provider, external_id) do nothing;
  end if;

  select * into v_row from store_purchases
   where provider = p_provider and external_id = p_external_id for update;
  if not found then return 'unknown'; end if;
  if v_row.user_id is null or v_row.user_id <> coalesce(p_user_id, v_row.user_id) then return 'other'; end if;
  if p_at < v_row.state_at or p_covers < v_row.covers then return 'stale'; end if;

  update store_purchases set covers = coalesce(p_covers, covers), state_at = p_at
   where provider = p_provider and external_id = p_external_id;
  perform apply_subscription_entitlement(v_row.user_id, p_provider, p_external_id, null, p_status, p_is_active, p_period_end);
  return 'ok';
end;
$$;

revoke execute on function public.credit_store_tokens(uuid, text, text, text, integer, boolean) from public, anon, authenticated;
revoke execute on function public.refund_store_tokens(text, text, integer, timestamptz) from public, anon, authenticated;
revoke execute on function public.record_store_plan(uuid, text, text, text, text, boolean, timestamptz, timestamptz, timestamptz, boolean) from public, anon, authenticated;
grant execute on function public.credit_store_tokens(uuid, text, text, text, integer, boolean) to service_role;
grant execute on function public.refund_store_tokens(text, text, integer, timestamptz) to service_role;
grant execute on function public.record_store_plan(uuid, text, text, text, text, boolean, timestamptz, timestamptz, timestamptz, boolean) to service_role;
