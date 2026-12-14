"use client";

import { useEffect } from "react";
import { downloadCsv as csv } from "@/lib/csv";
import type { DataQuality, QualityItem } from "@/lib/types";

/** Total flagged entries shown on the header chip. */
export const qualityIssueCount = (q: DataQuality) =>
  q.unmappedChannels.length + q.unmappedSkus.length + q.excelCodeRows + q.missingCreatedRows + q.rtsNoTimePackages;

const n = (x: number) => x.toLocaleString("en-IN");

function KeyTable(p: { title: string; hint: string; keyLabel: string; items: QualityItem[]; file: string }) {
  const total = p.items.reduce((s, x) => s + x.packages, 0);
  return (
    <section className="dq-sec">
      <div className="dq-head">
        <div>
          <h3>
            {p.title} <span className="dq-count">{n(p.items.length)}</span>
          </h3>
          <p className="hint">
            {p.hint} {p.items.length ? `${n(total)} packages affected.` : ""}
          </p>
        </div>
        <button
          className="btn"
          disabled={!p.items.length}
          onClick={() => csv(p.file, [p.keyLabel, "Items", "Packages"], p.items.map((x) => [x.key, x.items, x.packages]))}
        >
          Export CSV
        </button>
      </div>
      {p.items.length ? (
        <div className="dq-list">
          <table>
            <thead>
              <tr>
                <th>{p.keyLabel}</th>
                <th className="num">Items</th>
                <th className="num">Packages</th>
              </tr>
            </thead>
            <tbody>
              {p.items.slice(0, 50).map((x) => (
                <tr key={x.key}>
                  <td className="mono">{x.key}</td>
                  <td className="num">{n(x.items)}</td>
                  <td className="num">{n(x.packages)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {p.items.length > 50 && <p className="hint">Showing 50 of {n(p.items.length)}. Export CSV for all.</p>}
        </div>
      ) : (
        <p className="dq-ok">✓ None</p>
      )}
    </section>
  );
}

function CodeList(p: { title: string; hint: string; count: number; codes: string[]; colLabel: string; file: string }) {
  return (
    <section className="dq-sec">
      <div className="dq-head">
        <div>
          <h3>
            {p.title} <span className="dq-count">{n(p.count)}</span>
          </h3>
          <p className="hint">
            {p.hint}
            {p.count > p.codes.length ? ` List shows the first ${n(p.codes.length)}.` : ""}
          </p>
        </div>
        <button className="btn" disabled={!p.codes.length} onClick={() => csv(p.file, [p.colLabel], p.codes.map((c) => [c]))}>
          Export CSV
        </button>
      </div>
      {p.count ? (
        <div className="dq-codes mono">
          {p.codes.slice(0, 60).join(", ")}
          {p.codes.length > 60 ? ` … +${n(p.codes.length - 60)} more` : ""}
        </div>
      ) : (
        <p className="dq-ok">✓ None</p>
      )}
    </section>
  );
}

/** Modal listing data-quality issues so the data team can fix the masters / exports. */
export default function DataQualityPanel({ q, onClose }: { q: DataQuality; onClose: () => void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    document.addEventListener("keydown", k);
    return () => document.removeEventListener("keydown", k);
  }, [onClose]);

  return (
    <div className="dq-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dq-panel" role="dialog" aria-modal="true" aria-labelledby="dq-title">
        <div className="dq-top">
          <div>
            <h2 id="dq-title">Data quality</h2>
            <p className="hint">Across all data in the current source, not limited by date or filters.</p>
          </div>
          <button className="btn" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <KeyTable
          title="Unmapped channels"
          hint="Not in inventory_sales_allocation.uc_channel_desc (or no channel_description), so they show as group “Unmapped”. Add them to the channel master."
          keyLabel="Unicommerce channel"
          items={q.unmappedChannels}
          file="unmapped-channels.csv"
        />
        <KeyTable
          title="SKUs without a sub-category"
          hint="No sub-category in any item master or on the row, so they show as “Unmapped”. Add them to the item master."
          keyLabel="SKU"
          items={q.unmappedSkus}
          file="unmapped-skus.csv"
        />
        <CodeList
          title="Codes damaged by Excel"
          hint="Order or item codes like 1.9E+13: the export was opened and saved in Excel, so different orders can merge. Re-upload the original file."
          count={q.excelCodeRows}
          codes={q.excelCodes}
          colLabel="Code"
          file="excel-damaged-codes.csv"
        />
        <CodeList
          title="Items missing Order_Created"
          hint="In-scope items with no order created time. They can't get a CPT unless their Updated time is used."
          count={q.missingCreatedRows}
          codes={q.missingCreatedOrders}
          colLabel="Sale Order Code"
          file="missing-order-created.csv"
        />
        <CodeList
          title="RTS packages with no RTS time"
          hint="At RTS or later but no Invoice_Created or Dispatch_Date, so lateness can't be measured; they count as Met."
          count={q.rtsNoTimePackages}
          codes={q.rtsNoTimeKeys}
          colLabel="Package"
          file="rts-without-time.csv"
        />
      </div>
    </div>
  );
}
