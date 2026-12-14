"use client";

import { useState } from "react";
import { TOP_N } from "@/lib/config";
import { downloadCsv } from "@/lib/csv";
import type { ShortageRow } from "@/lib/views";

const n = (x: number) => x.toLocaleString("en-IN");
const fmtShort = (s: string) => `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11)}`;

/** "What's blocking unfulfillable" (README §3.4a): SKU × facility shortage list for planning. */
export default function ShortagePanel(p: { rows: ShortageRow[]; packages: number; date: string }) {
  const [all, setAll] = useState(false);
  const shown = all ? p.rows : p.rows.slice(0, TOP_N);
  const skus = new Set(p.rows.map((r) => r.sku)).size;
  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>What&apos;s blocking unfulfillable</h2>
          <p className="hint">
            {n(p.packages)} unfulfillable packages, blocked by {n(skus)} SKUs (inventory, not the warehouse). One row per SKU and facility:
            a package with several blocked SKUs counts under each.
          </p>
        </div>
        <button
          className="btn"
          disabled={!p.rows.length}
          onClick={() =>
            downloadCsv(
              `sku-shortage-${p.date}.csv`,
              ["SKU", "Sub-category", "Facility", "Blocked packages", "Oldest CPT", "Channels affected"],
              p.rows.map((r) => [r.sku, r.subCategory, r.facility, r.packages, r.oldestCpt, r.channels.join(" | ")]),
            )
          }
        >
          Export CSV
        </button>
      </div>
      {p.rows.length ? (
        <>
          <div className="scroll short-t">
            <table>
              <thead>
                <tr>
                  <th>SKU</th>
                  <th>Sub-category</th>
                  <th>Facility</th>
                  <th className="num">Blocked packages</th>
                  <th>Oldest CPT</th>
                  <th>Channels affected</th>
                </tr>
              </thead>
              <tbody>
                {shown.map((r) => (
                  <tr key={`${r.sku}|${r.facility}`}>
                    <td className="mono">{r.sku}</td>
                    <td>{r.subCategory}</td>
                    <td>{r.facility}</td>
                    <td className="num">
                      <b>{n(r.packages)}</b>
                    </td>
                    <td>{fmtShort(r.oldestCpt)}</td>
                    <td className="clip" title={r.channels.join(", ")}>
                      {r.channels.join(", ")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {p.rows.length > TOP_N && (
            <div style={{ marginTop: 10, textAlign: "center" }}>
              <button className="btn" onClick={() => setAll((v) => !v)}>
                {all ? `Show top ${TOP_N}` : `Show all ${n(p.rows.length)}`}
              </button>
            </div>
          )}
        </>
      ) : (
        <div className="empty">No unfulfillable packages in these filters.</div>
      )}
    </div>
  );
}
