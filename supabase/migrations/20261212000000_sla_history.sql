-- Phase 3: SLA history for the Trends page and the KPI sparklines.
-- Run once: Supabase dashboard → SQL Editor → paste this file → Run. Safe to run again.
-- Only the server (secret / service_role key) reads and writes these; RLS is on with no policies,
-- so the public anon key can't see them.

-- 1. Closed CPT windows (and the day's backlog), latest capture per window wins ----------------------
create table if not exists public.sla_daily_snapshot (
  cpt_date        date      not null,
  cpt_window      text      not null check (cpt_window in ('CPT15', 'CPT18', 'CPT22', 'BACKLOG')),
  facility_code   text      not null default '',
  facility        text      not null default '',
  location        text      not null default '',
  channel_group   text      not null default '',
  channel         text      not null default '',
  category        text      not null default '',  -- package's categories, sorted, joined with ', '
  total           integer   not null default 0,
  met             integer   not null default 0,
  late_rts        integer   not null default 0,
  breached        integer   not null default 0,
  unfulfillable   integer   not null default 0,
  backlog_d1      integer   not null default 0,
  backlog_d2      integer   not null default 0,
  backlog_d3plus  integer   not null default 0,
  captured_at     timestamptz not null default now(),
  data_as_of      timestamp not null,               -- IST wall clock of the data ("data last updated")
  primary key (cpt_date, cpt_window, facility_code, channel_group, channel, category)
);
create index if not exists sla_daily_snapshot_date on public.sla_daily_snapshot (cpt_date);

-- 2. KPI counts per load, for "vs yesterday same time" -----------------------------------------------
create table if not exists public.sla_kpi_snapshot (
  data_as_of        timestamp not null,
  facility_code     text not null default '',
  facility          text not null default '',
  location          text not null default '',
  channel_group     text not null default '',
  channel           text not null default '',
  today_total       integer not null default 0,
  today_met         integer not null default 0,
  today_late        integer not null default 0,
  today_breached    integer not null default 0,
  backlog_total     integer not null default 0,
  backlog_breached  integer not null default 0,
  backlog_late      integer not null default 0,
  backlog_unful     integer not null default 0,
  unfulfillable     integer not null default 0,
  captured_at       timestamptz not null default now(),
  primary key (data_as_of, facility_code, channel_group, channel)
);

-- 3. Which data loads were already captured (so each upload is written once, whatever instance sees it)
create table if not exists public.sla_capture_log (
  source_key   text primary key,      -- "upload:<stamp>" or "bq:<data_as_of>"
  data_as_of   timestamp not null,
  daily_rows   integer not null default 0,
  kpi_rows     integer not null default 0,
  captured_at  timestamptz not null default now()
);

alter table public.sla_daily_snapshot enable row level security;
alter table public.sla_kpi_snapshot   enable row level security;
alter table public.sla_capture_log    enable row level security;

-- Table access for the server key only (newer Supabase projects don't grant this automatically).
revoke all on public.sla_daily_snapshot, public.sla_kpi_snapshot, public.sla_capture_log from anon, authenticated;
grant select, insert, update, delete on public.sla_daily_snapshot, public.sla_kpi_snapshot, public.sla_capture_log to service_role;

-- Write one data load. For each (date, window) in p_daily: replace its rows, unless history already
-- holds a NEWER capture of it (an older export uploaded later must not overwrite newer history).
create or replace function public.sla_capture(p_source_key text, p_data_as_of timestamp, p_daily jsonb, p_kpi jsonb)
returns text
language plpgsql
set search_path = public
as $$
declare
  w record;
  n_daily integer := 0;
  n integer;
  n_kpi integer := 0;
begin
  if exists (select 1 from sla_capture_log where source_key = p_source_key) then
    return 'skipped';
  end if;

  for w in
    select distinct (e->>'cpt_date')::date as d, e->>'cpt_window' as k from jsonb_array_elements(p_daily) e
  loop
    if not exists (
      select 1 from sla_daily_snapshot s where s.cpt_date = w.d and s.cpt_window = w.k and s.data_as_of > p_data_as_of
    ) then
      delete from sla_daily_snapshot s where s.cpt_date = w.d and s.cpt_window = w.k;
      insert into sla_daily_snapshot (
        cpt_date, cpt_window, facility_code, facility, location, channel_group, channel, category,
        total, met, late_rts, breached, unfulfillable, backlog_d1, backlog_d2, backlog_d3plus, data_as_of)
      select r.cpt_date, r.cpt_window, r.facility_code, r.facility, r.location, r.channel_group, r.channel, r.category,
        r.total, r.met, r.late_rts, r.breached, r.unfulfillable, r.backlog_d1, r.backlog_d2, r.backlog_d3plus, p_data_as_of
      from jsonb_to_recordset(p_daily) as r(
        cpt_date date, cpt_window text, facility_code text, facility text, location text, channel_group text,
        channel text, category text, total int, met int, late_rts int, breached int, unfulfillable int,
        backlog_d1 int, backlog_d2 int, backlog_d3plus int)
      where r.cpt_date = w.d and r.cpt_window = w.k;
      get diagnostics n = row_count;
      n_daily := n_daily + n;
    end if;
  end loop;

  insert into sla_kpi_snapshot (
    data_as_of, facility_code, facility, location, channel_group, channel, today_total, today_met, today_late,
    today_breached, backlog_total, backlog_breached, backlog_late, backlog_unful, unfulfillable)
  select p_data_as_of, r.facility_code, r.facility, r.location, r.channel_group, r.channel, r.today_total, r.today_met,
    r.today_late, r.today_breached, r.backlog_total, r.backlog_breached, r.backlog_late, r.backlog_unful, r.unfulfillable
  from jsonb_to_recordset(p_kpi) as r(
    facility_code text, facility text, location text, channel_group text, channel text, today_total int, today_met int,
    today_late int, today_breached int, backlog_total int, backlog_breached int, backlog_late int, backlog_unful int,
    unfulfillable int)
  on conflict do nothing;
  get diagnostics n_kpi = row_count;

  insert into sla_capture_log (source_key, data_as_of, daily_rows, kpi_rows) values (p_source_key, p_data_as_of, n_daily, n_kpi);

  -- housekeeping
  delete from sla_kpi_snapshot where data_as_of < p_data_as_of - interval '60 days';
  delete from sla_capture_log where captured_at < now() - interval '60 days';
  delete from sla_daily_snapshot where cpt_date < (p_data_as_of - interval '400 days')::date;
  return 'ok';
end;
$$;

-- Daily series for charts: per date × window × facility, with the dashboard's filters (null = all).
create or replace function public.sla_daily_series(
  p_from date, p_to date,
  p_facilities text[] default null, p_groups text[] default null, p_channels text[] default null,
  p_locations text[] default null, p_categories text[] default null)
returns table (
  cpt_date date, cpt_window text, facility text, total bigint, met bigint, late_rts bigint, breached bigint,
  unfulfillable bigint, backlog_d1 bigint, backlog_d2 bigint, backlog_d3plus bigint, data_as_of timestamp)
language sql stable
set search_path = public
as $$
  select s.cpt_date, s.cpt_window, s.facility,
    sum(s.total), sum(s.met), sum(s.late_rts), sum(s.breached), sum(s.unfulfillable),
    sum(s.backlog_d1), sum(s.backlog_d2), sum(s.backlog_d3plus), max(s.data_as_of)
  from sla_daily_snapshot s
  where s.cpt_date between p_from and p_to
    and (p_facilities is null or s.facility = any (p_facilities))
    and (p_groups is null or s.channel_group = any (p_groups))
    and (p_channels is null or s.channel = any (p_channels))
    and (p_locations is null or s.location = any (p_locations))
    and (p_categories is null or string_to_array(s.category, ', ') && p_categories)
  group by 1, 2, 3
  order by 1, 2, 3  -- stable order so the API can page through more than 1,000 rows
$$;

-- KPI counts from the latest capture at or before p_at on the same day (for "vs yesterday same time").
create or replace function public.sla_kpi_at(
  p_at timestamp,
  p_facilities text[] default null, p_groups text[] default null, p_channels text[] default null,
  p_locations text[] default null)
returns table (
  data_as_of timestamp, today_total bigint, today_met bigint, today_late bigint, today_breached bigint,
  backlog_total bigint, backlog_breached bigint, backlog_late bigint, backlog_unful bigint, unfulfillable bigint)
language sql stable
set search_path = public
as $$
  with pick as (
    select max(k.data_as_of) as t from sla_kpi_snapshot k
    where k.data_as_of <= p_at and k.data_as_of::date = p_at::date
  )
  select k.data_as_of, sum(k.today_total), sum(k.today_met), sum(k.today_late), sum(k.today_breached),
    sum(k.backlog_total), sum(k.backlog_breached), sum(k.backlog_late), sum(k.backlog_unful), sum(k.unfulfillable)
  from sla_kpi_snapshot k, pick
  where k.data_as_of = pick.t
    and (p_facilities is null or k.facility = any (p_facilities))
    and (p_groups is null or k.channel_group = any (p_groups))
    and (p_channels is null or k.channel = any (p_channels))
    and (p_locations is null or k.location = any (p_locations))
  group by k.data_as_of
$$;

-- Only the server's secret key may call these.
revoke all on function public.sla_capture(text, timestamp, jsonb, jsonb) from public, anon, authenticated;
revoke all on function public.sla_daily_series(date, date, text[], text[], text[], text[], text[]) from public, anon, authenticated;
revoke all on function public.sla_kpi_at(timestamp, text[], text[], text[], text[]) from public, anon, authenticated;
grant execute on function public.sla_capture(text, timestamp, jsonb, jsonb) to service_role;
grant execute on function public.sla_daily_series(date, date, text[], text[], text[], text[], text[]) to service_role;
grant execute on function public.sla_kpi_at(timestamp, text[], text[], text[], text[]) to service_role;
