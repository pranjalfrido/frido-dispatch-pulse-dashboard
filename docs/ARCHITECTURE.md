# Architecture: Frido Dispatch Pulse

Next.js 16 (App Router) + TypeScript, deployed on Vercel. The business rules live in [README.md](../README.md) §1–§2, and their values in `lib/config.ts`.

## Data flow

```
                        ┌──────────────── Upload path (fast) ────────────────┐
Unicommerce export ──► /upload page (browser)                                │
 (CSV / XLSX)            lib/ingest.ts: map headers → keep 17 cols →         │
                         normalise dates → gzip JSON "Snapshot"              │
                         ├─ POST /api/upload {sign}   → password check,      │
                         │                             signed upload URL     │
                         ├─ PUT  → Supabase Storage  snapshots/<stamp>.json.gz
                         └─ POST /api/upload {commit} → meta/<stamp>.json,   │
                                                       prune to last 10      │
                        └────────────────────────────────────────────────────┘
Unicommerce export ──► SharePoint folder ──► BigQuery table (slow sync)

GET /api/sla?date=YYYY-MM-DD[&refresh=1]          app/api/sla/route.ts
  └─ lib/sla.ts getSla(date)
       1. latestUpload()                lib/store.ts      (newest meta file)
       2. BIGQUERY_ORDERS = false (current): upload only; no upload → 404 "No data uploaded yet"
          (when true: BQ freshness MAX(Updated), pick the newer source, a tie goes to the upload)
       3. source
          ├─ upload:   readSnapshot → loadMasters(skus) [BigQuery: item, channel, facility masters]
          │            → lib/engine.ts computeUnits → unitsForDate
          └─ BigQuery: ORDERS_SQL + META_SQL (same rules in SQL; masters joined in SQL)
       4. lib/classify.ts per unit: matrix row (CPT15/18/22/BACKLOG/FUTURE) + SLA state
       5. columnar SlaWire {source, date, nowIst, dataUpdatedAt, availableDates, rows[][]}
  └─ components/Dashboard.tsx
       decode rows → OrderRow[]; filters / KPIs / matrix / bar chart / table (useMemo);
       auto-refresh every 15 min; "Refresh" forces a reload (server allows at most 1 per minute);
       polls GET /api/version every 60 s and reloads when the upload stamp changes;
       then GET /api/history (7-day sparklines + "vs yesterday"), loaded after the main data

After the response (next/server after(), never blocking a request):
  • upload commit       → getSla(today) pre-warms the cache
  • getSla, new source  → lib/history.ts captureHistory(sourceKey)
       loads all units (upload: cached computeUnits; BigQuery: ALL_UNITS_SQL, SELECT-only)
       → lib/historyCalc.ts summarizeForHistory → Supabase rpc sla_capture(...)
         sla_daily_snapshot (closed windows, newest data_as_of wins), sla_kpi_snapshot, sla_capture_log

GET /trends → components/Trends.tsx → GET /api/trends?days=N → rpc sla_daily_series

Dashboard view state ⇄ URL query (lib/urlState.ts, history.replaceState); "Copy link" pins the date.
Saved views: components/SavedViews.tsx → /api/views (GET/POST/DELETE) → table saved_views, owner = browser id.
Handover: components/Handover.tsx, hidden on screen, shown by @media print (window.print()).

Scheduler (Vercel Cron / external) every 15 min, Bearer CRON_SECRET
  → GET /api/cron/alerts → getSla(today) → lib/wire.ts decode → lib/alerts.ts evaluateAlerts
  → skip keys in alert_log → POST Slack webhook → record key in alert_log
```

**Parity guarantee:** `lib/engine.ts` (TypeScript) and the SQL in `lib/sla.ts` implement the same rules, and `lib/classify.ts` is shared by both. `npm run parity -- <export>` runs one file through both and compares every package.

## Main types

| Type | File | What it is |
|---|---|---|
| `Snapshot` / `SnapshotMeta` | `lib/ingest.ts` | Uploaded data: `cols` (17 `UPLOAD_COLS`) + `rows` of strings, times as `YYYY-MM-DD HH:MM:SS` IST |
| `Masters` | `lib/engine.ts` | SKU → sub-category, channel master, facility master (always from BigQuery) |
| `RawOrder` | `lib/engine.ts` | One package unit before classification (same shape as the SQL output) |
| `SlaState`, `RowKey` | `lib/types.ts` | Met / Late RTS / Breached / Unverified / At risk / Open / Unfulfillable; CPT15/18/22/BACKLOG/FUTURE |
| `SlaWire` + `WIRE_COLS` | `lib/types.ts` | API response; rows are arrays ordered by `WIRE_COLS` to stay under Vercel's ~4.5 MB limit |
| `OrderRow` | `lib/types.ts` | Decoded row the UI works with (wire row + derived stage label) |
| `DataSource`, `UploadInfo` | `lib/types.ts`, `lib/store.ts` | Which source served the data; upload summary |

## Caching

| Layer | Where | Key | Lifetime / invalidation |
|---|---|---|---|
| API payload | `lib/sla.ts` `cache` (in-memory, per server instance) | `date + latest upload stamp` | 15 min; `?refresh=1` → 1 min; a new upload changes the key |
| Latest upload lookup | `lib/store.ts` `latestCache` | none | 30 s; cleared on commit (same instance only) |
| Parsed upload + computed units | `lib/sla.ts` `uploadState` | upload stamp | until a newer upload, or 60 min (re-reads masters) |
| BigQuery query cache | BigQuery (`useQueryCache`) | query text + params | BigQuery's own (about 24 h, dropped when the table changes) |
| History / trends API | `app/api/history`, `app/api/trends` | URL | `Cache-Control` 60 s |
| History availability | `lib/history.ts` `status` | none | re-checked every 60 s while not set up / erroring |
| Captured sources | `lib/history.ts` in-memory set + `sla_capture_log` table | source key (`upload:<stamp>` / `bq:<data time>`) | once per source |
| Client | `components/Dashboard.tsx` | none | re-fetches every 15 min (`REFRESH_MINUTES`); checks `/api/version` every 60 s (`VERSION_POLL_SECONDS`) |

Each Vercel instance keeps its own memory cache, so a cold start rebuilds it (about 3–4 s on the upload path, about 7 s on BigQuery).

## Where things live

| Concern | File |
|---|---|
| Rules and thresholds | `lib/config.ts` |
| SQL path / API orchestration / masters loading | `lib/sla.ts` |
| TypeScript rules (upload path) | `lib/engine.ts` |
| Row → matrix row + SLA state (shared) | `lib/classify.ts` |
| File parsing and checks (browser and Node) | `lib/ingest.ts` |
| Upload storage (Supabase, or local `.uploads/` in dev), password | `lib/store.ts`, `app/api/upload/**` |
| BigQuery client, SELECT-only guard | `lib/bq.ts` |
| UI | `components/Dashboard.tsx`, `components/MultiSelect.tsx`, `components/Uploader.tsx` |
| Tests / parity | `tests/engine.test.ts` (`npm test`), `scripts/parity.ts` (`npm run parity`) |

## External services

| Service | Use | Credentials |
|---|---|---|
| BigQuery `frido-429506` (asia-south1) | Orders table and masters, read-only | `GCP_SA_KEY_FILE` / `GCP_SA_KEY_JSON` |
| Supabase Storage (bucket `pendency-uploads`, private) | Uploaded snapshots | `SUPABASE_URL` + `SUPABASE_SERVICE_ROLE_KEY` |
| Supabase Postgres (tables `sla_daily_snapshot`, `sla_kpi_snapshot`, `sla_capture_log`; RLS on, functions granted to service_role only) | SLA history; schema in `supabase/migrations/` (run by hand in the SQL Editor) | same secret key |
| Upload page | Shared password | `UPLOAD_PASSWORD` |
| Supabase Postgres (`saved_views`, `alert_log`) | Saved views; alerts already sent | same secret key |
| Slack incoming webhook (optional) | Alerts | `SLACK_WEBHOOK_URL`, `ALERTS_ENABLED`, `CRON_SECRET` |
