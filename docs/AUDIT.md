# Audit findings

**Audit date:** 12 Dec 2026 (Phase 0).
**Scope:** whole codebase, plus a run of `scripts/parity.ts` on a 105,915-row export (data up to 27 Nov 15:16).

**Results at Phase 0:**
- **Parity:** the engine and the SQL agree on all **55,286 packages**, with 0 mismatches.
- **Unit tests:** 58 pass.

The issues below are listed by severity. Each has evidence and a suggested fix.

**Status after Phase 1 (12 Dec 2026):**

| Finding | Status |
|---|---|
| A1, A3, A6, A7, A19 | Fixed |
| A8 | Partly fixed: the case is now counted and listed in the data-quality panel, but the rule is unchanged (see open question 2) |
| A17 | Fixed in Phase 2: the matrix and tab counts are one pass each |
| Everything else | Open |

Parity after Phase 1: **55,357 packages** (71 more than before, recovered by the A1 fix) and all data-quality lists match, with 0 mismatches. Unit tests: 69 pass.

---

## High

### A1. `Sale_Order_Item_Code` is not unique: de-duplication merges different orders
> ✅ **Fixed in Phase 1.** Both paths de-duplicate on (order, item code). There is a test, and the parity chunking was simplified to "by order".
- **What:** both paths de-duplicate on `Sale_Order_Item_Code` alone (`lib/engine.ts` `latest` map; `lib/sla.ts` `QUALIFY … PARTITION BY Sale_Order_Item_Code`). In the sample, **819 item codes appear in more than one order**, e.g. `FR-TNP-CB1-0` in 16 different `AMPL2627/…` orders. These are mostly B2B `AMPL2627` orders, plus a few others. Only one row per code survives, so about **2,800 real item rows are dropped**.
- **Effect:**
  - item counts are too low
  - categories, sub-categories and SKUs are missing on the affected packages
  - stages can be **wrong**: if the dropped item was the lowest-stage one, the package moves up a stage
  - SLA statuses can be wrong too. In the first parity run, the same package came out as Unfulfillable on one side and Breached on the other, depending on which item survived.
- **Fix:** de-duplicate on `(Sale_Order_Code, Sale_Order_Item_Code)` in both `engine.ts` and `sla.ts`, and add a test. `scripts/parity.ts` already keeps rows that share an item code in the same chunk so it mirrors today's behaviour; simplify that once this is fixed.

### A2. API response is close to Vercel's ~4.5 MB limit
- **What:** `/api/sla` returns every package for the date in one JSON response, observed at 2.6–3.5 MB. A larger day, or a big backlog after missing uploads, could go over the limit and return a 500.
- **Fix:**
  - send only the rows the details table shows (paginated or by tab) and the aggregates for KPIs and matrix
  - drop rarely used wire fields
  - add a size guard that logs a warning above 3.5 MB

### A3. "SLA met %" can show 100% while hundreds of packages are breached
> ✅ **Fixed in Phase 1.** The KPI is split into two tiles:
> - **Today's CPTs on track:** shows "—" until something has resolved, and its sub-line says how many are resolved.
> - **Overall SLA incl. backlog**
>
> Both have an ⓘ that shows the formula.
- **What:** the KPI is Met ÷ (Met + Late RTS + Breached) for **today's CPT rows only**. Before the first CPT closes, nothing in today's rows can be late or breached, so it shows 100% or "–". Breached backlog packages are left out. *(Known; Phase 1.)*
- **Fix:** Phase 1: split into "Today's CPTs: on track" and "Overall incl. backlog"; never show a % when the denominator is 0.

### A4. "Now" is frozen between refreshes
- **What:** time-based states (At risk, Breached/Unverified, "due in …", the matrix colours) are calculated against `nowIst` from the server **at fetch time**. The page refreshes only every 15 minutes, so a CPT can pass while the screen still says "due in 5m" and At risk.
- **Fix:** keep the server rows as they are, but recalculate the time-dependent fields on the client against a 1-minute clock (`slaState` in `lib/classify.ts` is pure and can run in the browser).

---

## Medium

### A5. CSV export cuts off SKU lists
- **What:** `classify()` shortens `skus` to 120 characters (`…`) to keep the wire small, and `downloadCsv` exports that shortened value. Exported files lose SKUs on multi-item packages.
- **Fix:** send full SKUs for exported rows (fetch them on export), or truncate only in the UI.

### A6. Thresholds hard-coded outside `lib/config.ts`
> ✅ **Fixed in Phase 1:** `STALE_MINUTES`, `SLA_TARGET_PCT`, `SLA_WARN_PCT` and `AT_RISK_MINUTES` are used everywhere. The new projection constants are in `config.ts` too.
- **What:** `components/Dashboard.tsx` hard-codes:
  - `cptMin - nowMin <= 60` for the amber matrix cells, instead of `AT_RISK_MINUTES`
  - the 30-minute staleness limit
  - the SLA colour cut-offs 95% / 85%
  - the label text "CPT within 60 min"
- **Fix:** move these to `config.ts` (`STALE_MINUTES`, `SLA_TARGET_PCT`, `SLA_WARN_PCT`) and use `AT_RISK_MINUTES` everywhere.

### A7. Backlog includes Unfulfillable, but the Breached tile doesn't
> ✅ **Fixed in Phase 1.** The split is now shown in three places:
> - the backlog tile's sub-line: "= B breached + U unfulfillable (+ V unverified)"
> - its ⓘ
> - the tooltip on the matrix's Breached cell
- **What:** the backlog row is every earlier-CPT package not yet RTS, including Unfulfillable (stage 0, checked first). The Breached KPI excludes them. Backlog therefore ≠ breached, and the screen doesn't explain why. *(Known; Phase 1.)*
- **Fix:** Phase 1: show the split on the tile and the matrix tooltip.

### A8. RTS-stage packages with no RTS time count as Met
> ◐ **Partly fixed in Phase 1:** these packages are now counted and listed in the data-quality panel. They still count as Met until the business decides otherwise. In current data there are 0.
- **What:** if a package is at RTS or later but has neither `Invoice_Created` nor `Dispatch_Date`, `slaState` treats lateness as 0, so **Met** (covered by a test). Such packages are silently counted on time.
- **Fix:** add a data-quality count (Phase 1 chip), and decide whether they should be "Met (no RTS time)" or fall back to `Updated`.

### A9. The two data paths can disagree on messy values (latent; not seen in the sample)
- **What:** parity passed on this file, but the two paths read values differently:
  - **Blank `Category`:** in SQL, `TRIM(NULL) NOT IN (…)` is NULL, so the row is **dropped**; the engine keeps it. This matters when the BigQuery table holds real NULLs.
  - **Whitespace:** the upload path trims every value (`ingest.ts` `cleanText`). The SQL compares `Sale_Order_Item_Status`, `Shipping_Package_Status_Code` and `Item_SKU_Code` **untrimmed**. A status or SKU with a stray space would map differently depending on the source; on BigQuery the SKU wouldn't match the master and would show as "Unmapped".
- **Fix:** make the SQL `TRIM` these columns and treat NULL category as "" (or the reverse in the engine), then add parity fixtures with blanks and spaces.

### A10. Non-deterministic values in the SQL
- **What:**
  - `ANY_VALUE(channel / channel_raw / channel_group / courier)` picks an arbitrary value when one package spans several channels or couriers.
  - `STRING_AGG(DISTINCT …)` has no `ORDER BY`, so SKU and order lists come back in random order. Combined with the 120-character cut (A5), the visible SKUs can change between refreshes.
  - The engine sorts lists and takes the first channel it sees, so the two sources can show different text for the same package.
- **Fix:** add `ORDER BY` to `STRING_AGG`, and use a deterministic choice such as `MIN()` in both paths.

### A11. Masters can be up to 1 hour old on the upload path
- **What:** `uploadState` keeps computed units, including sub-category, channel and facility mapping, for up to 60 minutes per upload. Edits to the masters show at once on the BigQuery path but up to an hour late on uploads.
- **Fix:** cache the masters separately with a shorter lifetime, or show the masters' load time.

---

## Low

### A12. CPT exactly equal to "data last updated" counts as Unverified
- **What:** Breached needs `cpt < dataUpdated` (strict). When the CPT equals the data time to the minute, it shows Unverified. This is defensible, and is now pinned by a test.
- **Question:** confirm this is intended.

### A13. Abandoned uploads are never cleaned up
- **What:** if the browser's PUT succeeds but commit never happens (tab closed, wrong password on commit), `snapshots/<stamp>.json.gz` stays in Supabase for ever. Pruning only looks at `meta/` files.
- **Fix:** prune snapshot files that are older than 1 day and have no meta file.

### A14. Upload password is weak protection
- **What:** one shared password, an 800 ms delay on a wrong guess, no lockout, and no record of who uploaded.
- **Fix:** rate-limit by IP, and/or Supabase Auth per user (Phase 4 already needs a user for saved views).

### A15. "Read-only BigQuery" relies on a regex guard
- **What:** `lib/bq.ts` rejects queries that don't start with `SELECT`/`WITH`, which is good. The real protection, though, is the service account's IAM roles, and I haven't checked them.
- **Fix:** confirm the account has only **BigQuery Data Viewer + BigQuery Job User** on `frido-429506`.

### A16. Deprecated BigQuery credentials option
- **What:** `@google-cloud/bigquery` logs "The `credentials` option is deprecated" on every cold start.
- **Fix:** switch to the `auth` / `GoogleAuth` constructor.

### A17. Some of the UI recalculation isn't memoised
> ✅ **Fixed in Phase 2.** The matrix (all rows, the age sub-rows and the stuck counts) is built in one memoised pass, and the tab counts in another.
- **What:** the matrix render runs `filtered.filter(...)` once per row and once per stage column in the Total row, and `tabCounts` makes six passes. This is fine at ~10k packages but grows with every filter click.
- **Fix:** Phase 5: a single pass that builds row×stage and state counts.

### A18. Large files are parsed on the browser's main thread
- **What:** `Uploader.tsx` parses CSV/XLSX on the UI thread, so a big XLSX can freeze the tab for several seconds.
- **Fix:** Papa `worker: true` for CSV; a Web Worker for SheetJS.

### A19. Duplicate `toMin` helper
> ✅ **Fixed in Phase 1.** The dashboard imports it from `lib/classify.ts`.
- **What:** `components/Dashboard.tsx` has its own copy of `toMin`, identical to `lib/classify.ts`.
- **Fix:** import the shared one; `classify.ts` is safe in the browser.

---

## Checked and OK

- **Stage mapping:** every (item status, package status) combination in the sample maps to a known stage. The only ones that fall through to "Created" are `FULFILLABLE`/`CREATED` with a blank or `CREATED` package status, which is correct. `PICKING_FOR_INVOICING` items are staged by their package status.
- **CPT windows and reference time:** match README §1.2 at every boundary, including month and year rollover (tests).
- **IST handling:** server-side "now" is computed as UTC + 5:30 explicitly (`todayIst`, `nowIstMin`) or with `CURRENT_DATETIME('Asia/Kolkata')`, so it doesn't depend on Vercel's UTC clock.
- **BigQuery access:** `grep -E "INSERT|UPDATE|DELETE|MERGE|CREATE"` over `lib/` and `app/` finds no DML/DDL; every query goes through `select()`.

## Open questions for the business

1. **A1:** for B2B `AMPL2627` orders, should each order line count separately even when the item codes repeat across orders? (I assume yes.)
2. **A8:** how should a package at RTS stage with no invoice or dispatch time be treated?
3. **A12:** CPT equal to the data time: Unverified (current) or Breached?
4. **Item-updated packages:** they can land in tonight's "Under future TAT" row even though the order was created days ago, if the item was updated after 19:00. Intended?
