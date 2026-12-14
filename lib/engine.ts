/**
 * TypeScript twin of the SQL in lib/sla.ts, used when the data comes from an uploaded
 * export instead of BigQuery. Pure function: item rows + masters → package units.
 * Keep both in step when changing business rules.
 */
import {
  EXCLUDED_CATEGORIES,
  EXCLUDED_CHANNEL_DESCRIPTIONS,
  FACILITY_TYPES,
  IGNORED_ITEM_STATUSES,
  QUALITY_LIST_LIMIT,
  RTS_RANK,
  UPDATED_BASIS_STATUSES,
} from "./config";
import type { Snapshot, UploadCol } from "./ingest";
import type { DataQuality, QualityItem } from "./types";

/** Order / item codes Excel has turned into numbers like 1.90557E+13. Same pattern in the SQL. */
export const EXCEL_CODE_RE = /^\d+(\.\d+)?E\+\d+$/i;

export interface Masters {
  subBySku: Map<string, string>;
  channels: Map<string, { unified: string | null; unified2: string | null; descr: string | null }>;
  facilities: Map<string, { name: string | null; location: string | null; ftype: string | null }>;
}

/** One package unit as produced by the SQL / this engine, before SLA classification. */
export interface RawOrder {
  unit_key: string;
  pkg_code: string | null;
  order_created_at: string | null;
  ref_is_updated: boolean;
  order_code: string;
  display_code: string | null;
  channel: string | null;
  channel_raw: string | null;
  channel_group: string | null;
  facility: string | null;
  facility_code: string | null;
  location: string | null;
  categories: string[];
  sub_categories: string[];
  skus: string | null;
  items: number;
  created_at: string;
  cpt_at: string;
  rts_at: string | null;
  tat_at: string | null;
  stage_rank: number;
  stage_updated_at: string | null; // latest Updated among the lowest-stage items
  blocked_skus: string[]; // "<sku>\u001f<sub-category>" of UNFULFILLABLE items (unordered)
  item_statuses: string | null;
  pkg_statuses: string | null;
  courier: string | null;
}

export const cleanSub = (s: string | null | undefined) => (s == null ? null : s.replace(/[� \s]+/g, " ").trim() || null);
const min16 = (s: string | null) => (s ? s.slice(0, 16) : null);
const blank = (s: string | null) => (s == null || s.trim() === "" ? null : s.trim());
const nextDay = (d: string) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + 1)).toISOString().slice(0, 10);
};

export function stageRank(item: string | null, pkg: string | null): number {
  if (item === "UNFULFILLABLE") return 0;
  if (item === "LOCATION_NOT_SERVICEABLE" || pkg === "LOCATION_NOT_SERVICEABLE") return 4;
  if (item === "DISPATCHED" || item === "DELIVERED" || ["DISPATCHED", "SHIPPED", "DELIVERED", "RETURN_EXPECTED", "RETURNED"].includes(pkg ?? ""))
    return 7;
  if (item === "MANIFESTED" || pkg === "MANIFESTED") return 6;
  if (pkg === "READY_TO_SHIP") return 5;
  if (pkg === "PACKED") return 4;
  if (pkg === "PICKED") return 3;
  if (pkg === "PICKING") return 2;
  return 1;
}

/** CPT from the reference time "YYYY-MM-DD HH:MM:SS". */
export function cptOf(ref: string): string {
  const d = ref.slice(0, 10);
  const t = ref.slice(11, 19);
  if (t < "12:00:00") return `${d} 15:00:00`;
  if (t < "15:00:00") return `${d} 18:00:00`;
  if (t < "19:00:00") return `${d} 22:00:00`;
  return `${nextDay(d)} 15:00:00`;
}

interface Unit {
  pkg: string | null;
  orders: Set<string>;
  displays: Set<string>;
  channel: string | null;
  channelRaw: string | null;
  group: string;
  facilities: Set<string>;
  facilityCodes: Set<string>;
  locations: Set<string>;
  categories: Set<string>;
  subs: Set<string>;
  skus: Set<string>;
  items: number;
  ref: string | null;
  created: string | null;
  allUpdated: boolean;
  stage: number;
  stageUpd: string | null;
  blocked: Set<string>;
  rts: string | null;
  tat: string | null;
  itemStatuses: Set<string>;
  pkgStatuses: Set<string>;
  courier: string | null;
}

const join = (s: Set<string>, sort = true) => (s.size ? (sort ? [...s].sort() : [...s]).join(", ") : null);
const minS = (a: string | null, b: string | null) => (a == null ? b : b == null ? a : b < a ? b : a);
const maxS = (a: string | null, b: string | null) => (a == null ? b : b == null ? a : b > a ? b : a);

export interface Computed {
  units: RawOrder[]; // every unit (all dates)
  dataUpdatedAt: string | null; // "YYYY-MM-DD HH:MM"
  dates: string[]; // CPT dates, newest first
  quality: DataQuality;
}

/** Sorted, capped list of distinct values. */
const capList = (s: Set<string>) => [...s].sort().slice(0, QUALITY_LIST_LIMIT);
/** key → {items, unit keys} → QualityItem[] sorted by packages desc, then key. */
const qualityList = (m: Map<string, { items: number; units: Set<string> }>): QualityItem[] =>
  [...m]
    .map(([key, v]) => ({ key, items: v.items, packages: v.units.size }))
    .sort((a, b) => b.packages - a.packages || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
    .slice(0, QUALITY_LIST_LIMIT);

/** Snapshot rows → all package units with their CPT. */
export function computeUnits(snap: Snapshot, m: Masters): Computed {
  const ix = Object.fromEntries(snap.cols.map((c, i) => [c, i])) as Record<UploadCol, number>;
  const g = (r: (string | null)[], c: UploadCol) => (ix[c] == null ? null : r[ix[c]] ?? null);

  // latest copy of each item (by Updated); also the overall "data last updated".
  // Item codes repeat across orders (e.g. B2B "FR-TNP-CB1-0"), so the item key is order + item code.
  const latest = new Map<string, (string | null)[]>();
  let dataMax: string | null = null;
  const excelCodes = new Set<string>();
  let excelCodeRows = 0;
  for (const r of snap.rows) {
    const code = g(r, "Sale_Order_Item_Code");
    const order = g(r, "Sale_Order_Code");
    const upd = g(r, "Updated");
    dataMax = maxS(dataMax, upd);
    if ((code && EXCEL_CODE_RE.test(code)) || (order && EXCEL_CODE_RE.test(order))) {
      excelCodeRows++;
      excelCodes.add(code ?? order ?? "");
    }
    if (!code) continue;
    const key = `${order ?? ""}\u0000${code}`;
    const prev = latest.get(key);
    if (!prev || (upd ?? "") > (g(prev, "Updated") ?? "")) latest.set(key, r);
  }
  const qChannels = new Map<string, { items: number; units: Set<string> }>();
  const qSkus = new Map<string, { items: number; units: Set<string> }>();
  const missingCreated = new Set<string>();
  let missingCreatedRows = 0;
  const bump = (q: typeof qChannels, k: string, unit: string) => {
    const e = q.get(k) ?? { items: 0, units: new Set<string>() };
    e.items++;
    e.units.add(unit);
    q.set(k, e);
  };

  const ftypes = new Set(FACILITY_TYPES);
  const exclDescr = new Set(EXCLUDED_CHANNEL_DESCRIPTIONS);
  const exclCat = new Set(EXCLUDED_CATEGORIES);
  const ignored = new Set(IGNORED_ITEM_STATUSES);
  const updBasis = new Set(UPDATED_BASIS_STATUSES);
  const units = new Map<string, Unit>();

  for (const r of latest.values()) {
    const status = g(r, "Sale_Order_Item_Status");
    if (status == null || ignored.has(status)) continue;
    const category = (g(r, "Category") ?? "").trim();
    if (exclCat.has(category)) continue;
    const facCode = g(r, "Facility") ?? "";
    const fam = m.facilities.get(facCode.trim().toUpperCase());
    if (!fam || !ftypes.has(fam.ftype ?? "")) continue;
    const chRaw = g(r, "Channel_Name");
    const chm = m.channels.get((chRaw ?? "").trim().toUpperCase());
    if (exclDescr.has(chm?.descr ?? "")) continue;

    const orderCode = g(r, "Sale_Order_Code") ?? "";
    const pkg = blank(g(r, "Shipping_Package_Code"));
    const pkgStatus = blank(g(r, "Shipping_Package_Status_Code"));
    const created = g(r, "Order_Created");
    const isUpd = pkg == null && updBasis.has(status);
    const ref = isUpd ? g(r, "Updated") : created;
    const sku = g(r, "Item_SKU_Code") ?? "";
    const group = !chm || !chm.descr
      ? "Unmapped"
      : chm.descr === "B2C Order" && (chm.unified2 ?? "").toUpperCase() === "SHOPIFY"
        ? "D2C"
        : chm.descr === "B2C Order"
          ? "MP"
          : chm.descr === "B2B Order"
            ? "B2B"
            : chm.descr;

    const key = pkg ?? `${orderCode} · no package`;
    let u = units.get(key);
    if (!u) {
      u = {
        pkg,
        orders: new Set(),
        displays: new Set(),
        channel: chm?.unified2 ?? chm?.unified ?? chRaw,
        channelRaw: chRaw,
        group,
        facilities: new Set(),
        facilityCodes: new Set(),
        locations: new Set(),
        categories: new Set(),
        subs: new Set(),
        skus: new Set(),
        items: 0,
        ref: null,
        created: null,
        allUpdated: true,
        stage: 99,
        stageUpd: null,
        blocked: new Set(),
        rts: null,
        tat: null,
        itemStatuses: new Set(),
        pkgStatuses: new Set(),
        courier: null,
      };
      units.set(key, u);
    }
    u.orders.add(orderCode);
    const disp = g(r, "Display_Order_Code");
    if (disp) u.displays.add(disp);
    u.facilities.add(fam.name ?? facCode);
    u.facilityCodes.add(facCode);
    u.locations.add(fam.location ?? "—");
    u.categories.add(category);
    const sub = m.subBySku.get(sku) ?? cleanSub(g(r, "Sub_category")) ?? "Unmapped";
    u.subs.add(sub);
    if (group === "Unmapped") bump(qChannels, chRaw ?? "(blank)", key);
    if (sub === "Unmapped") bump(qSkus, sku || "(blank)", key);
    if (!created) {
      missingCreatedRows++;
      missingCreated.add(orderCode);
    }
    if (sku) u.skus.add(sku);
    u.items++;
    u.ref = minS(u.ref, ref);
    u.created = minS(u.created, created);
    u.allUpdated &&= isUpd;
    // Stage = lowest item stage; its "updated at" = latest Updated among the items at that stage
    // (SQL: ARRAY_AGG(… ORDER BY stage_rank, upd_at DESC LIMIT 1) — NULL Updated sorts last).
    const s = stageRank(status, pkgStatus);
    const upd = g(r, "Updated");
    if (s < u.stage) {
      u.stage = s;
      u.stageUpd = upd;
    } else if (s === u.stage) u.stageUpd = maxS(u.stageUpd, upd);
    if (status === "UNFULFILLABLE") u.blocked.add(`${sku}\u001f${sub}`);
    u.rts = maxS(u.rts, g(r, "Invoice_Created") ?? g(r, "Dispatch_Date"));
    u.tat = minS(u.tat, g(r, "Fulfillment_TAT"));
    u.itemStatuses.add(status);
    if (pkgStatus) u.pkgStatuses.add(pkgStatus);
    u.courier ??= blank(g(r, "Shipping_Courier"));
  }

  const out: RawOrder[] = [];
  const dates = new Set<string>();
  const rtsNoTime = new Set<string>();
  for (const [key, u] of units) {
    if (!u.ref) continue;
    const cpt = cptOf(u.ref);
    dates.add(cpt.slice(0, 10));
    if (u.stage >= RTS_RANK && !u.rts) rtsNoTime.add(key);
    out.push({
      unit_key: key,
      pkg_code: u.pkg,
      order_created_at: min16(u.created),
      ref_is_updated: u.allUpdated,
      order_code: join(u.orders) ?? "",
      display_code: join(u.displays),
      channel: u.channel,
      channel_raw: u.channelRaw,
      channel_group: u.group,
      facility: join(u.facilities),
      facility_code: join(u.facilityCodes),
      location: join(u.locations),
      categories: [...u.categories],
      sub_categories: [...u.subs],
      skus: join(u.skus),
      items: u.items,
      created_at: min16(u.ref)!,
      cpt_at: min16(cpt)!,
      rts_at: u.stage >= RTS_RANK ? min16(u.rts) : null,
      tat_at: min16(u.tat),
      stage_rank: u.stage,
      stage_updated_at: min16(u.stageUpd),
      blocked_skus: [...u.blocked],
      item_statuses: join(u.itemStatuses),
      pkg_statuses: join(u.pkgStatuses),
      courier: u.courier,
    });
  }
  return {
    units: out,
    dataUpdatedAt: min16(dataMax),
    dates: [...dates].sort().reverse(),
    quality: {
      unmappedChannels: qualityList(qChannels),
      unmappedSkus: qualityList(qSkus),
      excelCodeRows,
      excelCodes: capList(excelCodes),
      missingCreatedRows,
      missingCreatedOrders: capList(missingCreated),
      rtsNoTimePackages: rtsNoTime.size,
      rtsNoTimeKeys: capList(rtsNoTime),
    },
  };
}

/**
 * Same date filter as ORDERS_SQL: the day's CPTs + tonight's future-TAT + older not-yet-RTS backlog
 * + older packages that reached RTS on the day (row CLEARED, throughput only).
 */
export function unitsForDate(units: RawOrder[], date: string): RawOrder[] {
  return units.filter((o) => {
    const cptDate = o.cpt_at.slice(0, 10);
    return (
      cptDate === date ||
      (o.created_at.slice(0, 10) === date && o.created_at.slice(11) >= "19:00") ||
      (cptDate < date && o.stage_rank < RTS_RANK) ||
      (cptDate < date && o.rts_at?.slice(0, 10) === date)
    );
  });
}
