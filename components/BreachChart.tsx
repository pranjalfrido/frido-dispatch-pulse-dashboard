"use client";

import { useMemo, useState } from "react";
import { TOP_N } from "@/lib/config";
import type { OrderRow } from "@/lib/types";
import { breachBars, type BarDim, type BreachBar } from "@/lib/views";

const BAR_DIMS: { key: BarDim; label: string }[] = [
  { key: "group", label: "Channel group" },
  { key: "channel", label: "Channel" },
  { key: "facility", label: "Facility" },
  { key: "location", label: "Location" },
  { key: "category", label: "Category" },
  { key: "sub", label: "Sub-category" },
  { key: "stage", label: "Stuck at stage" },
];
const n = (x: number) => x.toLocaleString("en-IN");
const p1 = (x: number) => `${x.toFixed(x < 10 && x > 0 ? 1 : 0)}%`;

/** Breached packages by a dimension (README §3.4): stacked still pending / late RTS, count or % of volume. */
export default function BreachChart({ rows }: { rows: OrderRow[] }) {
  const [dim, setDim] = useState<BarDim>("channel");
  const [mode, setMode] = useState<"count" | "rate">("count");
  const [expand, setExpand] = useState(false);

  const all = useMemo(() => breachBars(rows, dim), [rows, dim]);
  const total = useMemo(() => {
    let pending = 0;
    let late = 0;
    for (const o of rows) {
      if (o.state === "Breached") pending++;
      else if (o.state === "Late RTS") late++;
    }
    return { pending, late, all: pending + late };
  }, [rows]);

  const list: (BreachBar & { other?: number })[] = useMemo(() => {
    if (expand || all.length <= TOP_N + 1) return all;
    const rest = all.slice(TOP_N);
    const other: BreachBar & { other: number } = { key: `Other (${rest.length})`, pending: 0, late: 0, volume: 0, other: rest.length };
    for (const b of rest) {
      other.pending += b.pending;
      other.late += b.late;
      other.volume += b.volume;
    }
    return [...all.slice(0, TOP_N), other];
  }, [all, expand]);

  const max = Math.max(1, ...list.map((b) => (mode === "count" ? b.pending + b.late : ((b.pending + b.late) / (b.volume || 1)) * 100)));
  const label = BAR_DIMS.find((d) => d.key === dim)!.label.toLowerCase();

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Breached packages by {label}</h2>
          <p className="hint">
            {n(total.all)} breached in the current filters = {n(total.pending)} still pending + {n(total.late)} late RTS.{" "}
            {mode === "rate"
              ? "Bars show breached ÷ the group's packages due (today's CPTs + backlog), so big and small groups compare fairly."
              : "Bars show counts; the % is the group's share of all breaches."}
            {dim === "category" || dim === "sub" ? " Packages with several categories count under each." : ""}
          </p>
        </div>
        <div className="bc-tools">
          <div className="seg" role="group" aria-label="Bar value">
            <button aria-pressed={mode === "count"} onClick={() => setMode("count")}>
              Count
            </button>
            <button aria-pressed={mode === "rate"} onClick={() => setMode("rate")}>
              % of volume
            </button>
          </div>
          <div className="seg" role="group" aria-label="Breakdown dimension">
            {BAR_DIMS.map((d) => (
              <button key={d.key} aria-pressed={dim === d.key} onClick={() => { setDim(d.key); setExpand(false); }}>
                {d.label}
              </button>
            ))}
          </div>
        </div>
      </div>
      <div className="legend" style={{ marginTop: 0, marginBottom: 10 }}>
        <span><i className="sw" style={{ background: "var(--crit)" }} /> Still pending (not RTS, CPT passed)</span>
        <span><i className="sw" style={{ background: "var(--serious)" }} /> Late RTS (RTS after CPT)</span>
      </div>
      {list.length ? (
        <div className="bars">
          {list.map((b) => {
            const sum = b.pending + b.late;
            const rate = b.volume ? (sum / b.volume) * 100 : 0;
            const width = ((mode === "count" ? sum : rate) / max) * 80;
            const isOther = "other" in b && b.other;
            const tip = `${b.key}: ${n(sum)} breached = ${n(b.pending)} still pending + ${n(b.late)} late RTS\n${p1(rate)} of ${n(b.volume)} packages due · ${p1((sum / (total.all || 1)) * 100)} of all breaches${isOther ? "\nClick to show every group" : ""}`;
            return (
              <div
                className={`bar-row ${isOther ? "other" : ""}`}
                key={b.key}
                title={tip}
                onClick={isOther ? () => setExpand(true) : undefined}
              >
                <span className="lab">{isOther ? `${b.key} ▸` : b.key}</span>
                <span className="bar-track">
                  <span className="stack" style={{ width: `${width}%` }}>
                    {b.pending > 0 && <span className="seg-p" style={{ flex: b.pending }} />}
                    {b.late > 0 && <span className="seg-l" style={{ flex: b.late }} />}
                  </span>
                  <span className="bar-val">
                    {mode === "count" ? `${n(sum)} · ${p1((sum / (total.all || 1)) * 100)}` : `${p1(rate)} of ${n(b.volume)}`}
                  </span>
                </span>
              </div>
            );
          })}
          {expand && all.length > TOP_N + 1 && (
            <div style={{ textAlign: "center", marginTop: 6 }}>
              <button className="btn" onClick={() => setExpand(false)}>
                Show top {TOP_N} only
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="empty">No breached packages for these filters 🎉</div>
      )}
    </div>
  );
}
