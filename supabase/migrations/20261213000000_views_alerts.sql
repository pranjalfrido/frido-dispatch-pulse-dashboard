-- Phase 4: saved views and the alert log.
-- Run once: Supabase dashboard → SQL Editor → paste this file → Run. Safe to run again.
-- Creates two NEW tables only; nothing existing is changed. Only the server (secret key) can use them.

-- Named filter presets ("GGN D2C", …). owner = a random id kept in each browser (no logins).
create table if not exists public.saved_views (
  id          uuid primary key default gen_random_uuid(),
  owner       text not null check (char_length(owner) between 8 and 64),
  name        text not null check (char_length(name) between 1 and 60),
  query       text not null check (char_length(query) <= 4000),  -- the dashboard URL query, without the date
  created_at  timestamptz not null default now(),
  unique (owner, name)
);
create index if not exists saved_views_owner on public.saved_views (owner);

-- Alerts already sent, so the same alert (same CPT window / same stale data time) is posted once.
create table if not exists public.alert_log (
  key      text primary key,   -- e.g. "miss:2026-12-12:CPT18", "breach:2026-12-12:CPT15", "stale:2026-12-12 11:10"
  message  text not null default '',
  sent_at  timestamptz not null default now()
);

alter table public.saved_views enable row level security;
alter table public.alert_log   enable row level security;

revoke all on public.saved_views, public.alert_log from anon, authenticated;
grant select, insert, update, delete on public.saved_views, public.alert_log to service_role;
