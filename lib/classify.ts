/**
 * SLA classification of one package unit — shared by both data paths (BigQuery SQL in
 * lib/sla.ts and the TypeScript engine in lib/engine.ts). Pure: no I/O, safe for tests/scripts.
 */
import { AT_RISK_MINUTES, RTS_RANK } from "./config";
import type { RawOrder } from "./engine";
import { WIRE_COLS, type RowKey, type SlaState } from "./types";

/** "YYYY-MM-DD HH:MM" (IST wall clock) → minutes, timezone-neutral. */
export const toMin = (s: string) => {
  const [d, t] = s.split(" ");
  const [y, mo, da] = d.split("-").map(Number);
  const [h, mi] = (t ?? "00:00").split(":").map(Number);
  return Date.UTC(y, mo - 1, da, h, mi) / 60000;
};

/** Matrix row of a unit when viewing `date`. */
export function rowOf(o: Pick<RawOrder, "cpt_at" | "created_at" | "stage_rank">, date: string): RowKey {
  const cptDate = o.cpt_at.slice(0, 10);
  if (o.created_at.slice(0, 10) === date && o.created_at.slice(11) >= "19:00") return "FUTURE";
  if (cptDate < date) return Number(o.stage_rank) >= RTS_RANK ? "CLEARED" : "BACKLOG";
  return o.cpt_at.endsWith("15:00") ? "CPT15" : o.cpt_at.endsWith("18:00") ? "CPT18" : "CPT22";
}

/**
 * nowMin  – current IST time
 * dataMin – last update seen in the data; an open order whose CPT passed after this
 *           point can't be confirmed as breached until the next upload ("Unverified").
 */
export function slaState(
  o: Pick<RawOrder, "cpt_at" | "rts_at" | "stage_rank">,
  nowMin: number,
  dataMin: number,
): { state: SlaState; minsLate: number | null } {
  const cptMin = toMin(o.cpt_at);
  const rank = Number(o.stage_rank);
  const minsToCpt = cptMin - nowMin;
  if (rank >= RTS_RANK) {
    const late = o.rts_at ? toMin(o.rts_at) - cptMin : 0;
    return late > 0 ? { state: "Late RTS", minsLate: late } : { state: "Met", minsLate: null };
  }
  if (rank === 0) return { state: "Unfulfillable", minsLate: minsToCpt < 0 ? -minsToCpt : null };
  if (cptMin < dataMin) return { state: "Breached", minsLate: -minsToCpt };
  if (minsToCpt < 0) return { state: "Unverified", minsLate: -minsToCpt };
  if (minsToCpt <= AT_RISK_MINUTES) return { state: "At risk", minsLate: null };
  return { state: "Open", minsLate: null };
}

/** "<sku>\u001f<sub>" list → sorted [sku, sub] pairs, or null when empty. */
export const blockedPairs = (xs: string[] | null | undefined): [string, string][] | null =>
  xs?.length
    ? [...xs].sort().map((x) => {
        const [sku, sub] = x.split("\u001f");
        return [sku, sub ?? "Unmapped"];
      })
    : null;

/** Fields a CLEARED row keeps: the filters, its times and stage (it's used for throughput only). */
const CLEARED_KEEP = new Set<(typeof WIRE_COLS)[number]>([
  "code", "orderCode", "channel", "group", "facility", "location", "categories", "subCategories",
  "items", "createdAt", "cptAt", "rtsAt", "stageRank", "row", "state", "minsLate",
]);

/** Unit → wire row (ordered as WIRE_COLS). */
export function classify(o: RawOrder, date: string, nowMin: number, dataMin: number): unknown[] {
  const row = rowOf(o, date);
  const { state, minsLate } = slaState(o, nowMin, dataMin);
  const skus = o.skus ?? "";
  const rec: Record<(typeof WIRE_COLS)[number], unknown> = {
    code: o.unit_key,
    pkgCode: o.pkg_code,
    orderCode: o.order_code,
    displayCode: o.display_code && o.display_code !== o.order_code ? o.display_code : null,
    orderCreatedAt: o.order_created_at,
    basis: o.ref_is_updated ? "Item updated" : "Order created",
    channel: o.channel ?? "",
    channelRaw: o.channel_raw ?? "",
    group: o.channel_group ?? "Unmapped",
    facility: o.facility ?? "",
    facilityCode: o.facility_code ?? "",
    location: o.location ?? "",
    categories: o.categories ?? [],
    subCategories: o.sub_categories ?? [],
    skus: skus.length > 120 ? `${skus.slice(0, 117)}…` : skus,
    items: Number(o.items),
    createdAt: o.created_at,
    cptAt: o.cpt_at,
    rtsAt: o.rts_at,
    fulfillmentTat: o.tat_at,
    stageRank: Number(o.stage_rank),
    stageUpdatedAt: o.stage_updated_at,
    blocked: Number(o.stage_rank) === 0 ? blockedPairs(o.blocked_skus) : null,
    statuses: [o.item_statuses, o.pkg_statuses].filter(Boolean).join(" / "),
    courier: o.courier ?? "",
    row,
    state,
    minsLate,
  };
  return row === "CLEARED" ? WIRE_COLS.map((c) => (CLEARED_KEEP.has(c) ? rec[c] : null)) : WIRE_COLS.map((c) => rec[c]);
}
