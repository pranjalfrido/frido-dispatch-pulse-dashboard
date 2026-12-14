/**
 * Parity check: TypeScript engine (lib/engine.ts) vs the SQL in lib/sla.ts, on one export file.
 *
 *   npm run parity -- <export.csv|xlsx> [--max-mb 3]
 *
 * The SQL runs on BigQuery against the file's rows passed in as a query parameter
 * (`SELECT … FROM UNNEST(@rows)`) — read-only, nothing is created or written.
 * Rows are split into chunks by order code (so every package stays in one chunk) to keep each
 * request under BigQuery's size limit. Each chunk re-reads the item masters (~150 MB scanned).
 * Also compares the data-quality lists (summed across chunks).
 * Exit code 1 when anything differs.
 */
import { readFileSync } from "node:fs";
import { loadEnvConfig } from "@next/env";
import Papa from "papaparse";
import * as XLSX from "xlsx";
import { select } from "@/lib/bq";
import { rowOf, slaState, toMin } from "@/lib/classify";
import { computeUnits, type RawOrder } from "@/lib/engine";
import { buildSnapshot, UPLOAD_COLS, type BuildResult } from "@/lib/ingest";
import { QUALITY_LIST_LIMIT } from "@/lib/config";
import { loadMasters, params, QUALITY_FROM_PARAM_SQL, toQuality, UNITS_FROM_PARAM_SQL } from "@/lib/sla";
import type { DataQuality, QualityItem } from "@/lib/types";

loadEnvConfig(process.cwd()); // BigQuery credentials from .env.local (read lazily on first query)

const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith("--"));
const maxMb = Number(args[args.indexOf("--max-mb") + 1]) || 3;
if (!file) {
  console.error("usage: npm run parity -- <export.csv|xlsx> [--max-mb 3]");
  process.exit(2);
}

function readExport(path: string): BuildResult {
  const name = path.split(/[\\/]/).pop()!;
  const tables: unknown[][][] = /\.(csv|txt)$/i.test(path)
    ? [Papa.parse<unknown[]>(readFileSync(path, "utf8"), { skipEmptyLines: "greedy" }).data]
    : (() => {
        const wb = XLSX.read(readFileSync(path), { type: "buffer", dense: true });
        return wb.SheetNames.map((s) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[s], { header: 1, raw: true, defval: null }));
      })();
  let best: BuildResult | null = null;
  for (const t of tables) {
    const r = buildSnapshot(t, name);
    if (r.snapshot) return r;
    if (!best || r.missing.length < best.missing.length) best = r;
  }
  return best!;
}

const fnv = (s: string) => {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 0x01000193) >>> 0;
  return h;
};
/** Combine per-chunk quality results: sum counts, merge lists, then sort and cap like lib/engine.ts. */
function mergeQuality(parts: DataQuality[]): DataQuality {
  const byKey = (pick: (q: DataQuality) => QualityItem[]) => {
    const m = new Map<string, QualityItem>();
    for (const x of parts.flatMap(pick)) {
      const p = m.get(x.key) ?? { key: x.key, items: 0, packages: 0 };
      m.set(x.key, { key: x.key, items: p.items + x.items, packages: p.packages + x.packages });
    }
    return [...m.values()]
      .sort((a, b) => b.packages - a.packages || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
      .slice(0, QUALITY_LIST_LIMIT);
  };
  const codes = (pick: (q: DataQuality) => string[]) => [...new Set(parts.flatMap(pick))].sort().slice(0, QUALITY_LIST_LIMIT);
  const sum = (pick: (q: DataQuality) => number) => parts.reduce((n, q) => n + pick(q), 0);
  return {
    unmappedChannels: byKey((q) => q.unmappedChannels),
    unmappedSkus: byKey((q) => q.unmappedSkus),
    excelCodeRows: sum((q) => q.excelCodeRows),
    excelCodes: codes((q) => q.excelCodes),
    missingCreatedRows: sum((q) => q.missingCreatedRows),
    missingCreatedOrders: codes((q) => q.missingCreatedOrders),
    rtsNoTimePackages: sum((q) => q.rtsNoTimePackages),
    rtsNoTimeKeys: codes((q) => q.rtsNoTimeKeys),
  };
}

const setOf = (v: string | string[] | null | undefined) =>
  (Array.isArray(v) ? v : (v ?? "").split(", ")).filter(Boolean).sort().join(" | ");

async function main() {
  const t0 = Date.now();
  const res = readExport(file!);
  if (!res.snapshot) throw new Error(`Not a sale-order export. Missing: ${res.missing.join(", ")}`);
  const snap = res.snapshot;
  console.log(`file: ${snap.meta.rows} item rows, ${snap.meta.orders} orders, data up to ${snap.meta.maxUpdated}`);
  res.warnings.forEach((w) => console.log(`  warning: ${w}`));

  // ---- engine
  const skuIdx = snap.cols.indexOf("Item_SKU_Code");
  const skus = [...new Set(snap.rows.map((r) => r[skuIdx]).filter((s): s is string => !!s))];
  const eng = computeUnits(snap, await loadMasters(skus));
  console.log(`engine: ${eng.units.length} units (${((Date.now() - t0) / 1000).toFixed(1)} s)`);

  // ---- SQL, in chunks by order code. De-dup is per (order, item code) and a package belongs to one
  // order, so every package and every de-dup group stays inside one chunk.
  const orderIdx = snap.cols.indexOf("Sale_Order_Code");
  const objs = snap.rows.map((r) => Object.fromEntries(UPLOAD_COLS.map((c, i) => [c, r[i]])));
  const bytes = JSON.stringify(objs).length;
  const chunks = Math.max(1, Math.ceil(bytes / (maxMb * 1048576)));
  const buckets: Record<string, string | null>[][] = Array.from({ length: chunks }, () => []);
  snap.rows.forEach((r, i) => buckets[fnv(r[orderIdx] ?? "") % chunks].push(objs[i]));
  const types = { rows: [Object.fromEntries(UPLOAD_COLS.map((c) => [c, "STRING"]))] };

  const sql: RawOrder[] = [];
  const qParts: DataQuality[] = [];
  for (const [i, rows] of buckets.entries()) {
    const t = Date.now();
    const [part, [q]] = await Promise.all([
      select<RawOrder>(UNITS_FROM_PARAM_SQL, params({ rows }), types),
      // uncapped lists per chunk; merged and capped below the same way the engine caps them
      select<Parameters<typeof toQuality>[0]>(QUALITY_FROM_PARAM_SQL, params({ rows, qlimit: 10_000_000 }), types),
    ]);
    sql.push(...part);
    qParts.push(toQuality(q));
    console.log(`sql chunk ${i + 1}/${chunks}: ${rows.length} rows → ${part.length} units (${((Date.now() - t) / 1000).toFixed(1)} s)`);
  }
  const sqlQuality = mergeQuality(qParts);

  // ---- compare
  const nowIst = new Date(Date.now() + 330 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const nowMin = toMin(nowIst);
  const dataMin = eng.dataUpdatedAt ? toMin(eng.dataUpdatedAt) : nowMin;
  const view = (o: RawOrder) => {
    const { state } = slaState(o, nowMin, dataMin);
    return {
      stage: Number(o.stage_rank),
      stageUpdated: o.stage_updated_at,
      blocked: setOf(o.blocked_skus),
      cpt: o.cpt_at,
      cptRef: o.created_at,
      basis: !!o.ref_is_updated,
      sla: state,
      row: rowOf(o, o.cpt_at.slice(0, 10)),
      rtsAt: o.rts_at,
      tat: o.tat_at,
      orderCreated: o.order_created_at,
      items: Number(o.items),
      group: o.channel_group,
      channel: o.channel,
      facility: o.facility,
      location: o.location,
      orders: setOf(o.order_code),
      categories: setOf(o.categories),
      subCategories: setOf(o.sub_categories),
      skus: setOf(o.skus),
      itemStatuses: setOf(o.item_statuses),
      pkgStatuses: setOf(o.pkg_statuses),
    };
  };
  const E = new Map(eng.units.map((u) => [u.unit_key, view(u)]));
  const S = new Map(sql.map((u) => [u.unit_key, view(u)]));
  const onlyE = [...E.keys()].filter((k) => !S.has(k));
  const onlyS = [...S.keys()].filter((k) => !E.has(k));
  const diffs = new Map<string, { key: string; engine: unknown; sql: unknown }[]>();
  for (const [k, e] of E) {
    const s = S.get(k);
    if (!s) continue;
    for (const f of Object.keys(e) as (keyof typeof e)[]) {
      if (e[f] !== s[f]) {
        if (!diffs.has(f)) diffs.set(f, []);
        diffs.get(f)!.push({ key: k, engine: e[f], sql: s[f] });
      }
    }
  }

  console.log(`\nunits: engine ${E.size} · sql ${S.size} · only engine ${onlyE.length} · only sql ${onlyS.length}`);
  if (onlyE.length) console.log("  only engine:", onlyE.slice(0, 10));
  if (onlyS.length) console.log("  only sql:", onlyS.slice(0, 10));
  const core = ["stage", "cpt", "sla"];
  for (const f of [...core, ...[...diffs.keys()].filter((f) => !core.includes(f))]) {
    const d = diffs.get(f) ?? [];
    console.log(`${core.includes(f) ? "★" : " "} ${f.padEnd(14)} ${d.length ? `${d.length} mismatches` : "ok"}`);
    d.slice(0, 5).forEach((x) => console.log(`      ${x.key}: engine=${JSON.stringify(x.engine)} sql=${JSON.stringify(x.sql)}`));
  }
  // ---- data-quality lists
  let qBad = 0;
  console.log("\ndata quality:");
  for (const f of Object.keys(eng.quality) as (keyof DataQuality)[]) {
    const e = JSON.stringify(eng.quality[f]);
    const s = JSON.stringify(sqlQuality[f]);
    const ok = e === s;
    if (!ok) qBad++;
    const size = (v: unknown) => (Array.isArray(v) ? `${v.length} entries` : String(v));
    console.log(`  ${f.padEnd(22)} ${ok ? `ok (${size(eng.quality[f])})` : `MISMATCH engine=${e.slice(0, 200)} sql=${s.slice(0, 200)}`}`);
  }

  const bad = qBad + onlyE.length + onlyS.length + [...diffs.values()].reduce((n, d) => n + d.length, 0);
  console.log(bad ? `\nFAIL: ${bad} differences` : "\nPASS: 0 mismatches");
  console.log(`total ${((Date.now() - t0) / 1000).toFixed(1)} s`);
  process.exit(bad ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(2);
});
