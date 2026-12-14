# Frido Dispatch Pulse

This dashboard tracks whether warehouse orders are **made ready to ship (RTS) before their courier cut-off time (CPT)**. It shows, at any moment:

- how many shipping packages are due in today's CPT windows, and how many made it in time
- which packages have **breached** their CPT, are **at risk**, or are **unfulfillable**
- where the pendency sits in the processing chain (created → picking → packed → RTS → dispatched)
- the old backlog carried forward from earlier days, and tonight's orders that roll to tomorrow
- every package behind each number, with search and CSV export

The data comes from Unicommerce sale-order exports. Every view can be filtered by D2C/MP, channel, location, facility, category and sub-category.

---

## 1. Key terms

| Term | Meaning |
|---|---|
| **Package (unit)** | Everything is counted per **shipping package** (`Shipping_Package_Code`), not per order or item. Items with no package code yet are grouped into one unit per order and shown as `<order> · no package`. |
| **Stage** | Where a package is in the processing chain (see §1.1). A package's stage is the **lowest** stage among its items, so it counts as RTS only when all its items are. |
| **CPT** | The cut-off time by which a package must be RTS. It depends on when the package came in (see §1.2). |
| **CPT reference time** | The time used to pick the CPT window: normally **`Order_Created`**. For items with **no package yet** whose status is **UNFULFILLABLE, FULFILLABLE or CREATED**, it is the item's **`Updated`** time. The table's "CPT ref. time · basis" column shows which one was used. |
| **RTS time** | Unicommerce has no separate "RTS at" timestamp, so the RTS time is taken as **`Invoice_Created`**, or **`Dispatch_Date`** when there's no invoice time. |
| **Data last updated** | The newest `Updated` time in the data. This is when the export was taken, not when it was uploaded. |

### 1.1 Processing stages (lowest → highest)

| # | Stage | Unicommerce status that maps to it |
|---|---|---|
| 0 | Unfulfillable | item status `UNFULFILLABLE` |
| 1 | Created | anything not matched below (e.g. `CREATED`, `FULFILLABLE`, no package yet) |
| 2 | Picking | package status `PICKING` |
| 3 | Picked | package status `PICKED` |
| 4 | Packed (non-serv) | package status `PACKED`, or `LOCATION_NOT_SERVICEABLE` on the item or package |
| 5 | **RTS** | package status `READY_TO_SHIP` |
| 6 | Manifested | item or package status `MANIFESTED` |
| 7 | Dispatched | item `DISPATCHED`/`DELIVERED`, or package `DISPATCHED`/`SHIPPED`/`DELIVERED`/`RETURN_EXPECTED`/`RETURNED` |

Stages 5–7 count as **"SLA stage reached"**. The checks run top-down (Unfulfillable first, then Packed (non-serv), Dispatched, Manifested, RTS, Packed, Picked, Picking), and the first match wins.

### 1.2 CPT windows (IST)

| CPT reference time | CPT | Matrix row |
|---|---|---|
| 19:00 (previous day) → 12:00 | **15:00** same day | CPT 15:00 |
| 12:00 → 15:00 | **18:00** same day | CPT 18:00 |
| 15:00 → 19:00 | **22:00** same day | CPT 22:00 |
| after 19:00 | **15:00 next day** | Under future TAT |

Sundays and holidays follow the same windows.

### 1.3 SLA status of a package

Each package gets exactly one status. The rules are checked in this order:

| Status | Rule |
|---|---|
| **Met** | Reached RTS or later, and its RTS time is **on or before** the CPT. |
| **Late RTS** | Reached RTS or later, but its RTS time is **after** the CPT. |
| **Unfulfillable** | Stage is Unfulfillable (no inventory allocated), whatever the CPT. |
| **Breached** | Not RTS, and the CPT passed **before** the data was last updated, so the data confirms it missed. |
| **Unverified** | Not RTS in the data, but the CPT passed **after** the data was last updated. It may have been made RTS since; a fresh upload will settle it. |
| **At risk** | Not RTS, and the CPT is **60 minutes or less** away. |
| **Open** | Not RTS, and the CPT is more than 60 minutes away. |

"**Late by**" is the minutes past CPT: until now for open packages, until the RTS time for Late RTS packages.

---

## 2. Which packages are in scope

- **Facilities:** only facilities whose `FacilityType` is **Regular** (warehouses) in `inventory_sales_allocation.facility_master`. Dark stores, Frido stores, FBA and internal stores are left out. Facilities are shown by their `Facility2` name and `Location`.
- **Channels:** mapped through `inventory_sales_allocation.uc_channel_desc`. The displayed channel is `unified_channel2` (e.g. Amazon). The **channel group** (the "D2C / MP" filter) comes from `channel_description`:
  - B2C Order + Shopify → **D2C**
  - any other B2C Order → **MP**
  - B2B Order → **B2B**
  - Purchase Order, Stock transfer and Custom keep their own names
  - channels missing from the table → **Unmapped**
  - channels marked **Ignore** are left out entirely
- **Item statuses left out:** `CANCELLED`, `ALTERNATE_ACCEPTED`, `ALTERNATE_SUGGESTED`. `LOCATION_NOT_SERVICEABLE` is kept.
- **Categories left out:** sample, RAW, Packaging, Default.
- **Sub-category** is looked up by SKU, taking the first non-empty value from:
  1. `manual_uploads_datateam.frido_item_master`
  2. `production.Unicommerce_Item_Master`
  3. `Frido_BigQuery.Frido_Unicommerce_V2_Item_Master` (latest value)
  4. the export row's own value

  If none has a value, it shows **Unmapped**.
- **Duplicates:** when the same item appears more than once **in the same order** (same `Sale_Order_Code` + `Sale_Order_Item_Code`), the row with the latest `Updated` time is used. Item codes alone are *not* unique: B2B orders reuse codes such as `FR-TNP-CB1-0` across different orders, and those are separate items.

---

## 3. What each part of the dashboard shows

**Page order, top to bottom:** header and freshness banner → filters → KPI tiles → pendency matrix → Next CPT strip → facility heatmap | breached chart (side by side) → stuck packages | unfulfillable SKUs (side by side) → hourly flow → package details. On phones the side-by-side panels stack.

**Status is never colour alone:** red cells and tiles also carry ✕, amber ⚠, unverified ?, good ✓, so the page reads the same for colour-blind users and in black-and-white print.

### 3.1 CPT date and filters

- **CPT date:** the day being viewed. It defaults to today (IST). The list offers every day that has a CPT in the data.
- **Filters** (D2C / MP, Channel, Location, Facility, Category, Sub-category):
  - Each is a multi-select with search. Nothing selected means *All*.
  - Filters narrow each other: D2C/MP narrows Channel, Location narrows Facility, and Category narrows Sub-category.
  - **Clear all** resets every filter.
  - Every KPI, chart and table below follows the filters.

For the selected date, the dashboard shows:

| Row | Packages included |
|---|---|
| CPT 15:00 / 18:00 / 22:00 | packages whose CPT falls on that date |
| **Under future TAT** | packages whose reference time is on that date at or after 19:00 (their CPT is 15:00 the next day) |
| **Carry-forward backlog** | packages whose CPT was on an **earlier** date and that are **still not RTS** |

Backlog packages that reached RTS **on the selected date** ("cleared today") are also loaded. They are not shown in the matrix or KPIs (the backlog means "still not RTS") and only count as RTS work in the projections and the hourly flow chart (§3.2a, §3.4b).

### 3.2a "Next CPT" strip (top of the page, today only)

For the next CPT that hasn't passed yet, one row per **facility** with something pending:

| Column | How it's calculated |
|---|---|
| Pending | packages in that CPT row, not RTS, excluding Unfulfillable |
| Current rate | packages (any row, incl. backlog cleared today) whose RTS time is in the last 60 min of data, per hour |
| Needed rate | pending ÷ hours left; hours left = CPT − data last updated |
| Projected miss | max(0, pending − current rate × hours left) |
| Status | *Will miss* when needed > current; *Tight* when needed ≥ 80% of current; else *On track* |

Rows are sorted by projected miss. **The header total is the sum of the facilities' misses**, not one calculation over all facilities pooled: spare speed at one warehouse can't pack another warehouse's orders, so pooling hides shortfalls. The strip ignores the Facility filter (so you can always see every site); clicking a row sets the Facility filter to it, and clicking again clears it.

### 3.2 KPI tiles

Every tile has an **ⓘ**. Hover it to see the formula filled in with the live numbers.

| KPI | How it's calculated | Click |
|---|---|---|
| **Packages in today's CPTs** | Packages in the CPT 15:00 + 18:00 + 22:00 rows. The sub-line shows how many are **Met**. | All packages |
| **Today's CPTs on track** | **Met ÷ (Met + Late RTS + Breached)** for the packages in today's CPT rows. Open, At-risk, Unverified and Unfulfillable packages are left out because their outcome isn't known yet. The sub-line shows how many are resolved. Before any CPT has closed it shows **"—"**, not 100%. Green ≥ 95%, amber ≥ 85%, red below 85%. | none |
| **Overall SLA incl. backlog** | Same formula, but the backlog's Breached and Late RTS are added to the bottom of the fraction. This answers "how are we really doing", because backlog breaches never show up in today's figure. | none |
| **Breached** | **Breached + Late RTS** across every row on the page, backlog included. Sub-line: "*X* still pending · *Y* late RTS". | Breached list |
| **Unverified** | Packages with status Unverified. Shown only when there are any, which happens when the data is older than the CPTs that have passed. | Unverified list |
| **At risk** | Not RTS, with CPT within 60 minutes. Only meaningful when viewing today. | At-risk list |
| **Projected to miss** | For the next CPT today: the sum of the per-facility projected misses (see below and §3.2a), within all filters. Sub-line: how many facilities will miss. Green = On track, amber = Tight (some facility), red = Will miss (some facility). | That CPT row |
| **Carry-forward backlog** | Packages in the backlog row (earlier CPTs, still not RTS). Sub-line: "= *B* breached + *U* unfulfillable (+ *V* unverified)". Unfulfillable is checked first, so those packages aren't in the Breached tile. A mini-bar shows the backlog by age of CPT (D-1, D-2, D-3, D-4+; darker = older). | Backlog row |
| **Current unfulfillable** | Packages with status Unfulfillable, any row. | Unfulfillable list |
| **Under future TAT** | Packages in the future-TAT row (in after 19:00, due 15:00 tomorrow). | Future row |

**Projected to miss**, for the next CPT that hasn't passed yet (today only):

- **pending** = packages in that CPT row, not RTS yet, excluding Unfulfillable
- **current rate** = packages whose RTS time is in the last 60 minutes of data, per hour
- **hours left** = CPT − *data last updated*. Pending and rate are as of the data time, so the clock starts there too. Counting from "now" would ignore work done since the last upload.
- **projected miss** = max(0, pending − rate × hours left), worked out **per facility** and then added up (§3.2a)
- **status:** *Will miss* when the required rate (pending ÷ hours left) is above the current rate. *Tight* when it is at least 80% of the current rate. Otherwise *On track*.

The 60 min window, the 80% ratio and the 95% / 85% colour bands are set in `lib/config.ts`.

**Sparkline and "vs yesterday"** (when history is set up, §3.7). Six tiles also show:
- **Packages in today's CPTs, Today's on track, Overall, Breached, Carry-forward backlog and Current unfulfillable** each get a small line: the value at the end of each of the last 7 days, plus today's live value (hollow dot). A gap means no capture for that day.
- **"vs yesterday"**: the change against the most recent capture taken yesterday at or before the same time of day as *data last updated*. ▲/▼ is green when the change is good (e.g. on-track up, breached down), red when bad.
- Both follow the D2C/MP, Channel, Location, Facility and Category filters. They're hidden when the **Sub-category** filter is on (history isn't stored by sub-category), and "vs yesterday" only shows once there is a capture from yesterday.
- They load after the main numbers, so they never slow the page.

### 3.3 Pendency matrix: "Pendency by CPT window × status"

- **Rows** are the five rows from §3.1; **columns** are the eight stages from §1.1.
- **Each cell** is the number of packages in that row whose current stage is that column.
- **Total** is the number of packages in the row. **Breached** is Breached + Late RTS in the row.
- **Under each row's name** is its time window plus either "due in …" or "CPT passed". "(after last upload)" is added when the data can't confirm the breach yet.
- **Cell colours** (only for stages below RTS):
  - 🟥 **Red, breached:** the CPT passed before the data was last updated.
  - 🟧 **Orange, unverified:** the CPT passed after the data was last updated.
  - 🟨 **Amber, at risk:** the CPT is 60 minutes or less away.
  - Grey ✓ columns (RTS, Manifested, Dispatched) show where the SLA stage was reached.
- **"Not started in data":** a CPT row whose order window opens after the data was last updated (e.g. CPT 18:00's window opens at 12:00 but the data stops at 11:10) is empty because the data can't have it yet. The row shows this note and "—" instead of a misleading row of zeros.
- **Hover a Breached total** to see how many are still pending and how many are Late RTS.
- **Backlog ageing:** the ▸ on the backlog row opens sub-rows **D-1, D-2, D-3, D-4+** (days between the package's CPT date and the selected date; D-4+ = 4 days or more), each with the same stage columns. Closed by default.
- **⏱ Stuck:** a small ⏱ count in a cell = packages in that cell stuck at their stage (§3.5). Click it to list them.
- **Clicking a number** lists those packages in the details table below.

### 3.3a Facility × CPT window heatmap

- **Rows:** facilities, sorted by packages pending. **Columns:** Backlog, CPT 15:00, 18:00, 22:00, and Overall.
- **"% met" mode:** each CPT cell is Met ÷ (Met + Late RTS + Breached), "—" until something in it has resolved. The backlog is never "met", so its cell always shows the packages still pending (red when any). **Overall** = today's Met ÷ (today's resolved + backlog Breached + Late RTS), the same formula as the Overall SLA tile.
- **"Pending" mode:** packages not yet RTS (incl. unfulfillable); the colour stays the cell's % met.
- Green ≥ 95%, amber ≥ 85%, red below. Click a cell to list its packages.
- A package split across facilities shows under the combined name (e.g. "Hexalog Gurgaon, Vadgaon_OPS").

### 3.4 Breached packages bar chart

- **What it counts:** **Breached + Late RTS** packages within the current filters. Each bar is stacked: **still pending** (red) and **late RTS** (orange).
- **Count / % of volume:** "% of volume" shows breached ÷ the group's packages due (today's CPT rows + backlog; tonight's future-TAT row can't breach yet), so a big channel and a small one compare fairly.
- **Breakdowns:** you can switch between channel group, channel, facility, location, category, sub-category, or **stuck at stage**. The last one is where the breached packages currently sit in the chain.
- **Top 12:** the 12 largest groups are shown and the rest are combined into "Other (n)". Click "Other" to show every group.
- **Packages with several categories or sub-categories** are counted once under each of them. The bars can therefore add up to more than the total.

### 3.4a "What's blocking unfulfillable"

- One row per **SKU × facility**, from the UNFULFILLABLE items of unfulfillable packages: sub-category, facility, number of packages it blocks, oldest CPT among them, and the channels affected. Sorted by blocked packages.
- A package with several blocked SKUs counts under each. **Export CSV** gives the full list for the planning team.

### 3.4b Hourly flow chart

- Per hour of the selected date: **packages in** (bars, by CPT reference time) and **packages reaching RTS** (line, by RTS time, including backlog cleared today).
- Dotted lines mark the order windows (12:00, 15:00, 19:00); red dashed lines mark the CPTs. Hours after "data last updated" are shaded.
- Bars standing above the line for several hours = the floor is falling behind.

### 3.4c Stuck packages

- Stuck packages (§3.5) per **facility × stage**, with each facility's total and its **longest wait** (time in stage, to data last updated). Top 12 facilities.
- Click a number to open the **⏱ Stuck** tab filtered to that facility and stage.

### 3.5 Package details table

- **Every matching package is in the table**, with no 200-row limit. Only the rows on screen are drawn, so scrolling through thousands stays smooth. The header row and the **Package** column stay in place while you scroll.
- **Columns ▾** (above the table) shows or hides columns; the choice is remembered in this browser. Hidden by default: CPT ref. time, Fulfillment TAT, Items, Unicommerce status.
- **⧉** next to a package or order code copies it (for pasting into Unicommerce).
- Category and sub-category show the first value as a tag and **+N** for the rest; hover to see them all.
- **On a phone** the table becomes a list of cards (package, status, order, CPT and lateness, stage and time in stage, facility, channel), 100 at a time.
- **Keyboard:** press **/** anywhere to jump to the search box; **Esc** clears the matrix-cell selection.

- **Tabs:**
  - **Breached:** Breached + Late RTS
  - **Unverified**
  - **At risk**
  - **⏱ Stuck:** not RTS and at Created ≥ 4h, Picking ≥ 2h, Picked ≥ 2h or Packed ≥ 1h (`STUCK_HOURS` in `lib/config.ts`)
  - **Unfulfillable**
  - **All pending:** any package not RTS yet
  - **All packages**
- **Columns:**
  - Package
  - Order: display code plus Unicommerce code
  - Channel · group: hover for the raw Unicommerce channel name
  - Facility · location
  - Category
  - Sub-category
  - SKU
  - CPT ref. time · basis: "Order created" or "Item updated"
  - CPT
  - Stage
  - **In stage for:** data last updated − the latest `Updated` among the package's lowest-stage items (shown for packages not yet RTS; ⏱ chip when stuck). It is measured to the data time, not "now", because the data can't show whether the package moved since. `Updated` changes on any edit to the item, so this is "time since last touched", a close proxy for time in stage.
  - SLA status
  - Late by
  - RTS at
  - **Fulfillment TAT**: the channel's promised date from Unicommerce, for reference only. A **"TAT passed"** chip appears when that date has passed and the package isn't dispatched yet.
  - Items
  - Unicommerce item / package status
- **Search** covers package, order, SKU and channel. Click a column header to sort.
- **Export CSV** downloads **every** package matching the current tab, filters, matrix cell and search, including any columns you've hidden. It adds a few extra columns (raw channel, facility code, CPT basis, stage updated at, minutes in stage, blocked SKUs).

### 3.6 Header and "Data is … old" banner

- **Header:** shows the time now (IST), **Data last updated** (§1), and **Source**: *Upload* or *BigQuery* (§4).
- **Data quality chip:** amber with a count when the data has problems that skew the numbers. Click it to open a panel listing them, each with a CSV export. It covers all data in the current source and ignores the date and filters.
  - **Unmapped channels:** Unicommerce channels missing from the channel master, so their group shows as "Unmapped".
  - **SKUs without a sub-category:** no sub-category in any item master or on the row.
  - **Excel-damaged codes:** codes turned into `1.9E+13`, which happens when the file was saved in Excel.
  - **Items missing `Order_Created`:** these can't get a CPT.
  - **RTS packages with no RTS time:** counted as Met because the time is unknown.

  The list sizes are capped at 500 (`QUALITY_LIST_LIMIT`).
- **Freshness banner** (under the header, when viewing today) gets louder as the data ages, measured from *data last updated*:
  - **grey**, under 30 min: "Data is up to date: updated 12m ago";
  - **yellow** ⚠, 30–60 min: says how many packages are Unverified because of it, with a link to upload;
  - **red** ✕, over 60 min: the same in a bold box, with an **Upload now** button.

  Thresholds: STALE_MINUTES (30) and STALE_CRIT_MINUTES (60).
- **Loading and empty states:** while the first data loads, grey placeholder tiles show the page's shape. If the filters match nothing, a message says so with a **Clear all filters** button.
- **Theme** (◐ Auto / ☀ Light / ☾ Dark): Auto follows the computer's setting. The choice is remembered in this browser.
- **TV mode** opens a wall-screen view (/?tv=1, filters in the link still apply): large type, only the freshness banner, the Next CPT strip and the pendency matrix. It reloads its data every 5 minutes (TV_REFRESH_MINUTES) and right after a new upload. **Exit TV** returns to the normal page.
- **Trends** link opens the history page (§3.7).
- **Copy link** copies a link to exactly what you're looking at: date, every filter, the details tab, the selected matrix/heatmap cell and the search. Anyone opening it sees the same view. The address bar also keeps the view as you click (without the date when it's today, so a bookmark always opens today).
- **Handover** prints a one-page shift handover (A4; choose "Save as PDF" in the print dialog for a file). It uses the current filters and shows the KPIs, the pendency matrix, the top breached facilities and channels, the longest-stuck packages and the most-blocking unfulfillable SKUs. Ctrl+P gives the same page. List lengths: `HANDOVER_LIMITS`.
- **Saved views** (end of the filter row): pick a named preset to apply its filters, tab, cell and search (the date stays as is). ★ saves the current view under a name (same name = overwrite); 🗑 deletes the selected one. Views belong to the browser that saved them (there are no logins), up to 50 each.

### 3.7 Trends page (`/trends`) and history

**How history is captured.** After each new upload is first loaded, the server saves a snapshot to Supabase in the background. The response is never held up by it.
- **Closed CPT windows** (CPT before *data last updated*) go to `sla_daily_snapshot`. There is one row per CPT date × window × facility × D2C/MP × channel × category combination, with: total, met, late RTS, breached, unfulfillable, and backlog by age (D-1, D-2, D-3+).
  - The latest capture for a window wins. An older file uploaded later can't overwrite newer numbers.
  - A window is only saved when the data covers it fully. The first day of a 7-day export, whose CPT 15:00 window starts before the export does, is skipped.
- **The live KPIs** at the data time go to `sla_kpi_snapshot`, kept 60 days. These feed "vs yesterday".
- Each upload is captured only once.

**What the page shows** (period 14 / 30 / 60 / 90 days, Facility filter):
- **Daily SLA %:** Met ÷ (Met + Late RTS + Breached) per CPT date for that day's windows (solid line), and the same including that day's backlog (dashed). Dotted line = 95% target. Three smaller charts show each window (15:00, 18:00, 22:00) on its own.
- **Breached by facility:** one small bar chart per facility (top 12 by total), on a shared scale so heights compare.
- **Backlog by age:** carry-forward backlog at each day's last capture, stacked D-1 / D-2 / D-3+.
- **Week over week:** per facility, SLA % and breached for the last 7 days vs the 7 before, with ▲/▼ chips (green = better).

Backlog history starts from the first capture; it can't be rebuilt for earlier days. Window SLA history is back-filled from whatever the export covers (about 6 closed days for a 7-day export).

### 3.8 Slack alerts (optional)

Off unless `ALERTS_ENABLED=true` and `SLACK_WEBHOOK_URL` are set. A scheduler calls `/api/cron/alerts` every 15 minutes; it checks today's data (whole dashboard, no filters) between 09:00 and 23:00 IST and posts to Slack:

| Alert | When | Sent once per |
|---|---|---|
| **Projected miss** | The next CPT's projected miss (summed per facility, as in §3.2a) is **≥ 25** packages. Lists the worst facilities with their current and needed rate. | CPT window |
| **Window closed with breaches** | A CPT has passed *according to the data* (CPT ≤ data last updated) and its row has **≥ 1** Breached + Late RTS. Lists the facilities. | CPT window |
| **Stale data** | Data last updated is more than **45 min** old. Says how many packages are Unverified and links to the upload page. | Data time (a new upload resets it) |

Thresholds and hours: `ALERT_RULES` in `lib/config.ts`. What was sent is remembered in Supabase (`alert_log`, 30 days), so restarts and several server instances don't repeat an alert; a failed Slack post is retried on the next run.

**Trying it safely:** `/api/cron/alerts?dry=1` returns the alerts that would be sent right now and posts nothing (on Vercel it needs the `Authorization: Bearer <CRON_SECRET>` header).

**Scheduling every 15 min:** Vercel's Hobby (free) plan only runs cron jobs once a day, so either:
- on Vercel **Pro**, add a `vercel.json` with `{ "crons": [{ "path": "/api/cron/alerts", "schedule": "*/15 * * * *" }] }` (Vercel sends the `CRON_SECRET` header itself), or
- use any free external scheduler (e.g. cron-job.org, GitHub Actions) to call `https://<your-app>/api/cron/alerts` every 15 min with the header `Authorization: Bearer <CRON_SECRET>`.

---

## 4. Where the data comes from

**Orders come only from dashboard uploads** (`BIGQUERY_ORDERS = false` in `lib/config.ts`). The SharePoint → BigQuery orders table is not queried at all. If nothing has been uploaded yet, the dashboard says so and links to the upload page. Setting `BIGQUERY_ORDERS = true` brings back the old behaviour: use **whichever source has the newer data**, judged by the newest `Updated` time to the minute, with the upload winning a tie.

1. **Dashboard upload (the source in use):**
   - Someone downloads the Unicommerce *Sale Orders* export (last 7 days) and drops it on **/upload** (the **Upload data** button), with the upload password.
   - The browser keeps only the 17 columns the dashboard needs, compresses them, and sends them to a private **Supabase Storage** bucket (`pendency-uploads`). The full export never leaves the PC.
   - The new numbers appear within about a minute. The last 10 uploads are kept.
   - Upload the export **as downloaded**. Opening and saving it in Excel turns long codes into `1.9E+13` and drops seconds. The upload page warns when it spots this.
2. **SharePoint → BigQuery (switched off):** `sharepoint_to_gcp.Sharepoint_To_GCP__Unicommerce_Manual_Uploads__Uniware_Export_Mannual`. This is filled by the SharePoint folder sync, which is slower. Its SQL is kept because `npm run parity` uses it to check the upload logic.

Item, channel and facility masters are always read from BigQuery. The app is **read-only on BigQuery**: it only runs `SELECT` queries.

**Refresh:**
- Results are cached on the server for 15 minutes, and open pages auto-refresh every 15 minutes.
- **Refresh** forces a reload, at most once a minute.
- **After an upload**, the server builds today's numbers straight away in the background, so the next page load is served from cache. Open dashboards check for a new upload every **60 seconds** (`VERSION_POLL_SECONDS`) and reload themselves when one arrives; nobody needs to press Refresh.

---

## 5. Running and deploying

### Run locally

```powershell
npm install
copy .env.example .env.local   # then fill in the values below
npm run dev                     # http://localhost:3000
```

### Environment variables

| Variable | Purpose |
|---|---|
| `GCP_SA_KEY_FILE` (local) or `GCP_SA_KEY_JSON` (Vercel; raw JSON or base64) | BigQuery service account (read-only use). |
| `SUPABASE_URL` (or `NEXT_PUBLIC_SUPABASE_URL`) | Supabase project URL. |
| `SUPABASE_SERVICE_ROLE_KEY` (or `SUPABASE_SECRET_KEY`) | Supabase **secret** key (`sb_secret_…` / service_role), **not** the publishable/anon key. Server-side only. |
| `UPLOAD_PASSWORD` | Shared password for the upload page. |
| `ALERTS_ENABLED` (optional) | `true` turns Slack alerts on (§3.8). |
| `SLACK_WEBHOOK_URL` (optional) | Slack incoming-webhook URL for the alert channel. Secret. |
| `CRON_SECRET` (optional) | Long random string; the scheduler must send `Authorization: Bearer <CRON_SECRET>`. Required in production for the alert endpoint. |
| `APP_URL` (optional) | Dashboard address used for links in alerts. |
| `SUPABASE_BUCKET` (optional) | Storage bucket name, default `pendency-uploads` (created automatically, private). |

**One-time history setup:** open Supabase → **SQL Editor**, paste the contents of `supabase/migrations/20261212000000_sla_history.sql` and click **Run**. It creates the history tables (row-level security on, no public access) and three functions that only the server key can call. Until this is done the dashboard works normally; only the sparklines, "vs yesterday" and the Trends page are empty (the Trends page says so).

**One-time saved views + alerts setup:** the same way, run `supabase/migrations/20261213000000_views_alerts.sql`. It creates two new tables (`saved_views`, `alert_log`), only usable with the server key. Until then the Saved views dropdown shows "Not set up".

Without Supabase variables, local dev stores uploads in `.uploads/` and history is off. Never commit keys: `.env*.local` and `*sa_key*.json` are git-ignored.

### Deploy to Vercel

1. Push this folder to a Git repo.
2. Import it in Vercel.
3. Add the environment variables above. If the Supabase ↔ Vercel integration is used, the Supabase ones can come from it.
4. Deploy.

---

## 6. Where the logic lives

| What | File |
|---|---|
| Business rules: CPT windows, stages, exclusions, at-risk minutes, refresh interval, source tables | `lib/config.ts` |
| SQL version of the logic (BigQuery source) | `lib/sla.ts` |
| Same logic in TypeScript (upload source); **keep it in step with the SQL** | `lib/engine.ts` |
| Matrix row and SLA status of a package (shared by both sources) | `lib/classify.ts` |
| Projected-to-miss calculation | `lib/projection.ts` |
| Phase 2 views: stuck, backlog ageing, per-facility projection, SKU shortage, heatmap, breach bars, hourly flow (pure, tested in `tests/views.test.ts`) | `lib/views.ts` |
| Next-CPT strip, heatmap, flow chart, breached chart, SKU shortage panel | `components/NextCptStrip.tsx`, `FacilityHeatmap.tsx`, `FlowChart.tsx`, `BreachChart.tsx`, `ShortagePanel.tsx` |
| Data-quality panel | `components/DataQualityPanel.tsx` |
| History: what a snapshot holds and how days are summed (pure, tested in `tests/history.test.ts`) | `lib/historyCalc.ts` |
| History: capture to Supabase and reads | `lib/history.ts`, `supabase/migrations/20261212000000_sla_history.sql` |
| History, trends and new-upload check endpoints | `app/api/history/`, `app/api/trends/`, `app/api/version/` |
| Trends page and KPI sparkline | `components/Trends.tsx`, `app/trends/page.tsx`, `components/Spark.tsx` |
| View ⇄ URL (shareable links); API payload decoding | `lib/urlState.ts`, `lib/wire.ts` |
| Saved views | `components/SavedViews.tsx`, `app/api/views/` |
| Shift handover print | `components/Handover.tsx` |
| Package details table (windowed rows, columns, phone cards), stuck panel, freshness banner, theme switch | `components/OrdersTable.tsx`, `StuckPanel.tsx`, `FreshnessBanner.tsx`, `ThemeToggle.tsx` |
| Slack alert rules (pure, tested in `tests/phase4.test.ts`) and the 15-min check | `lib/alerts.ts`, `app/api/cron/alerts/` |
| Unit tests: `npm test` | `tests/*.test.ts` |
| Engine vs SQL check on a real export, packages and data-quality lists: `npm run parity -- <export.csv>` (read-only BigQuery, about 3–4 min) | `scripts/parity.ts` |
| Architecture and audit notes | `docs/ARCHITECTURE.md`, `docs/AUDIT.md` |
| Reading and checking uploaded files (columns, date formats) | `lib/ingest.ts` |
| Upload storage (Supabase / local) and password | `lib/store.ts`, `app/api/upload/` |
| Dashboard UI: KPIs, matrix, chart, table | `components/Dashboard.tsx` |
| Upload page | `components/Uploader.tsx` |

---

## 7. Known limitations

- **RTS time is approximate:** it's the invoice time (or dispatch time), because the export has no exact "ready to ship at" timestamp. A package invoiced before its CPT but packed later would count as Met.
- **Numbers are only as fresh as the last export.** Anything that happened after it shows as Unverified, not Breached.
- **About 8% of packages show sub-category "Unmapped":** their SKUs aren't in any item master.
- **Some channels are missing from `uc_channel_desc`** (e.g. SCAPIA_New_Pune, Nykaa_Fashion_Pune_OPS) and show as **Unmapped**.
