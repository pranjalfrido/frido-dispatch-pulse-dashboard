/**
 * CLEARED = backlog package (CPT on an earlier date) that reached RTS on the selected date. Not shown
 * in the matrix or KPIs (the backlog is "still not RTS"); used only for throughput: the RTS rate in
 * the projections and the hourly flow chart. Sent with the filter fields only, to keep the payload small.
 */
export type RowKey = "BACKLOG" | "CPT15" | "CPT18" | "CPT22" | "FUTURE" | "CLEARED";

/**
 * Breached    – not RTS and CPT passed before the last data upload (confirmed in data)
 * Unverified  – not RTS in the last upload, CPT passed AFTER that upload (needs fresh data)
 * Late RTS    – reached RTS, but after its CPT
 */
export type SlaState = "Met" | "Late RTS" | "Breached" | "Unverified" | "At risk" | "Open" | "Unfulfillable";

/** One row = one shipping package (items without a package are grouped per order). */
export interface OrderRow {
  code: string; // unit key: package code, or "<order> · no package"
  pkgCode: string | null;
  orderCode: string; // Sale_Order_Code(s)
  displayCode: string;
  orderCreatedAt: string | null;
  basis: "Order created" | "Item updated"; // which time picked the CPT window
  channel: string; // unified channel from the channel master (e.g. Amazon)
  channelRaw: string; // Unicommerce Channel_Name (e.g. AMAZON_FLEX_API_XKZF)
  group: string; // D2C / MP / Purchase Order / B2B / Stock transfer / Custom / Unmapped
  facility: string; // facility master display name (Facility2)
  facilityCode: string; // Unicommerce Facility
  location: string; // facility master Location (PNQ, GGN, …)
  categories: string[];
  subCategories: string[];
  skus: string;
  items: number;
  createdAt: string; // CPT reference time "YYYY-MM-DD HH:MM" IST
  cptAt: string;
  rtsAt: string | null; // proxy: invoice created (else dispatch) once the order reached RTS
  fulfillmentTat: string | null;
  stage: string;
  stageRank: number;
  stageUpdatedAt: string | null; // latest Updated among the package's lowest-stage items ("time in stage" starts here)
  blocked: [sku: string, subCategory: string][] | null; // SKUs of the UNFULFILLABLE items (stage 0 only)
  statuses: string; // Unicommerce item / package statuses
  courier: string;
  row: RowKey;
  state: SlaState;
  minsLate: number | null; // minutes past CPT (to now for open orders, to RTS for late RTS)
}

/** Columnar wire format keeps the payload small (Vercel caps responses at ~4.5 MB). */
export const WIRE_COLS = [
  "code",
  "pkgCode",
  "orderCode",
  "displayCode",
  "orderCreatedAt",
  "basis",
  "channel",
  "channelRaw",
  "group",
  "facility",
  "facilityCode",
  "location",
  "categories",
  "subCategories",
  "skus",
  "items",
  "createdAt",
  "cptAt",
  "rtsAt",
  "fulfillmentTat",
  "stageRank",
  "stageUpdatedAt",
  "blocked",
  "statuses",
  "courier",
  "row",
  "state",
  "minsLate",
] as const;

/** Where the numbers came from: a dashboard upload (Supabase) or the SharePoint → BigQuery table. */
export interface DataSource {
  kind: "upload" | "bigquery";
  label: string; // file name, or "SharePoint → BigQuery"
  uploadedAt?: string; // ISO, uploads only
  stamp?: string; // upload id, uploads only — open dashboards compare it to /api/version to auto-reload
}

/** One flagged key (channel / SKU) with how many in-scope items and packages it affects. */
export interface QualityItem {
  key: string;
  items: number;
  packages: number;
}

/**
 * Data-quality issues across the whole dataset (not filtered by date or the page filters).
 * Lists are capped at QUALITY_LIST_LIMIT; counts are complete.
 */
export interface DataQuality {
  unmappedChannels: QualityItem[]; // in-scope items whose channel isn't in uc_channel_desc (group "Unmapped")
  unmappedSkus: QualityItem[]; // in-scope items with no sub-category in any master or the row
  excelCodeRows: number; // rows whose order / item code looks like 1.9E+13 (file saved in Excel)
  excelCodes: string[];
  missingCreatedRows: number; // in-scope items with no Order_Created
  missingCreatedOrders: string[];
  rtsNoTimePackages: number; // packages at RTS or later with no invoice/dispatch time (counted as Met)
  rtsNoTimeKeys: string[];
}

export interface SlaWire {
  source: DataSource;
  quality: DataQuality;
  date: string; // selected CPT date
  nowIst: string;
  dataUpdatedAt: string | null;
  availableDates: string[];
  fetchedAt: string;
  rows: unknown[][]; // ordered as WIRE_COLS
}

export interface SlaPayload extends Omit<SlaWire, "rows"> {
  orders: OrderRow[];
}
