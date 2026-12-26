-- One row per paid subscription, from whichever store sold it.
--
-- user_subscriptions has one row per account, written by Stripe's webhook. An
-- account that also subscribes in the iPhone or Android app would have its
-- row overwritten by whichever wrote last: cancelling on the web would switch
-- off a plan still being paid for through Apple. Here every subscription
-- keeps its own row, and user_subscriptions holds the best of them: that
-- stays the only thing the server reads to decide who is a subscriber, and
-- the monthly count stays on it.
--
-- Until this file has been run the Stripe webhook writes user_subscriptions
-- directly, as before.
--
-- Run in the Supabase SQL editor. Safe to re-run.

create table if not exists subscription_entitlements (
    provider            text not null check (provider in ('stripe', 'apple', 'google')),
    -- Stripe subscription id, Apple original transaction id, Google purchase token
    external_id         text not null,
    user_id             uuid not null references auth.users(id) on delete cascade,
    -- Stripe customer id; null for the stores
    customer_id         text,
    status              text not null,
    is_active           boolean not null,
    current_period_end  timestamptz,
    updated_at          timestamptz not null default now(),
    primary key (provider, external_id)
);

create index if not exists subscription_entitlements_user_idx on subscription_entitlements(user_id);

alter table subscription_entitlements enable row level security;
drop policy if exists "Service role can manage subscription entitlements" on subscription_entitlements;
create policy "Service role can manage subscription entitlements" on subscription_entitlements
    for all using (auth.role() = 'service_role');

-- Everyone subscribed today, so the first cancellation is judged against
-- what they really have. Rows already copied are left alone.
insert into subscription_entitlements (provider, external_id, user_id, customer_id, status, is_active, current_period_end)
select 'stripe', stripe_subscription_id, user_id, stripe_customer_id, coalesce(status, 'none'), coalesce(is_active, false), current_period_end
  from user_subscriptions
 where stripe_subscription_id is not null
on conflict (provider, external_id) do nothing;

-- Record one subscription's state and set the account's row from the best it
-- has: a live one before an ended one, then the one that lasts longest.
-- Returns whether the account is a subscriber now.
create or replace function public.apply_subscription_entitlement(
  p_user_id      uuid,
  p_provider     text,
  p_external_id  text,
  p_customer_id  text,
  p_status       text,
  p_is_active    boolean,
  p_period_end   timestamptz
) returns boolean
language plpgsql
security definer
set search_path = public
as $$
declare
  v_best subscription_entitlements%rowtype;
begin
  -- One at a time per account, so two webhooks can't each miss the other's row.
  perform pg_advisory_xact_lock(hashtextextended('entitlement:' || p_user_id::text, 0));

  insert into subscription_entitlements
         (provider, external_id, user_id, customer_id, status, is_active, current_period_end, updated_at)
  values (p_provider, p_external_id, p_user_id, p_customer_id, p_status, p_is_active, p_period_end, now())
  on conflict (provider, external_id) do update
     set user_id = excluded.user_id,
         customer_id = coalesce(excluded.customer_id, subscription_entitlements.customer_id),
         status = excluded.status,
         is_active = excluded.is_active,
         current_period_end = excluded.current_period_end,
         updated_at = now();

  select * into v_best
    from subscription_entitlements
   where user_id = p_user_id
   order by (is_active and current_period_end > now()) desc nulls last,
            current_period_end desc nulls last,
            updated_at desc
   limit 1;

  -- The Stripe columns only ever hold Stripe's ids.
  insert into user_subscriptions (user_id, status, is_active, current_period_end, stripe_subscription_id, stripe_customer_id)
  values (
    p_user_id, v_best.status, v_best.is_active, v_best.current_period_end,
    case when v_best.provider = 'stripe' then v_best.external_id end,
    case when v_best.provider = 'stripe' then v_best.customer_id end
  )
  on conflict (user_id) do update
     set status = excluded.status,
         is_active = excluded.is_active,
         current_period_end = excluded.current_period_end,
         stripe_subscription_id = coalesce(excluded.stripe_subscription_id, user_subscriptions.stripe_subscription_id),
         stripe_customer_id = coalesce(excluded.stripe_customer_id, user_subscriptions.stripe_customer_id);

  return coalesce(v_best.is_active and v_best.current_period_end > now(), false);
end;
$$;

revoke execute on function public.apply_subscription_entitlement(uuid, text, text, text, text, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.apply_subscription_entitlement(uuid, text, text, text, text, boolean, timestamptz) to service_role;
