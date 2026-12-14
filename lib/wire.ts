import { STAGES } from "./config";
import { WIRE_COLS, type OrderRow, type SlaPayload, type SlaWire } from "./types";

/** Columnar API payload → OrderRow objects. Used by the dashboard and the alert check. */
export function decode(w: SlaWire): SlaPayload {
  const { rows, ...meta } = w;
  const orders = rows.map((r) => {
    const o = Object.fromEntries(WIRE_COLS.map((c, i) => [c, r[i]])) as Record<string, unknown>;
    // CLEARED rows arrive with only the filter fields; give the rest safe defaults
    for (const k of ["skus", "statuses", "channelRaw", "courier", "facilityCode", "basis"] as const) o[k] ??= "";
    o.categories ??= [];
    o.subCategories ??= [];
    o.displayCode = (o.displayCode as string | null) ?? o.orderCode;
    o.stage = STAGES[o.stageRank as number] ?? "Created";
    return o as unknown as OrderRow;
  });
  return { ...meta, orders };
}
