/**
 * Business rules for the CPT / SLA dashboard. Edit here — nothing else needs to change.
 * All times are IST (the Unicommerce export is already in IST).
 */

export const SOURCE = {
  // Unicommerce sale-order export uploaded via SharePoint (same 138-column layout as the older
  // `..._Unicommerce_Sales_Order` table, which stopped receiving uploads on 26 Nov 2026).
  orders:
    "frido-429506.sharepoint_to_gcp.Sharepoint_To_GCP__Unicommerce_Manual_Uploads__Uniware_Export_Mannual",
  // Sub-category lookup by SKU, first non-empty wins. `latestBy` = take the most recent
  // non-empty value when a master keeps history (V2 has many snapshots per SKU).
  itemMasters: [
    { table: "frido-429506.manual_uploads_datateam.frido_item_master", sku: "Product_Code", sub: "Sub_category" },
    { table: "frido-429506.production.Unicommerce_Item_Master", sku: "ProductCode", sub: "Sub_category" },
    {
      table: "frido-429506.Frido_BigQuery.Frido_Unicommerce_V2_Item_Master",
      sku: "ProductCode",
      sub: "Sub_category",
      latestBy: "Updated",
    },
  ] as { table: string; sku: string; sub: string; latestBy?: string }[],
  // Channel master: uniware_channels → unified_channel / unified_channel2 / channel_description
  channelMaster: "frido-429506.inventory_sales_allocation.uc_channel_desc",
  // Facility master: Facility → Facility2 (display name) / Location / FacilityType / status
  facilityMaster: "frido-429506.inventory_sales_allocation.facility_master",
  location: "asia-south1",
} as const;

/** Facility types (facility_master.FacilityType) in scope — warehouses only. */
export const FACILITY_TYPES = ["Regular"];

/** Channels whose channel_description is one of these are excluded entirely. */
export const EXCLUDED_CHANNEL_DESCRIPTIONS = ["Ignore"];

/**
 * Channel group from the channel master (computed in SQL):
 *   B2C Order + Shopify → D2C · other B2C Order → MP · Purchase Order · B2B Order → B2B
 *   Stock transfer / Custom as-is · channel missing from the master → Unmapped
 */
export const CHANNEL_GROUP_ORDER = ["D2C", "MP", "Purchase Order", "B2B", "Stock transfer", "Custom", "Unmapped"];

/** Categories excluded entirely (compared after trimming spaces). */
export const EXCLUDED_CATEGORIES = ["sample", "RAW", "Packaging", "Default"];

/** Item statuses excluded from the data entirely. */
export const IGNORED_ITEM_STATUSES = ["CANCELLED", "ALTERNATE_ACCEPTED", "ALTERNATE_SUGGESTED"];

/**
 * Unit of measure = Shipping_Package_Code. Items with a BLANK package code and one of these
 * statuses are grouped per order and use the item's `Updated` time (instead of Order_Created)
 * to pick their CPT window.
 */
export const UPDATED_BASIS_STATUSES = ["UNFULFILLABLE", "FULFILLABLE", "CREATED"];

/**
 * Order processing chain, lowest → highest. An order's stage is the LOWEST stage
 * among its active items. Stage >= RTS_RANK means the order met "ready to ship".
 */
export const STAGES = [
  "Unfulfillable",
  "Created",
  "Picking",
  "Picked",
  "Packed (non-serv)",
  "RTS",
  "Manifested",
  "Dispatched",
] as const;
export type Stage = (typeof STAGES)[number];
export const RTS_RANK = 5;

/**
 * CPT windows by reference time of day (IST). At/after 19:00 rolls to next day 15:00.
 * `start` / `startDayOffset` = when the window opens (display only, e.g. "Not started in data").
 */
export const CPT_SLOTS = [
  { key: "CPT15", label: "CPT 15:00", window: "19:00 (prev day) – 12:00", cptTime: "15:00", start: "19:00", startDayOffset: -1 },
  { key: "CPT18", label: "CPT 18:00", window: "12:00 – 15:00", cptTime: "18:00", start: "12:00", startDayOffset: 0 },
  { key: "CPT22", label: "CPT 22:00", window: "15:00 – 19:00", cptTime: "22:00", start: "15:00", startDayOffset: 0 },
] as const;
/** The "Under future TAT" window opens at this time on the selected date. */
export const FUTURE_TAT_FROM = "19:00";

/** An open order whose CPT is this close is flagged "At risk". */
export const AT_RISK_MINUTES = 60;

/**
 * Orders come only from dashboard uploads. When false, the SharePoint → BigQuery orders table
 * is never queried (no freshness check, no history read); BigQuery is still used for the
 * item / channel / facility masters. Set true to bring back "whichever source is newer".
 */
export const BIGQUERY_ORDERS = false;

/** Server cache + client auto-refresh interval. */
export const REFRESH_MINUTES = 15;

/** Open dashboards ask "is there a newer upload?" this often (a tiny request) and reload if so. */
export const VERSION_POLL_SECONDS = 60;

/** Freshness banner turns red (and louder) when the data is older than this. Yellow from STALE_MINUTES. */
export const STALE_CRIT_MINUTES = 60;

/** TV / floor mode (?tv=1): how often the wall screen reloads its data. */
export const TV_REFRESH_MINUTES = 5;

/** Details table: rows rendered per screen are virtualised; on phones it shows cards, this many at a time. */
export const CARD_PAGE = 100;

/** Shift handover print: how many rows each list shows. */
export const HANDOVER_LIMITS = { groups: 6, stuck: 15, skus: 10 };

/**
 * Slack alerts (only when ALERTS_ENABLED=true and SLACK_WEBHOOK_URL is set). Checked every 15 min.
 * Each alert is posted once: per CPT window for "miss" and "breach", per data time for "stale".
 */
export const ALERT_RULES = {
  /** Next CPT today: alert when the summed per-facility projected miss is at least this many packages. */
  projectedMissMin: 25,
  /** Alert when the data is older than this (minutes). */
  staleMinutes: 45,
  /** A CPT window that has closed (per the data) with at least this many breached + late RTS packages. */
  newBreachesMin: 1,
  /** Only alert between these IST times (no stale-data alerts overnight). */
  activeFrom: "09:00",
  activeTo: "23:00",
  /** Facilities listed per alert message. */
  topFacilities: 5,
};

/** Trends page: default number of days shown; "target" line on the SLA charts = SLA_TARGET_PCT. */
export const TREND_DAYS = 30;

/** Freshness banner shows when viewing today and the data is older than this. */
export const STALE_MINUTES = 30;

/** SLA % colours: ≥ target green, ≥ warn amber, below red. */
export const SLA_TARGET_PCT = 95;
export const SLA_WARN_PCT = 85;

/**
 * "Projected to miss" for the next CPT:
 *   current rate  = packages that reached RTS (by RTS time) in the last PROJECTION_WINDOW_MINUTES of data, per hour
 *   required rate = pending ÷ hours left to CPT
 *   Will miss when required > current; Tight when required ≥ PROJECTION_TIGHT_RATIO × current.
 */
export const PROJECTION_WINDOW_MINUTES = 60;
export const PROJECTION_TIGHT_RATIO = 0.8;

/**
 * "Stuck": a package not yet RTS whose lowest-stage item hasn't been updated for at least this many
 * hours, by stage rank (1 Created, 2 Picking, 3 Picked, 4 Packed). Measured up to "data last updated".
 */
export const STUCK_HOURS: Record<number, number> = { 1: 4, 2: 2, 3: 2, 4: 1 };

/** Backlog ageing buckets by CPT date: D-1, D-2, D-3, then everything older in "D-4+". */
export const BACKLOG_AGE_BUCKETS = 4;

/** Breached chart / SKU shortage panel: rows shown before "Other" / "Show all". */
export const TOP_N = 12;

/** Data-quality panel: max entries returned per list (counts are always complete). */
export const QUALITY_LIST_LIMIT = 500;
