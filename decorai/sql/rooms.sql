-- Rooms: a photo of a room and every version made from it, kept on the
-- account so a redesign can be picked up again on any device
-- (.design/competitive/COMPETITIVE_PLAN.md, Phase 3 item 14, first slice).
--
-- A room holds no images of its own except the original photo. Its versions
-- point at the account's saved designs (user_generated_designs) by id, with
-- what each version needs to carry on (style, colors, shop pieces) in
-- `versions`. A design the library lets go of (lib/designRetention.js) simply
-- drops out of the room.
--
-- Until this file has been run the app works as before: versions are saved
-- to the library one by one and the session stays on the device.
--
-- Run in the Supabase SQL editor. Safe to re-run.

create table if not exists user_rooms (
    id             uuid primary key,
    -- Deleting the account removes its rooms. The original photo lives in
    -- the designs bucket under <user_id>/rooms/<id>/ and is removed by the
    -- app when a room is deleted.
    user_id        uuid not null references auth.users(id) on delete cascade,
    name           text not null,
    original_path  text not null,
    -- [{ "designId": uuid, "meta": { ... } }], oldest first. Written only by
    -- the server, which checks each design belongs to the account.
    versions       jsonb not null default '[]'::jsonb,
    created_at     timestamptz not null default now(),
    updated_at     timestamptz not null default now()
);

-- The library lists rooms by owner, most recently worked on first.
create index if not exists user_rooms_user_idx
    on user_rooms(user_id, updated_at desc);

alter table user_rooms enable row level security;

drop policy if exists "Service role can manage rooms" on user_rooms;
create policy "Service role can manage rooms" on user_rooms
    for all using (auth.role() = 'service_role');

-- Deliberately NO grant to anon/authenticated: rooms are read and written
-- only through the server, which checks ownership.
