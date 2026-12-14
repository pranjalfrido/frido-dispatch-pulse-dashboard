import "server-only";
import { after } from "next/server";
import { select } from "./bq";
import { captureHistory } from "./history";
import { classify, toMin } from "./classify";
import {
  BIGQUERY_ORDERS,
  EXCLUDED_CATEGORIES,
  EXCLUDED_CHANNEL_DESCRIPTIONS,
  FACILITY_TYPES,
  IGNORED_ITEM_STATUSES,
  QUALITY_LIST_LIMIT,
  REFRESH_MINUTES,
  RTS_RANK,
  SOURCE,
  UPDATED_BASIS_STATUSES,
} from "./config";
import { computeUnits, unitsForDate, type Computed, type Masters, type RawOrder } from "./engine";
import type { Snapshot } from "./ingest";
import { latestUpload, readSnapshot, type UploadInfo } from "./store";
import type { DataQuality, DataSource, QualityItem, SlaWire } from "./types";

const ts = (col: string) =>
  `SAFE.PARSE_DATETIME('%Y-%m-%d %H:%M:%S', NULLIF(NULLIF(TRIM(${col}), 'NaT'), ''))`;
const fmt = (col: string) => `FORMAT_DATETIME('%Y-%m-%d %H:%M', ${col})`;

/** One CTE per item master: sku → sub-category (latest non-empty value when `latestBy` is set). */
const MASTER_CTES = SOURCE.itemMasters
  .map((m, i) => {
    // Some masters store broken spaces (U+FFFD from a bad encoding, NBSP, tabs) → normal single space.
    const sub = `NULLIF(TRIM(REGEXP_REPLACE(CAST(${m.sub} AS STRING), r'[\\x{FFFD}\\x{00A0}\\s]+', ' ')), '')`;
    const agg = m.latestBy
      ? `ARRAY_AGG(${sub} IGNORE NULLS ORDER BY ${m.latestBy} DESC LIMIT 1)[SAFE_OFFSET(0)]`
      : `MAX(${sub})`;
    return `m${i} AS (SELECT ${m.sku} AS sku, ${agg} AS sub FROM \`${m.table}\` GROUP BY 1)`;
  })
  .join(",\n");
const masterJoins = (skuExpr: string) =>
  SOURCE.itemMasters.map((_, i) => `LEFT JOIN m${i} ON m${i}.sku = ${skuExpr}`).join("\n  ");
const MASTER_SUBS = SOURCE.itemMasters.map((_, i) => `m${i}.sub`).join(", ");

const CHM_SELECT = `
  SELECT UPPER(TRIM(uniware_channels)) AS k,
    ANY_VALUE(NULLIF(TRIM(unified_channel), '')) AS unified,
    ANY_VALUE(NULLIF(TRIM(unified_channel2), '')) AS unified2,
    ANY_VALUE(NULLIF(TRIM(channel_description), '')) AS descr
  FROM \`${SOURCE.channelMaster}\` GROUP BY 1`;
const FAM_SELECT = `
  SELECT UPPER(TRIM(Facility)) AS k,
    ANY_VALUE(NULLIF(TRIM(Facility2), '')) AS name,
    ANY_VALUE(NULLIF(TRIM(Location), '')) AS location,
    ANY_VALUE(TRIM(FacilityType)) AS ftype
  FROM \`${SOURCE.facilityMaster}\` GROUP BY 1`;

/**
 * Item rows → latest copy per item → package level (stage = lowest active item stage)
 * → CPT deadline from the reference time (IST). Mirrored in lib/engine.ts for uploads.
 * `from` is the item-row source: the BigQuery table, or `UNNEST(@rows)` for the parity check.
 */
const baseCtes = (from: string) => `
src AS (
  SELECT *, ${ts("Updated")} AS upd_at FROM ${from}
),
dedup AS (
  -- item codes repeat across orders (e.g. B2B "FR-TNP-CB1-0"), so the item key is order + item code
  SELECT * FROM src WHERE NULLIF(TRIM(Sale_Order_Item_Code), '') IS NOT NULL
  QUALIFY ROW_NUMBER() OVER (PARTITION BY Sale_Order_Code, Sale_Order_Item_Code ORDER BY upd_at DESC) = 1
),
${MASTER_CTES},
chm AS (${CHM_SELECT}),
fam AS (${FAM_SELECT}),
items AS (
  SELECT
    d.Sale_Order_Code AS order_code,
    d.Display_Order_Code AS display_code,
    d.Channel_Name AS channel_raw,
    COALESCE(chm.unified2, chm.unified, d.Channel_Name) AS channel,
    CASE
      WHEN chm.k IS NULL OR chm.descr IS NULL THEN 'Unmapped'
      WHEN chm.descr = 'B2C Order' AND UPPER(chm.unified2) = 'SHOPIFY' THEN 'D2C'
      WHEN chm.descr = 'B2C Order' THEN 'MP'
      WHEN chm.descr = 'B2B Order' THEN 'B2B'
      ELSE chm.descr
    END AS channel_group,
    d.Facility AS facility_code,
    COALESCE(fam.name, d.Facility) AS facility,
    COALESCE(fam.location, '—') AS location,
    TRIM(d.Category) AS category,
    COALESCE(${MASTER_SUBS},
      NULLIF(TRIM(REGEXP_REPLACE(d.Sub_category, r'[\\x{FFFD}\\x{00A0}\\s]+', ' ')), ''), 'Unmapped') AS sub_category,
    d.Item_SKU_Code AS sku,
    d.Sale_Order_Item_Status AS item_status,
    NULLIF(d.Shipping_Package_Status_Code, '') AS pkg_status,
    NULLIF(d.Shipping_Courier, '') AS courier,
    NULLIF(TRIM(d.Shipping_Package_Code), '') AS pkg_code,
    ${ts("d.Order_Created")} AS created_at,
    -- CPT reference time: no package yet + Unfulfillable/Fulfillable/Created → item Updated; else Order_Created
    IF(NULLIF(TRIM(d.Shipping_Package_Code), '') IS NULL
         AND d.Sale_Order_Item_Status IN UNNEST(@updated_basis_statuses),
       d.upd_at, ${ts("d.Order_Created")}) AS ref_at,
    NULLIF(TRIM(d.Shipping_Package_Code), '') IS NULL
      AND d.Sale_Order_Item_Status IN UNNEST(@updated_basis_statuses) AS ref_is_updated,
    d.upd_at,
    ${ts("d.Invoice_Created")} AS invoice_at,
    ${ts("d.Dispatch_Date")} AS dispatch_at,
    ${ts("d.Fulfillment_TAT")} AS tat_at,
    CASE
      WHEN d.Sale_Order_Item_Status = 'UNFULFILLABLE' THEN 0
      WHEN 'LOCATION_NOT_SERVICEABLE' IN (d.Sale_Order_Item_Status, d.Shipping_Package_Status_Code) THEN 4
      WHEN d.Sale_Order_Item_Status IN ('DISPATCHED', 'DELIVERED')
        OR d.Shipping_Package_Status_Code IN ('DISPATCHED', 'SHIPPED', 'DELIVERED', 'RETURN_EXPECTED', 'RETURNED') THEN 7
      WHEN 'MANIFESTED' IN (d.Sale_Order_Item_Status, d.Shipping_Package_Status_Code) THEN 6
      WHEN d.Shipping_Package_Status_Code = 'READY_TO_SHIP' THEN 5
      WHEN d.Shipping_Package_Status_Code = 'PACKED' THEN 4
      WHEN d.Shipping_Package_Status_Code = 'PICKED' THEN 3
      WHEN d.Shipping_Package_Status_Code = 'PICKING' THEN 2
      ELSE 1
    END AS stage_rank
  FROM dedup d
  ${masterJoins("d.Item_SKU_Code")}
  LEFT JOIN chm ON chm.k = UPPER(TRIM(d.Channel_Name))
  JOIN fam ON fam.k = UPPER(TRIM(d.Facility))
  WHERE fam.ftype IN UNNEST(@facility_types)
    AND IFNULL(chm.descr, '') NOT IN UNNEST(@excluded_channel_descriptions)
    AND TRIM(d.Category) NOT IN UNNEST(@excluded_categories)
    AND d.Sale_Order_Item_Status NOT IN UNNEST(@ignored_statuses)
),
orders AS (
  -- One unit per shipping package; items without a package are grouped per order.
  SELECT
    COALESCE(pkg_code, CONCAT(order_code, ' · no package')) AS unit_key,
    ANY_VALUE(pkg_code) AS pkg_code,
    STRING_AGG(DISTINCT order_code, ', ') AS order_code,
    STRING_AGG(DISTINCT display_code, ', ') AS display_code,
    ANY_VALUE(channel) AS channel,
    ANY_VALUE(channel_raw) AS channel_raw,
    ANY_VALUE(channel_group) AS channel_group,
    STRING_AGG(DISTINCT facility, ', ' ORDER BY facility) AS facility,
    STRING_AGG(DISTINCT facility_code, ', ' ORDER BY facility_code) AS facility_code,
    STRING_AGG(DISTINCT location, ', ' ORDER BY location) AS location,
    ARRAY_AGG(DISTINCT category IGNORE NULLS) AS categories,
    ARRAY_AGG(DISTINCT sub_category IGNORE NULLS) AS sub_categories,
    STRING_AGG(DISTINCT sku, ', ') AS skus,
    COUNT(*) AS items,
    MIN(ref_at) AS created_at,
    MIN(created_at) AS order_created_at,
    LOGICAL_AND(ref_is_updated) AS ref_is_updated,
    MIN(stage_rank) AS stage_rank,
    -- latest Updated among the lowest-stage items (DESC puts NULLs last), for "time in stage"
    ARRAY_AGG(STRUCT(upd_at) ORDER BY stage_rank, upd_at DESC LIMIT 1)[OFFSET(0)].upd_at AS stage_updated_at,
    -- SKUs blocking the package: "<sku>\\x1f<sub-category>" of UNFULFILLABLE items
    ARRAY_AGG(DISTINCT IF(item_status = 'UNFULFILLABLE',
      CONCAT(IFNULL(sku, ''), CODE_POINTS_TO_STRING([31]), sub_category), NULL) IGNORE NULLS) AS blocked_skus,
    MAX(COALESCE(invoice_at, dispatch_at)) AS rts_proxy_at,
    MIN(tat_at) AS tat_at,
    STRING_AGG(DISTINCT item_status, ', ') AS item_statuses,
    STRING_AGG(DISTINCT pkg_status, ', ') AS pkg_statuses,
    ANY_VALUE(courier) AS courier
  FROM items
  GROUP BY unit_key
),
cpt AS (
  SELECT *,
    CASE
      WHEN TIME(created_at) < TIME '12:00:00' THEN DATETIME(DATE(created_at), TIME '15:00:00')
      WHEN TIME(created_at) < TIME '15:00:00' THEN DATETIME(DATE(created_at), TIME '18:00:00')
      WHEN TIME(created_at) < TIME '19:00:00' THEN DATETIME(DATE(created_at), TIME '22:00:00')
      ELSE DATETIME(DATE_ADD(DATE(created_at), INTERVAL 1 DAY), TIME '15:00:00')
    END AS cpt_at
  FROM orders
  WHERE created_at IS NOT NULL
)`;
const BASE_CTES = baseCtes(`\`${SOURCE.orders}\``);

const UNIT_COLUMNS = `
  unit_key, pkg_code, order_code, display_code, channel, channel_raw, channel_group,
  facility, facility_code, location, categories, sub_categories, skus, items,
  ${fmt("created_at")} AS created_at,
  ${fmt("order_created_at")} AS order_created_at,
  ref_is_updated,
  ${fmt("cpt_at")} AS cpt_at,
  IF(stage_rank >= ${RTS_RANK}, ${fmt("rts_proxy_at")}, NULL) AS rts_at,
  ${fmt("tat_at")} AS tat_at,
  stage_rank,
  ${fmt("stage_updated_at")} AS stage_updated_at,
  blocked_skus,
  item_statuses, pkg_statuses, courier`;

/** Data-quality lists (mirrors `quality` in lib/engine.ts computeUnits). Needs @qlimit. */
const EXCEL_RE = String.raw`r'(?i)^\d+(\.\d+)?E\+\d+$'`;
const EXCEL_ROW = `(REGEXP_CONTAINS(IFNULL(Sale_Order_Item_Code, ''), ${EXCEL_RE}) OR REGEXP_CONTAINS(IFNULL(Sale_Order_Code, ''), ${EXCEL_RE}))`;
const qualityList = (key: string, where: string) => `
  ARRAY(SELECT AS STRUCT k AS key, COUNT(*) AS items, COUNT(DISTINCT u) AS packages
        FROM (SELECT ${key} AS k, COALESCE(pkg_code, CONCAT(order_code, ' · no package')) AS u FROM items WHERE ${where})
        GROUP BY k ORDER BY packages DESC, k LIMIT @qlimit)`;
const QUALITY_COLUMNS = `
  ${qualityList("COALESCE(NULLIF(channel_raw, ''), '(blank)')", "channel_group = 'Unmapped'")} AS unmapped_channels,
  ${qualityList("COALESCE(NULLIF(sku, ''), '(blank)')", "sub_category = 'Unmapped'")} AS unmapped_skus,
  (SELECT COUNT(*) FROM src WHERE ${EXCEL_ROW}) AS excel_code_rows,
  ARRAY(SELECT DISTINCT IFNULL(COALESCE(Sale_Order_Item_Code, Sale_Order_Code), '') AS c FROM src WHERE ${EXCEL_ROW} ORDER BY c LIMIT @qlimit) AS excel_codes,
  (SELECT COUNT(*) FROM items WHERE created_at IS NULL) AS missing_created_rows,
  ARRAY(SELECT DISTINCT IFNULL(order_code, '') AS c FROM items WHERE created_at IS NULL ORDER BY c LIMIT @qlimit) AS missing_created_orders,
  (SELECT COUNT(*) FROM cpt WHERE stage_rank >= ${RTS_RANK} AND rts_proxy_at IS NULL) AS rts_no_time_packages,
  ARRAY(SELECT unit_key FROM cpt WHERE stage_rank >= ${RTS_RANK} AND rts_proxy_at IS NULL ORDER BY unit_key LIMIT @qlimit) AS rts_no_time_keys`;

interface QualityRow {
  unmapped_channels: QualityItem[];
  unmapped_skus: QualityItem[];
  excel_code_rows: number;
  excel_codes: string[];
  missing_created_rows: number;
  missing_created_orders: string[];
  rts_no_time_packages: number;
  rts_no_time_keys: string[];
}
const num = (v: unknown) => Number(v ?? 0);
export const toQuality = (q: QualityRow): DataQuality => ({
  unmappedChannels: (q.unmapped_channels ?? []).map((x) => ({ key: x.key, items: num(x.items), packages: num(x.packages) })),
  unmappedSkus: (q.unmapped_skus ?? []).map((x) => ({ key: x.key, items: num(x.items), packages: num(x.packages) })),
  excelCodeRows: num(q.excel_code_rows),
  excelCodes: q.excel_codes ?? [],
  missingCreatedRows: num(q.missing_created_rows),
  missingCreatedOrders: q.missing_created_orders ?? [],
  rtsNoTimePackages: num(q.rts_no_time_packages),
  rtsNoTimeKeys: q.rts_no_time_keys ?? [],
});

/** Parity check only: every unit computed by the SQL from rows passed in as `@rows` (read-only). */
export const UNITS_FROM_PARAM_SQL = `
WITH ${baseCtes("UNNEST(@rows)")}
SELECT ${UNIT_COLUMNS}
FROM cpt`;

/** Parity check only: data-quality lists from `@rows`. */
export const QUALITY_FROM_PARAM_SQL = `
WITH ${baseCtes("UNNEST(@rows)")}
SELECT ${QUALITY_COLUMNS}`;

/** Every unit (all dates) — only for writing history when BigQuery is the source; runs in the background. */
const ALL_UNITS_SQL = `
WITH ${BASE_CTES}
SELECT ${UNIT_COLUMNS}
FROM cpt`;

const ORDERS_SQL = `
WITH ${BASE_CTES}
SELECT ${UNIT_COLUMNS}
FROM cpt
WHERE DATE(cpt_at) = @d
   OR (DATE(created_at) = @d AND TIME(created_at) >= TIME '19:00:00')
   OR (DATE(cpt_at) < @d AND stage_rank < ${RTS_RANK})
   -- backlog cleared on the day (row CLEARED): throughput only
   OR (DATE(cpt_at) < @d AND stage_rank >= ${RTS_RANK} AND DATE(rts_proxy_at) = @d)`;

export const META_SQL = `
WITH ${BASE_CTES}
SELECT
  FORMAT_DATETIME('%Y-%m-%d %H:%M', CURRENT_DATETIME('Asia/Kolkata')) AS now_ist,
  (SELECT ${fmt("MAX(upd_at)")} FROM src) AS data_updated_at,
  ARRAY(SELECT DISTINCT FORMAT_DATE('%Y-%m-%d', DATE(cpt_at)) FROM cpt ORDER BY 1 DESC) AS dates,
  ${QUALITY_COLUMNS}`;

/** Cheap check of how fresh the BigQuery table is (scans one column). */
const BQ_FRESHNESS_SQL = `
SELECT FORMAT_DATETIME('%Y-%m-%d %H:%M:%S', MAX(${ts("Updated")})) AS max_updated FROM \`${SOURCE.orders}\``;

const SUBS_SQL = `
WITH ${MASTER_CTES}
SELECT k AS sku, COALESCE(${MASTER_SUBS}) AS sub
FROM UNNEST(@skus) AS k
${masterJoins("k")}`;

export const params = (extra: Record<string, unknown> = {}) => ({
  facility_types: FACILITY_TYPES,
  excluded_channel_descriptions: EXCLUDED_CHANNEL_DESCRIPTIONS,
  excluded_categories: EXCLUDED_CATEGORIES,
  ignored_statuses: IGNORED_ITEM_STATUSES,
  updated_basis_statuses: UPDATED_BASIS_STATUSES,
  ...extra,
});
/** Extra param for queries that include QUALITY_COLUMNS. */
export const qualityParams = { qlimit: QUALITY_LIST_LIMIT };

export function todayIst(): string {
  return new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
}
const nowIstMin = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16).replace("T", " ");

/* ---------- masters for uploaded data (read-only BigQuery) ---------- */

export async function loadMasters(skus: string[]): Promise<Masters> {
  const [subs, chm, fam] = await Promise.all([
    skus.length ? select<{ sku: string; sub: string | null }>(SUBS_SQL, { skus }) : Promise.resolve([]),
    select<{ k: string; unified: string | null; unified2: string | null; descr: string | null }>(CHM_SELECT),
    select<{ k: string; name: string | null; location: string | null; ftype: string | null }>(FAM_SELECT),
  ]);
  return {
    subBySku: new Map(subs.filter((r) => r.sub).map((r) => [r.sku, r.sub as string])),
    channels: new Map(chm.map((r) => [r.k, r])),
    facilities: new Map(fam.map((r) => [r.k, r])),
  };
}

/** Parsed + computed upload, kept until a newer upload appears (masters refreshed hourly). */
let uploadState: { stamp: string; at: number; computed: Computed } | null = null;

async function computedUpload(info: UploadInfo): Promise<Computed> {
  if (uploadState?.stamp === info.stamp && Date.now() - uploadState.at < 60 * 60000) return uploadState.computed;
  const snap: Snapshot | null = await readSnapshot(info.stamp);
  if (!snap) throw new Error("Upload file missing");
  const skuIdx = snap.cols.indexOf("Item_SKU_Code");
  const skus = [...new Set(snap.rows.map((r) => r[skuIdx]).filter((s): s is string => !!s))];
  const computed = computeUnits(snap, await loadMasters(skus));
  uploadState = { stamp: info.stamp, at: Date.now(), computed };
  return computed;
}

/* ---------- payload ---------- */

const cache = new Map<string, { at: number; payload: SlaWire }>();
export function clearSlaCache() {
  cache.clear();
}

async function fromBigQuery(date: string): Promise<Omit<SlaWire, "source">> {
  const [[meta], raw] = await Promise.all([
    select<{ now_ist: string; data_updated_at: string | null; dates: string[] } & QualityRow>(META_SQL, params(qualityParams)),
    select<RawOrder>(ORDERS_SQL, params({ d: date })),
  ]);
  const nowMin = toMin(meta.now_ist);
  const dataMin = meta.data_updated_at ? toMin(meta.data_updated_at) : nowMin;
  return {
    date,
    nowIst: meta.now_ist,
    dataUpdatedAt: meta.data_updated_at,
    availableDates: meta.dates,
    quality: toQuality(meta),
    fetchedAt: new Date().toISOString(),
    rows: raw.map((o) => classify(o, date, nowMin, dataMin)),
  };
}

async function fromUpload(info: UploadInfo, date: string): Promise<Omit<SlaWire, "source">> {
  const c = await computedUpload(info);
  const nowIst = nowIstMin();
  const nowMin = toMin(nowIst);
  const dataMin = c.dataUpdatedAt ? toMin(c.dataUpdatedAt) : nowMin;
  return {
    date,
    nowIst,
    dataUpdatedAt: c.dataUpdatedAt,
    availableDates: c.dates,
    quality: c.quality,
    fetchedAt: new Date().toISOString(),
    rows: unitsForDate(c.units, date).map((o) => classify(o, date, nowMin, dataMin)),
  };
}

/** Thrown when orders are upload-only and nothing has been uploaded yet. */
export class NoUploadError extends Error {
  constructor() {
    super("No data uploaded yet. Upload a Unicommerce Sale Orders export on the Upload data page.");
  }
}

/**
 * Orders come from the latest dashboard upload (Supabase). Only when BIGQUERY_ORDERS is on does
 * it compare with the SharePoint → BigQuery table and use whichever is newer (ties → upload).
 */
export async function getSla(date: string, force = false): Promise<SlaWire> {
  // The latest upload id is part of the cache key, so every server instance (Vercel runs
  // several) picks up a new upload within ~30 s (latestUpload's own cache), not 15 min.
  const upload = await latestUpload().catch((e) => {
    console.error("Upload store unavailable", e);
    return null;
  });
  const key = `${date}|${upload?.stamp ?? "-"}`;
  const hit = cache.get(key);
  const ttl = (force ? 1 : REFRESH_MINUTES) * 60000; // forced refresh still capped at 1/min
  if (hit && Date.now() - hit.at < ttl) {
    // Also on a cache hit, so history is saved as soon as it's available (a no-op once saved).
    if (upload && hit.payload.source.kind === "upload") {
      const asOf = hit.payload.dataUpdatedAt;
      after(() => captureHistory(`upload:${upload.stamp}`, async () => (await computedUpload(upload)).units, asOf));
    }
    return hit.payload;
  }

  if (!BIGQUERY_ORDERS && !upload) throw new NoUploadError();
  const bq = !BIGQUERY_ORDERS
    ? null
    : await select<{ max_updated: string | null }>(BQ_FRESHNESS_SQL)
        .then((r) => r[0]?.max_updated ?? null)
        .catch((e) => {
          console.error("BigQuery freshness check failed", e);
          return null;
        });

  // Compared to the minute: exports saved via Excel often drop seconds. Ties go to the upload.
  const useUpload = !BIGQUERY_ORDERS || (!!upload && (!bq || (upload.maxUpdated ?? "").slice(0, 16) >= bq.slice(0, 16)));
  let source: DataSource;
  let body: Omit<SlaWire, "source">;
  if (useUpload && upload) {
    body = await fromUpload(upload, date);
    source = { kind: "upload", label: upload.fileName, uploadedAt: upload.uploadedAt, stamp: upload.stamp };
    // History: after the response is sent, from the already-computed units (no extra work on the request).
    after(() => captureHistory(`upload:${upload.stamp}`, async () => (await computedUpload(upload)).units, body.dataUpdatedAt));
  } else {
    body = await fromBigQuery(date);
    source = { kind: "bigquery", label: "SharePoint → BigQuery" };
    const asOf = body.dataUpdatedAt;
    after(() => captureHistory(`bq:${asOf}`, () => select<RawOrder>(ALL_UNITS_SQL, params()), asOf));
  }
  const payload: SlaWire = { ...body, source };
  if (cache.size > 50) cache.clear();
  cache.set(key, { at: Date.now(), payload });
  return payload;
}
