-- View-only links to a floor plan.
--
-- One row per live link, at most one per saved plan. A link shows the latest
-- saved version of its plan at /p/<id>: the plan itself isn't copied here.
--
-- A row existing IS the permission to look: "Stop sharing" deletes the row,
-- and deleting the plan or the account deletes it too. The page and its data
-- answer 404 from that moment.
--
-- Until this file has been run the app simply doesn't offer plan links.
--
-- Run in the Supabase SQL editor, after supabase-schema.sql (it needs
-- user_saved_layouts). Safe to re-run.

create table if not exists shared_plans (
    -- 12 random characters, minted by the server. Unguessable; this is what
    -- makes a link private until the owner hands it to someone.
    id          text primary key,
    user_id     uuid not null references auth.users(id) on delete cascade,
    layout_id   uuid not null unique references user_saved_layouts(id) on delete cascade,
    created_at  timestamptz not null default now(),
    view_count  integer not null default 0
);

create index if not exists shared_plans_user_idx
    on shared_plans(user_id, created_at desc);

alter table shared_plans enable row level security;

drop policy if exists "Service role can manage shared plans" on shared_plans;
create policy "Service role can manage shared plans" on shared_plans
    for all using (auth.role() = 'service_role');

-- Deliberately NO grant to anon/authenticated: links are read and written
-- only through the server, which checks ownership and leaves out what a
-- visitor shouldn't get (see lib/planShares.js).

-- Count a visit (atomic; called best-effort by the server).
create or replace function public.record_plan_view(p_id text)
returns void
language sql
security definer
set search_path = public
as $$
  update shared_plans set view_count = view_count + 1 where id = p_id;
$$;

revoke execute on function public.record_plan_view(text) from public, anon, authenticated;
grant  execute on function public.record_plan_view(text) to service_role;

-- Take a link down:
--   delete from shared_plans where id = '<id>';
