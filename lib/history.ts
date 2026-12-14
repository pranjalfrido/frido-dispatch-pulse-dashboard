import "server-only";
import type { RawOrder } from "./engine";
import { summarizeForHistory, type SeriesRow } from "./historyCalc";
import { storeKind, supabase } from "./store";

/**
 * SLA history in Supabase Postgres (tables from supabase/migrations/..._sla_history.sql).
 * Capture runs in the background (Next `after()`), never on the request path, so uploads and the
 * dashboard stay as fast as before. If the migration hasn't been run yet, history is simply off.
 */

export type HistoryStatus = "ok" | "not-configured" | "not-set-up" | "error";

let status: { s: HistoryStatus; at: number; msg?: string } | null = null;
const captured = new Set<string>(); // source keys this instance already captured (or saw captured)

/** True when a Supabase error means "table / function not created yet" (migration not run). */
export const missing = (e: { code?: string; message?: string } | null) =>
  !!e &&
  (["PGRST202", "PGRST205", "42P01", "42883"].includes(e.code ?? "") || /does not exist|could not find the (function|table)/i.test(e.message ?? ""));

function note(e: { code?: string; message?: string } | null): HistoryStatus {
  const s: HistoryStatus = e ? (missing(e) ? "not-set-up" : "error") : "ok";
  if (s !== status?.s) console[s === "ok" ? "log" : "warn"](`SLA history: ${s}${e ? ` (${e.message})` : ""}`);
  status = { s, at: Date.now(), msg: e?.message };
  return s;
}

export function historyStatus(): { status: HistoryStatus; message?: string } {
  if (storeKind() !== "supabase") return { status: "not-configured" };
  return { status: status?.s ?? "ok", message: status?.msg };
}

/** Skip work while history is known to be unavailable (re-checked every minute, e.g. once the migration has been run). */
const unavailable = () => storeKind() !== "supabase" || (!!status && status.s !== "ok" && Date.now() - status.at < 60000);

/**
 * Write one data load to history. Idempotent: keyed by `sourceKey` ("upload:<stamp>" / "bq:<time>"),
 * checked in memory and in the database, so each load is written once across all server instances.
 */
export async function captureHistory(
  sourceKey: string,
  loadUnits: () => Promise<RawOrder[]>, // only called when this load hasn't been captured yet
  dataUpdatedAt: string | null,
): Promise<void> {
  if (!dataUpdatedAt || captured.has(sourceKey) || unavailable()) return;
  captured.add(sourceKey);
  try {
    const db = await supabase();
    const seen = await db.from("sla_capture_log").select("source_key").eq("source_key", sourceKey).maybeSingle();
    if (seen.error) {
      note(seen.error);
      if (missing(seen.error)) captured.delete(sourceKey);
      return;
    }
    if (seen.data) return;
    const t = Date.now();
    const { daily, kpi } = summarizeForHistory(await loadUnits(), dataUpdatedAt);
    const { data, error } = await db.rpc("sla_capture", {
      p_source_key: sourceKey,
      p_data_as_of: `${dataUpdatedAt}:00`,
      p_daily: daily,
      p_kpi: kpi,
    });
    if (note(error) !== "ok") {
      captured.delete(sourceKey);
      return;
    }
    console.log(`SLA history: ${sourceKey} -> ${data} (${daily.length} daily + ${kpi.length} KPI rows, ${Date.now() - t} ms)`);
  } catch (e) {
    captured.delete(sourceKey);
    console.error("SLA history capture failed", e);
  }
}

export interface HistFilters {
  facilities?: string[];
  groups?: string[];
  channels?: string[];
  locations?: string[];
  categories?: string[];
}
const arr = (x?: string[]) => (x && x.length ? x : null);

/** Dashboard filters from a query string (?facility=...&group=...&channel=...&location=...&category=...). */
export const filtersFrom = (q: URLSearchParams): HistFilters => ({
  facilities: q.getAll("facility"),
  groups: q.getAll("group"),
  channels: q.getAll("channel"),
  locations: q.getAll("location"),
  categories: q.getAll("category"),
});

/** Daily series per date x window x facility, paged past the API's 1,000-row limit. */
export async function dailySeries(from: string, to: string, f: HistFilters = {}): Promise<SeriesRow[] | null> {
  if (unavailable()) return null;
  const db = await supabase();
  const out: SeriesRow[] = [];
  const PAGE = 1000;
  for (let off = 0; off < 50 * PAGE; off += PAGE) {
    const { data, error } = await db
      .rpc("sla_daily_series", {
        p_from: from,
        p_to: to,
        p_facilities: arr(f.facilities),
        p_groups: arr(f.groups),
        p_channels: arr(f.channels),
        p_locations: arr(f.locations),
        p_categories: arr(f.categories),
      })
      .range(off, off + PAGE - 1);
    if (note(error) !== "ok") return null;
    const rows = (data ?? []) as Record<string, unknown>[];
    for (const r of rows)
      out.push({
        cpt_date: String(r.cpt_date),
        cpt_window: r.cpt_window as SeriesRow["cpt_window"],
        facility: String(r.facility ?? ""),
        total: Number(r.total),
        met: Number(r.met),
        late_rts: Number(r.late_rts),
        breached: Number(r.breached),
        unfulfillable: Number(r.unfulfillable),
        backlog_d1: Number(r.backlog_d1),
        backlog_d2: Number(r.backlog_d2),
        backlog_d3plus: Number(r.backlog_d3plus),
      });
    if (rows.length < PAGE) break;
  }
  return out;
}

export interface KpiAt {
  dataAsOf: string;
  todayTotal: number;
  todayMet: number;
  todayLate: number;
  todayBreached: number;
  backlogTotal: number;
  backlogBreached: number;
  backlogLate: number;
  backlogUnful: number;
  unfulfillable: number;
}

/** KPI counts from the latest capture at or before `at` ("YYYY-MM-DD HH:MM") on that same day. */
export async function kpiAt(at: string, f: HistFilters = {}): Promise<KpiAt | null> {
  if (unavailable()) return null;
  const db = await supabase();
  const { data, error } = await db.rpc("sla_kpi_at", {
    p_at: `${at}:00`,
    p_facilities: arr(f.facilities),
    p_groups: arr(f.groups),
    p_channels: arr(f.channels),
    p_locations: arr(f.locations),
  });
  if (note(error) !== "ok") return null;
  const r = ((data ?? []) as Record<string, unknown>[])[0];
  if (!r) return null;
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    dataAsOf: String(r.data_as_of).replace("T", " ").slice(0, 16),
    todayTotal: n("today_total"),
    todayMet: n("today_met"),
    todayLate: n("today_late"),
    todayBreached: n("today_breached"),
    backlogTotal: n("backlog_total"),
    backlogBreached: n("backlog_breached"),
    backlogLate: n("backlog_late"),
    backlogUnful: n("backlog_unful"),
    unfulfillable: n("unfulfillable"),
  };
}
