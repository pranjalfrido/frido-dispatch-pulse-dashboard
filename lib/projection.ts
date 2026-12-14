/**
 * "Projected to miss" for the next CPT that hasn't passed yet (README §3.2). Pure; runs in the browser.
 *
 *   pending       = packages in that CPT row, not RTS, excluding Unfulfillable
 *   current rate  = packages whose RTS time falls in the last PROJECTION_WINDOW_MINUTES of data, per hour
 *   hours left    = (CPT − data last updated) / 60 — pending and rate are both as of the data time, so
 *                   the clock starts there too; measuring from "now" would ignore work done since the
 *                   last upload and overstate the miss when data is stale. The CPT itself is the next
 *                   one after the real clock (a CPT that has already passed isn't projected).
 *   required rate = pending ÷ hours left
 *   projected miss = max(0, pending − current rate × hours left)
 *   status: On track · Tight (required ≥ TIGHT_RATIO × current) · Will miss (required > current)
 */
import { CPT_SLOTS, PROJECTION_TIGHT_RATIO, PROJECTION_WINDOW_MINUTES, RTS_RANK } from "./config";
import { toMin } from "./classify";
import type { RowKey } from "./types";

export type ProjectionStatus = "On track" | "Tight" | "Will miss";

export interface Projection {
  cptKey: RowKey;
  cptLabel: string;
  cptAt: string; // "YYYY-MM-DD HH:MM"
  pending: number;
  rtsInWindow: number; // packages that reached RTS in the rate window
  ratePerHour: number;
  hoursLeft: number;
  requiredPerHour: number;
  projectedMiss: number;
  status: ProjectionStatus;
}

type Row = { row: RowKey; stageRank: number; rtsAt: string | null };

/** null when no CPT is left on `date` (or the date isn't today). */
export function projectNextCpt(rows: Row[], date: string, nowMin: number, dataMin: number): Projection | null {
  const slot = CPT_SLOTS.find((s) => toMin(`${date} ${s.cptTime}`) > nowMin);
  if (!slot) return null;
  const cptAt = `${date} ${slot.cptTime}`;
  const hoursLeft = (toMin(cptAt) - Math.min(nowMin, dataMin)) / 60;

  const pending = rows.filter((o) => o.row === slot.key && o.stageRank > 0 && o.stageRank < RTS_RANK).length;
  const from = dataMin - PROJECTION_WINDOW_MINUTES;
  const rtsInWindow = rows.filter((o) => {
    if (o.stageRank < RTS_RANK || !o.rtsAt) return false;
    const t = toMin(o.rtsAt);
    return t > from && t <= dataMin;
  }).length;
  const ratePerHour = rtsInWindow * (60 / PROJECTION_WINDOW_MINUTES);
  const requiredPerHour = pending / hoursLeft;
  const projectedMiss = Math.max(0, Math.round(pending - ratePerHour * hoursLeft));

  let status: ProjectionStatus = "On track";
  if (pending > 0) {
    if (requiredPerHour > ratePerHour) status = "Will miss";
    else if (requiredPerHour >= PROJECTION_TIGHT_RATIO * ratePerHour) status = "Tight";
  }
  return { cptKey: slot.key as RowKey, cptLabel: slot.label, cptAt, pending, rtsInWindow, ratePerHour, hoursLeft, requiredPerHour, projectedMiss, status };
}
