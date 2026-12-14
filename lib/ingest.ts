/**
 * Shared (browser + server) rules for turning a Unicommerce sale-order export
 * (CSV / XLSX, one row per item) into a compact snapshot the dashboard can read.
 * Only the columns the SLA logic needs are kept.
 */

/** Columns kept from the export (names as in the BigQuery table: spaces → "_"). */
export const UPLOAD_COLS = [
  "Sale_Order_Item_Code",
  "Sale_Order_Code",
  "Display_Order_Code",
  "Channel_Name",
  "Facility",
  "Category",
  "Sub_category",
  "Item_SKU_Code",
  "Sale_Order_Item_Status",
  "Shipping_Package_Status_Code",
  "Shipping_Courier",
  "Shipping_Package_Code",
  "Order_Created",
  "Updated",
  "Invoice_Created",
  "Dispatch_Date",
  "Fulfillment_TAT",
] as const;
export type UploadCol = (typeof UPLOAD_COLS)[number];

/** Without these the file can't be used. */
export const REQUIRED_COLS: UploadCol[] = [
  "Sale_Order_Item_Code",
  "Sale_Order_Code",
  "Channel_Name",
  "Facility",
  "Item_SKU_Code",
  "Sale_Order_Item_Status",
  "Order_Created",
  "Updated",
];

/** Timestamp columns, normalised to "YYYY-MM-DD HH:MM:SS" (IST wall clock). */
export const TIME_COLS: UploadCol[] = ["Order_Created", "Updated", "Invoice_Created", "Dispatch_Date", "Fulfillment_TAT"];

/** Extra header spellings accepted per column (after normalising). */
const ALIASES: Partial<Record<UploadCol, string[]>> = {
  Order_Created: ["order_created", "created", "order_created_at"],
  Sub_category: ["sub_category", "subcategory"],
  Item_SKU_Code: ["item_sku_code", "sku_code", "item_sku"],
};

export const normHeader = (h: unknown) =>
  String(h ?? "")
    .replace(/^﻿/, "")
    .trim()
    .replace(/[^A-Za-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .toLowerCase();

/** header row → index of each upload column in the file (-1 when missing). */
export function mapHeaders(header: unknown[]): { index: Record<UploadCol, number>; missing: UploadCol[] } {
  const norm = header.map(normHeader);
  const index = {} as Record<UploadCol, number>;
  for (const c of UPLOAD_COLS) {
    const names = [c.toLowerCase(), ...(ALIASES[c] ?? [])];
    index[c] = names.map((n) => norm.indexOf(n)).find((i) => i >= 0) ?? -1;
  }
  return { index, missing: REQUIRED_COLS.filter((c) => index[c] < 0) };
}

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];
const p2 = (n: number) => String(n).padStart(2, "0");
const EMPTY = new Set(["", "nat", "nan", "null", "none", "-", "na", "n/a"]);

function build(y: number, mo: number, d: number, h = 0, mi = 0, s = 0, ampm?: string): string | null {
  if (y < 100) y += 2000;
  if (ampm) {
    const pm = ampm.toUpperCase() === "PM";
    if (h === 12) h = pm ? 12 : 0;
    else if (pm) h += 12;
  }
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || s > 59) return null;
  return `${y}-${p2(mo)}-${p2(d)} ${p2(h)}:${p2(mi)}:${p2(s)}`;
}

/**
 * Any timestamp the export may contain → "YYYY-MM-DD HH:MM:SS" (IST), or null.
 * Accepts: 2026-11-27 15:16:35 · 27/11/2026 15:16 · 27-Nov-2026 3:16 PM · Excel serial numbers ·
 * ISO strings with Z / +05:30 (converted to IST). Day-first is assumed for d/m/y.
 */
export function normTime(v: unknown): string | null {
  if (v == null) return null;
  if (typeof v === "number") {
    if (v < 20000 || v > 80000) return null; // Excel serial days (1954 – 2119)
    const d = new Date(Math.round((v - 25569) * 86400) * 1000);
    return d.toISOString().slice(0, 19).replace("T", " ");
  }
  if (v instanceof Date) return isNaN(+v) ? null : build(v.getFullYear(), v.getMonth() + 1, v.getDate(), v.getHours(), v.getMinutes(), v.getSeconds());
  const s = String(v).trim();
  if (EMPTY.has(s.toLowerCase())) return null;

  if (/(Z|[+-]\d{2}:?\d{2})$/.test(s) && /^\d{4}-\d{2}-\d{2}T/.test(s)) {
    const t = Date.parse(s);
    if (!isNaN(t)) return new Date(t + 330 * 60000).toISOString().slice(0, 19).replace("T", " ");
  }
  let m = s.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(AM|PM)?)?/i);
  if (m) return build(+m[1], +m[2], +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), m[7]);
  m = s.match(/^(\d{1,2})[-/. ]([A-Za-z]{3,9}|\d{1,2})[-/., ]+(\d{2,4})(?:[ ,T]+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(AM|PM)?)?/i);
  if (m) {
    const mon = /\d/.test(m[2]) ? +m[2] : MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()) + 1;
    return build(+m[3], mon, +m[1], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), m[7]);
  }
  return null;
}

const cleanText = (v: unknown): string | null => {
  if (v == null) return null;
  const s = String(v).trim();
  return EMPTY.has(s.toLowerCase()) ? null : s;
};

export interface SnapshotMeta {
  fileName: string;
  uploadedAt: string; // ISO
  rows: number;
  orders: number;
  minCreated: string | null;
  maxCreated: string | null;
  maxUpdated: string | null; // "data last updated"
  facilities: number;
  channels: number;
}

export interface Snapshot {
  v: 1;
  cols: UploadCol[];
  rows: (string | null)[][];
  meta: SnapshotMeta;
}

export interface BuildResult {
  snapshot: Snapshot | null;
  missing: UploadCol[];
  warnings: string[];
  statusCounts: [string, number][];
}

/** 2-D array (header row first) → snapshot + checks. */
export function buildSnapshot(table: unknown[][], fileName: string): BuildResult {
  const headerAt = table.findIndex((r) => mapHeaders(r).missing.length < REQUIRED_COLS.length / 2);
  if (headerAt < 0) return { snapshot: null, missing: [...REQUIRED_COLS], warnings: [], statusCounts: [] };
  const { index, missing } = mapHeaders(table[headerAt]);
  if (missing.length) return { snapshot: null, missing, warnings: [], statusCounts: [] };

  const timeSet = new Set<UploadCol>(TIME_COLS);
  const bad: Partial<Record<UploadCol, number>> = {};
  const rows: (string | null)[][] = [];
  const orders = new Set<string>();
  const facilities = new Set<string>();
  const channels = new Set<string>();
  const statuses = new Map<string, number>();
  let minC: string | null = null;
  let maxC: string | null = null;
  let maxU: string | null = null;

  for (let r = headerAt + 1; r < table.length; r++) {
    const src = table[r];
    if (!src || !src.length) continue;
    const out = UPLOAD_COLS.map((c) => {
      const i = index[c];
      const raw = i < 0 ? null : src[i];
      if (!timeSet.has(c)) return cleanText(raw);
      const t = normTime(raw);
      if (t == null && cleanText(raw) != null) bad[c] = (bad[c] ?? 0) + 1;
      return t;
    });
    const rec = Object.fromEntries(UPLOAD_COLS.map((c, i) => [c, out[i]])) as Record<UploadCol, string | null>;
    if (!rec.Sale_Order_Item_Code) continue;
    rows.push(out);
    if (rec.Sale_Order_Code) orders.add(rec.Sale_Order_Code);
    if (rec.Facility) facilities.add(rec.Facility);
    if (rec.Channel_Name) channels.add(rec.Channel_Name);
    const st = rec.Sale_Order_Item_Status ?? "(blank)";
    statuses.set(st, (statuses.get(st) ?? 0) + 1);
    const c = rec.Order_Created;
    if (c && (!minC || c < minC)) minC = c;
    if (c && (!maxC || c > maxC)) maxC = c;
    if (rec.Updated && (!maxU || rec.Updated > maxU)) maxU = rec.Updated;
  }

  const warnings: string[] = [];
  // Excel re-saves turn long numeric codes into 1.90557E+13 (distinct items collapse) and drop seconds.
  const sci = /^\d+(\.\d+)?E\+\d+$/i;
  const sciRows = rows.filter((r) => [0, 1].some((i) => sci.test(r[i] ?? ""))).length;
  if (sciRows)
    warnings.push(
      `${sciRows.toLocaleString("en-IN")} rows have codes in Excel number format (like 1.9E+13), so the file was probably opened and saved in Excel and some orders will merge. Upload the original export instead.`,
    );
  for (const [c, n] of Object.entries(bad)) warnings.push(`${n.toLocaleString("en-IN")} rows have an unreadable ${c} date.`);
  if (!rows.length) warnings.push("No item rows found below the header.");
  const optionalMissing = UPLOAD_COLS.filter((c) => index[c] < 0);
  if (optionalMissing.length) warnings.push(`Optional columns not found (left blank): ${optionalMissing.join(", ")}.`);

  return {
    snapshot: rows.length
      ? {
          v: 1,
          cols: [...UPLOAD_COLS],
          rows,
          meta: {
            fileName,
            uploadedAt: new Date().toISOString(),
            rows: rows.length,
            orders: orders.size,
            minCreated: minC,
            maxCreated: maxC,
            maxUpdated: maxU,
            facilities: facilities.size,
            channels: channels.size,
          },
        }
      : null,
    missing: [],
    warnings,
    statusCounts: [...statuses].sort((a, b) => b[1] - a[1]),
  };
}
