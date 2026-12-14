"use client";

import { useState } from "react";
import { SLA_TARGET_PCT, SLA_WARN_PCT } from "@/lib/config";
import type { RowKey } from "@/lib/types";
import { cellPct, HEAT_ROWS, type HeatCell, type HeatRow } from "@/lib/views";

const n = (x: number) => x.toLocaleString("en-IN");
const tone = (p: number | null) => (p == null ? "" : p >= SLA_TARGET_PCT ? "good" : p >= SLA_WARN_PCT ? "warn" : "crit");
const LABEL: Record<string, string> = { BACKLOG: "Backlog", CPT15: "CPT 15:00", CPT18: "CPT 18:00", CPT22: "CPT 22:00" };

/** Facility × CPT window grid (README §3.3a). Click a cell to list its packages. */
export default function FacilityHeatmap(p: {
  rows: HeatRow[];
  sel: { facility?: string; row?: RowKey } | null;
  onPick: (facility: string, row?: RowKey) => void;
}) {
  const [mode, setMode] = useState<"pct" | "pending">("pct");
  const tip = (f: string, r: string, c: HeatCell) =>
    `${f} · ${LABEL[r]}\n${n(c.total)} packages · ${n(c.pending)} not RTS\nMet ${n(c.met)} · Late RTS ${n(c.late)} · Breached ${n(c.breached)}` +
    (r === "BACKLOG" ? "" : `\n% met = ${n(c.met)} ÷ (${n(c.met)} + ${n(c.late)} + ${n(c.breached)})`);

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Facility × CPT window</h2>
          <p className="hint">
            {mode === "pct"
              ? `% met = Met ÷ (Met + Late RTS + Breached); "—" until something in the window has resolved. Backlog is never "met", so it shows packages still pending. Overall = today's Met ÷ (today's resolved + backlog breaches).`
              : "Packages not yet RTS (incl. unfulfillable). Colour = the cell's % met."}{" "}
            Green ≥ {SLA_TARGET_PCT}%, amber ≥ {SLA_WARN_PCT}%, red below. Click a cell to list its packages.
          </p>
        </div>
        <div className="seg" role="group" aria-label="Heatmap value">
          <button aria-pressed={mode === "pct"} onClick={() => setMode("pct")}>
            % met
          </button>
          <button aria-pressed={mode === "pending"} onClick={() => setMode("pending")}>
            Pending
          </button>
        </div>
      </div>
      {p.rows.length ? (
        <div className="scroll">
          <table className="heat">
            <thead>
              <tr>
                <th>Facility</th>
                {HEAT_ROWS.map((r) => (
                  <th key={r} className="num">
                    {LABEL[r]}
                  </th>
                ))}
                <th className="num sep">{mode === "pct" ? "Overall" : "Total pending"}</th>
              </tr>
            </thead>
            <tbody>
              {p.rows.map((f) => {
                const overall = f.overallDen ? (f.overallNum / f.overallDen) * 100 : null;
                return (
                  <tr key={f.facility}>
                    <td className="rowh">{f.facility}</td>
                    {HEAT_ROWS.map((r) => {
                      const c = f.cells[r];
                      const pc = cellPct(c);
                      const backlog = r === "BACKLOG";
                      const cls = !c.total ? "zero" : backlog ? (c.pending ? "crit" : "") : tone(pc);
                      const val = !c.total ? "·" : mode === "pct" && !backlog ? (pc == null ? "—" : `${pc.toFixed(0)}%`) : n(c.pending);
                      const sel = p.sel?.facility === f.facility && p.sel?.row === r;
                      return (
                        <td
                          key={r}
                          className={`hcell ${cls} ${sel ? "sel" : ""}`}
                          title={c.total ? tip(f.facility, r, c) : undefined}
                          onClick={() => c.total && p.onPick(f.facility, r)}
                        >
                          {val}
                        </td>
                      );
                    })}
                    <td
                      className={`hcell sep ${mode === "pct" ? tone(overall) : ""}`}
                      onClick={() => p.onPick(f.facility)}
                      title={`${f.facility} overall: ${n(f.overallNum)} ÷ ${n(f.overallDen)}`}
                    >
                      {mode === "pct" ? (overall == null ? "—" : `${overall.toFixed(0)}%`) : n(f.pending)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">No packages in these filters.</div>
      )}
    </div>
  );
}
