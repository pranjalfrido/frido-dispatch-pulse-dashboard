/**
 * Phase 2 views — pure calculations over the classified packages, run in the browser.
 * Everything here works on the rows already on the page (date + filters applied by the caller).
 */
import { toMin } from "./classify";
import { BACKLOG_AGE_BUCKETS, RTS_RANK, STUCK_HOURS } from "./config";
import { projectNextCpt, type Projection } from "./projection";
import type { OrderRow, RowKey } from "./types";

/* ---------- time in stage / stuck (README §3.3, §3.5) ---------- */

/**
 * Minutes the package has been at its current stage, measured up to "data last updated":
 * the data can't tell whether it moved after that, so counting to "now" would overstate it.
 */
export const inStageMins = (o: Pick<OrderRow, "stageUpdatedAt">, dataMin: number): number | null =>
  o.stageUpdatedAt ? Math.max(0, dataMin - toMin(o.stageUpdatedAt)) : null;

/** Not RTS, at Created / Picking / Picked / Packed, and in that stage ≥ STUCK_HOURS[stage]. */
export function isStuck(o: Pick<OrderRow, "stageRank" | "stageUpdatedAt">, dataMin: number): boolean {
  const h = STUCK_HOURS[o.stageRank];
  if (h == null || o.stageRank >= RTS_RANK) return false;
  const m = inStageMins(o, dataMin);
  return m != null && m >= h * 60;
}

/* ---------- backlog ageing ---------- */

const dayNum = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;

/** 1 … BACKLOG_AGE_BUCKETS: days between the package's CPT date and the selected date (last bucket = that many or more). */
export const backlogAge = (o: Pick<OrderRow, "cptAt">, date: string) =>
  Math.min(BACKLOG_AGE_BUCKETS, Math.max(1, dayNum(date) - dayNum(o.cptAt.slice(0, 10))));

export const ageLabel = (age: number) => (age >= BACKLOG_AGE_BUCKETS ? `D-${BACKLOG_AGE_BUCKETS}+` : `D-${age}`);

/** Backlog package counts by age bucket, index 0 = D-1. */
export function backlogAgeing(rows: Pick<OrderRow, "row" | "cptAt">[], date: string): number[] {
  const out = Array.from({ length: BACKLOG_AGE_BUCKETS }, () => 0);
  for (const o of rows) if (o.row === "BACKLOG") out[backlogAge(o, date) - 1]++;
  return out;
}

/* ---------- next CPT, per facility ---------- */

export interface FacilityProjection extends Projection {
  facility: string;
}

/**
 * projectNextCpt per facility. `rows` should include CLEARED rows (backlog packages that reached
 * RTS today) so the rate counts all RTS work done in the window. Only facilities with something
 * pending for that CPT; sorted by projected miss, then pending.
 */
export function projectByFacility(
  rows: Pick<OrderRow, "row" | "stageRank" | "rtsAt" | "facility">[],
  date: string,
  nowMin: number,
  dataMin: number,
): FacilityProjection[] {
  const by = new Map<string, typeof rows>();
  for (const o of rows) {
    const list = by.get(o.facility) ?? [];
    list.push(o);
    by.set(o.facility, list);
  }
  const out: FacilityProjection[] = [];
  for (const [facility, list] of by) {
    const p = projectNextCpt(list, date, nowMin, dataMin);
    if (p && p.pending > 0) out.push({ ...p, facility });
  }
  return out.sort((a, b) => b.projectedMiss - a.projectedMiss || b.pending - a.pending || a.facility.localeCompare(b.facility));
}

/**
 * Roll per-facility projections up. Capacity doesn't move between warehouses, so the total miss
 * is the SUM of each facility's miss (pooling all rates would let one site's spare speed hide
 * another's shortfall). Status = the worst facility's.
 */
export function rollUp(fs: FacilityProjection[]) {
  const miss = fs.reduce((n, f) => n + f.projectedMiss, 0);
  const willMiss = fs.filter((f) => f.status === "Will miss").length;
  const tight = fs.filter((f) => f.status === "Tight").length;
  const status: Projection["status"] = willMiss ? "Will miss" : tight ? "Tight" : "On track";
  return { miss, status, willMiss, tight, facilities: fs.length };
}

/* ---------- unfulfillable → SKU shortage ---------- */

export interface ShortageRow {
  sku: string;
  subCategory: string;
  facility: string;
  packages: number; // unfulfillable packages this SKU blocks at this facility
  oldestCpt: string;
  channels: string[];
}

/** One row per (SKU, facility): stock is held per facility, so that's what planning can act on. */
export function skuShortage(rows: Pick<OrderRow, "stageRank" | "blocked" | "facility" | "cptAt" | "channel">[]): ShortageRow[] {
  const m = new Map<string, ShortageRow & { ch: Set<string> }>();
  for (const o of rows) {
    if (o.stageRank !== 0 || !o.blocked) continue;
    for (const [sku, sub] of o.blocked) {
      const k = `${sku}\u0000${o.facility}`;
      let r = m.get(k);
      if (!r) {
        r = { sku: sku || "(blank)", subCategory: sub, facility: o.facility, packages: 0, oldestCpt: o.cptAt, channels: [], ch: new Set() };
        m.set(k, r);
      }
      r.packages++;
      if (o.cptAt < r.oldestCpt) r.oldestCpt = o.cptAt;
      if (o.channel) r.ch.add(o.channel);
    }
  }
  return [...m.values()]
    .map(({ ch, ...r }) => ({ ...r, channels: [...ch].sort() }))
    .sort((a, b) => b.packages - a.packages || (a.oldestCpt < b.oldestCpt ? -1 : a.oldestCpt > b.oldestCpt ? 1 : 0) || a.sku.localeCompare(b.sku));
}

/* ---------- facility × CPT heatmap ---------- */

export const HEAT_ROWS: RowKey[] = ["BACKLOG", "CPT15", "CPT18", "CPT22"];

export interface HeatCell {
  total: number;
  met: number;
  late: number;
  breached: number;
  pending: number; // not RTS (incl. unfulfillable)
}
export interface HeatRow {
  facility: string;
  cells: Record<string, HeatCell>;
  pending: number;
  /** today's Met ÷ (today's resolved + backlog Breached + backlog Late RTS) — same as the "Overall SLA" tile */
  overallNum: number;
  overallDen: number;
}
const emptyCell = (): HeatCell => ({ total: 0, met: 0, late: 0, breached: 0, pending: 0 });

/** % met of a cell: Met ÷ (Met + Late RTS + Breached); null until something has resolved. */
export const cellPct = (c: HeatCell) => {
  const den = c.met + c.late + c.breached;
  return den ? (c.met / den) * 100 : null;
};

export function facilityHeat(rows: Pick<OrderRow, "row" | "state" | "stageRank" | "facility">[]): HeatRow[] {
  const m = new Map<string, HeatRow>();
  for (const o of rows) {
    if (!HEAT_ROWS.includes(o.row)) continue;
    let f = m.get(o.facility);
    if (!f) {
      f = { facility: o.facility, cells: Object.fromEntries(HEAT_ROWS.map((r) => [r, emptyCell()])), pending: 0, overallNum: 0, overallDen: 0 };
      m.set(o.facility, f);
    }
    const c = f.cells[o.row];
    c.total++;
    if (o.state === "Met") c.met++;
    else if (o.state === "Late RTS") c.late++;
    else if (o.state === "Breached") c.breached++;
    if (o.stageRank < RTS_RANK) {
      c.pending++;
      f.pending++;
    }
  }
  for (const f of m.values()) {
    const today = ["CPT15", "CPT18", "CPT22"].map((k) => f.cells[k]);
    const b = f.cells.BACKLOG;
    f.overallNum = today.reduce((n, c) => n + c.met, 0);
    f.overallDen = today.reduce((n, c) => n + c.met + c.late + c.breached, 0) + b.late + b.breached;
  }
  return [...m.values()].sort((a, b) => b.pending - a.pending || a.facility.localeCompare(b.facility));
}

/* ---------- breached chart ---------- */

export type BarDim = "group" | "channel" | "facility" | "location" | "category" | "sub" | "stage";

export interface BreachBar {
  key: string;
  pending: number; // Breached: still not RTS
  late: number; // Late RTS
  volume: number; // packages due (today's CPTs + backlog) in this group
}

type BarRow = Pick<OrderRow, "row" | "state" | "group" | "channel" | "facility" | "location" | "categories" | "subCategories" | "stage">;
const barKeys = (o: BarRow, dim: BarDim): string[] => {
  const ks =
    dim === "group" ? [o.group]
    : dim === "channel" ? [o.channel]
    : dim === "facility" ? [o.facility]
    : dim === "location" ? [o.location]
    : dim === "stage" ? [o.stage]
    : dim === "category" ? o.categories
    : o.subCategories;
  return ks.length ? ks.map((k) => k || "(blank)") : ["(blank)"];
};

/**
 * Breached packages per group, split into still pending / late RTS, with the group's volume
 * (packages due: today's CPT rows + backlog; tonight's future-TAT row can't breach yet).
 * Packages with several categories count once under each. Sorted by breached count.
 */
export function breachBars(rows: BarRow[], dim: BarDim): BreachBar[] {
  const m = new Map<string, BreachBar>();
  for (const o of rows) {
    if (o.row === "FUTURE" || o.row === "CLEARED") continue;
    for (const key of barKeys(o, dim)) {
      const b = m.get(key) ?? { key, pending: 0, late: 0, volume: 0 };
      b.volume++;
      if (o.state === "Breached") b.pending++;
      else if (o.state === "Late RTS") b.late++;
      m.set(key, b);
    }
  }
  return [...m.values()]
    .filter((b) => b.pending + b.late > 0)
    .sort((a, b) => b.pending + b.late - (a.pending + a.late) || a.key.localeCompare(b.key));
}

/* ---------- hourly flow ---------- */

/**
 * Per hour of `date` (0–23): packages in (by CPT reference time) and packages reaching RTS
 * (by RTS time). Pass every row including CLEARED, so backlog cleared today counts as RTS work.
 */
export function hourlyFlow(rows: Pick<OrderRow, "createdAt" | "rtsAt">[], date: string) {
  const inflow = Array.from({ length: 24 }, () => 0);
  const rts = Array.from({ length: 24 }, () => 0);
  for (const o of rows) {
    if (o.createdAt?.startsWith(date)) inflow[+o.createdAt.slice(11, 13)]++;
    if (o.rtsAt?.startsWith(date)) rts[+o.rtsAt.slice(11, 13)]++;
  }
  return { inflow, rts };
}
