-- Generation jobs and push devices, for the native apps (lib/jobs.js,
-- lib/push.js). A job runs on the server and keeps its result, so a phone
-- that leaves the app doesn't lose the picture.
--
-- Until this file has been run, /api/jobs and /api/devices answer 503 and the
-- web app works as before: it uses neither.
--
-- Run in the Supabase SQL editor. Safe to re-run.

create table if not exists generation_jobs (
    id            uuid primary key,
    -- Deleting the account removes its jobs. Results live in the designs
    -- bucket under <user_id>/jobs/<id>.
    user_id       uuid not null references auth.users(id) on delete cascade,
    -- Made up by the app for each press of the button: the same key is the
    -- same job, so a request sent twice never makes or charges for two.
    client_key    text not null,
    kind          text not null,
    status        text not null default 'queued'
                  check (status in ('queued', 'running', 'succeeded', 'failed')),
    -- What to run: model, prompt, cost. No images.
    spec          jsonb not null,
    -- What was reserved, so a server that didn't start the job can refund it:
    -- 'subscription' | 'credits' | 'free' | 'none'
    slot_kind     text,
    slot_day      date,
    -- Replicate prediction id; null for OpenAI, which answers in one request.
    provider_id   text,
    result_path   text,
    error_code    text,
    error_detail  text,
    created_at    timestamptz not null default now(),
    heartbeat_at  timestamptz not null default now(),
    completed_at  timestamptz,
    unique (user_id, client_key)
);

create index if not exists generation_jobs_user_idx on generation_jobs(user_id, created_at desc);
create index if not exists generation_jobs_active_idx on generation_jobs(heartbeat_at) where status in ('queued', 'running');
create index if not exists generation_jobs_created_idx on generation_jobs(created_at);

create table if not exists push_devices (
    -- The APNs or FCM token. A phone passed on, or signed in to another
    -- account, moves with its token.
    token        text primary key,
    user_id      uuid not null references auth.users(id) on delete cascade,
    platform     text not null check (platform in ('ios', 'android')),
    -- iOS only: a development build's token works only with Apple's sandbox.
    sandbox      boolean not null default false,
    updated_at   timestamptz not null default now()
);

create index if not exists push_devices_user_idx on push_devices(user_id);

alter table generation_jobs enable row level security;
alter table push_devices enable row level security;

drop policy if exists "Service role can manage generation jobs" on generation_jobs;
create policy "Service role can manage generation jobs" on generation_jobs
    for all using (auth.role() = 'service_role');
drop policy if exists "Service role can manage push devices" on push_devices;
create policy "Service role can manage push devices" on push_devices
    for all using (auth.role() = 'service_role');

-- Deliberately NO grant to anon/authenticated: both are used only through the server.
