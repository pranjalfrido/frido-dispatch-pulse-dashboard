/**
 * Phase 3 — what goes into history after each data load. Pure (no I/O), shared by both data paths:
 * it works on the package units from lib/engine.ts (upload) or the same columns from BigQuery.
 *
 * Two tables (supabase/migrations/…_sla_history.sql):
 *  - sla_daily_snapshot: one row per CPT date × window × facility × channel group × channel × categories,
 *    for windows that have fully CLOSED (CPT before data_as_of). Plus a BACKLOG row set for the data's
 *    own date (backlog = earlier CPTs still not RTS, split by age). Latest capture per window wins.
 *  - sla_kpi_snapshot: the dashboard's KPI counts as of data_as_of, per facility × channel group × channel,
 *    for "vs yesterday same time".
 */
import { rowOf, slaState, toMin } from "./classify";
import { CPT_SLOTS, RTS_RANK } from "./config";
import { unitsForDate, type RawOrder } from "./engine";

export type HistWindow = "CPT15" | "CPT18" | "CPT22" | "BACKLOG";

export interface DailyRow {
  cpt_date: string; // YYYY-MM-DD
  cpt_window: HistWindow;
  facility_code: string;
  facility: string;
  location: string;
  channel_group: string;
  channel: string;
  category: string; // the package's categories, sorted, joined with ", " (each package counted once)
  total: number;
  met: number;
  late_rts: number;
  breached: number;
  unfulfillable: number;
  backlog_d1: number;
  backlog_d2: number;
  backlog_d3plus: number;
}

export interface KpiRow {
  facility_code: string;
  facility: string;
  location: string;
  channel_group: string;
  channel: string;
  today_total: number; // packages in the data date's CPT 15/18/22 rows
  today_met: number;
  today_late: number;
  today_breached: number;
  backlog_total: number;
  backlog_breached: number;
  backlog_late: number;
  backlog_unful: number;
  unfulfillable: number; // every row on the page (today, backlog, future TAT)
}

const slotOf = (cptAt: string) => CPT_SLOTS.find((s) => cptAt.endsWith(s.cptTime));
const addDays = (d: string, n: number) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
};
const dayDiff = (a: string, b: string) => (Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000;

const dims = (o: RawOrder) => ({
  facility_code: o.facility_code ?? "",
  facility: o.facility ?? "",
  location: o.location ?? "",
  channel_group: o.channel_group ?? "Unmapped",
  channel: o.channel ?? "",
});

/** When a CPT window starts taking orders: CPT 15:00 opens 19:00 the day before. */
export const windowStart = (cptDate: string, slot: (typeof CPT_SLOTS)[number]) => `${addDays(cptDate, slot.startDayOffset)} ${slot.start}`;

export function summarizeForHistory(units: RawOrder[], dataUpdatedAt: string): { daily: DailyRow[]; kpi: KpiRow[] } {
  const dataMin = toMin(dataUpdatedAt);
  const dataDate = dataUpdatedAt.slice(0, 10);
  // The export starts part-way into history: a window that opened before the earliest order in the
  // data is incomplete, so it isn't stored (it would show a falsely small, falsely good day).
  const firstRef = units.reduce<string | null>((m, o) => (m == null || o.created_at < m ? o.created_at : m), null);

  const daily = new Map<string, DailyRow>();
  const bump = (key: string, init: () => DailyRow, f: (r: DailyRow) => void) => {
    let r = daily.get(key);
    if (!r) daily.set(key, (r = init()));
    f(r);
  };

  for (const o of units) {
    const cptDate = o.cpt_at.slice(0, 10);
    const slot = slotOf(o.cpt_at);
    const closed = toMin(o.cpt_at) < dataMin;
    const d = dims(o);
    const category = [...(o.categories ?? [])].sort().join(", ");

    // closed CPT windows (any date in the data)
    if (slot && closed && firstRef && windowStart(cptDate, slot) >= firstRef.slice(0, 16)) {
      const { state } = slaState(o, dataMin, dataMin);
      const key = [cptDate, slot.key, d.facility_code, d.channel_group, d.channel, category].join("\u0000");
      bump(
        key,
        () => ({ cpt_date: cptDate, cpt_window: slot.key, ...d, category, total: 0, met: 0, late_rts: 0, breached: 0, unfulfillable: 0, backlog_d1: 0, backlog_d2: 0, backlog_d3plus: 0 }),
        (r) => {
          r.total++;
          if (state === "Met") r.met++;
          else if (state === "Late RTS") r.late_rts++;
          else if (state === "Breached") r.breached++;
          else if (state === "Unfulfillable") r.unfulfillable++;
        },
      );
    }

    // backlog as of the data's own date: earlier CPT, still not RTS
    if (cptDate < dataDate && Number(o.stage_rank) < RTS_RANK) {
      const age = dayDiff(cptDate, dataDate);
      const rank = Number(o.stage_rank);
      const key = [dataDate, "BACKLOG", d.facility_code, d.channel_group, d.channel, category].join("\u0000");
      bump(
        key,
        () => ({ cpt_date: dataDate, cpt_window: "BACKLOG", ...d, category, total: 0, met: 0, late_rts: 0, breached: 0, unfulfillable: 0, backlog_d1: 0, backlog_d2: 0, backlog_d3plus: 0 }),
        (r) => {
          r.total++;
          if (rank === 0) r.unfulfillable++;
          else r.breached++;
          if (age <= 1) r.backlog_d1++;
          else if (age === 2) r.backlog_d2++;
          else r.backlog_d3plus++;
        },
      );
    }
  }

  // KPI counts as the dashboard shows them for the data's date, evaluated at the data time
  const kpi = new Map<string, KpiRow>();
  for (const o of unitsForDate(units, dataDate)) {
    const row = rowOf(o, dataDate);
    if (row === "CLEARED") continue;
    const { state } = slaState(o, dataMin, dataMin);
    const d = dims(o);
    const key = [d.facility_code, d.channel_group, d.channel].join("\u0000");
    let k = kpi.get(key);
    if (!k)
      kpi.set(
        key,
        (k = { ...d, today_total: 0, today_met: 0, today_late: 0, today_breached: 0, backlog_total: 0, backlog_breached: 0, backlog_late: 0, backlog_unful: 0, unfulfillable: 0 }),
      );
    if (state === "Unfulfillable") k.unfulfillable++;
    if (row === "BACKLOG") {
      k.backlog_total++;
      if (state === "Breached") k.backlog_breached++;
      else if (state === "Late RTS") k.backlog_late++;
      else if (state === "Unfulfillable") k.backlog_unful++;
    } else if (row !== "FUTURE") {
      k.today_total++;
      if (state === "Met") k.today_met++;
      else if (state === "Late RTS") k.today_late++;
      else if (state === "Breached") k.today_breached++;
    }
  }

  return { daily: [...daily.values()], kpi: [...kpi.values()] };
}

/* ---------- reading history back (used by the API and the client) ---------- */

/** One aggregated row from sla_daily_series (per date × window × facility). */
export interface SeriesRow {
  cpt_date: string;
  cpt_window: HistWindow;
  facility: string;
  total: number;
  met: number;
  late_rts: number;
  breached: number;
  unfulfillable: number;
  backlog_d1: number;
  backlog_d2: number;
  backlog_d3plus: number;
}

/** Per-day totals for the KPI sparklines, same formulas as the tiles. */
export interface DayPoint {
  date: string;
  todayTotal: number; // packages in the day's (closed) CPT windows
  onTrackPct: number | null; // Met ÷ (Met + Late + Breached), windows only
  overallPct: number | null; // Met ÷ (resolved + backlog breached), when the day's backlog was captured
  breached: number; // windows' Breached + Late RTS (+ backlog breached when captured)
  backlog: number | null; // null when no backlog capture exists for that day
  unfulfillable: number;
  complete: boolean; // all three windows captured
}

export function dayPoints(rows: SeriesRow[]): DayPoint[] {
  const by = new Map<string, SeriesRow[]>();
  for (const r of rows) by.set(r.cpt_date, [...(by.get(r.cpt_date) ?? []), r]);
  return [...by.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([date, rs]) => {
      const win = rs.filter((r) => r.cpt_window !== "BACKLOG");
      const bl = rs.filter((r) => r.cpt_window === "BACKLOG");
      const s = (xs: SeriesRow[], f: (r: SeriesRow) => number) => xs.reduce((n, r) => n + f(r), 0);
      const met = s(win, (r) => r.met);
      const resolved = met + s(win, (r) => r.late_rts) + s(win, (r) => r.breached);
      const blBreached = s(bl, (r) => r.breached);
      return {
        date,
        todayTotal: s(win, (r) => r.total),
        onTrackPct: resolved ? (met / resolved) * 100 : null,
        overallPct: bl.length && resolved + blBreached ? (met / (resolved + blBreached)) * 100 : null,
        breached: s(win, (r) => r.breached + r.late_rts) + blBreached,
        backlog: bl.length ? s(bl, (r) => r.total) : null,
        unfulfillable: s(win, (r) => r.unfulfillable) + s(bl, (r) => r.unfulfillable),
        complete: new Set(win.map((r) => r.cpt_window)).size === 3,
      };
    });
}
