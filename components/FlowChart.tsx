"use client";

import { useState } from "react";
import { CPT_SLOTS, FUTURE_TAT_FROM } from "@/lib/config";

const n = (x: number) => x.toLocaleString("en-IN");
const W = 960;
const H = 250;
const M = { l: 44, r: 14, t: 26, b: 28 };
const PW = W - M.l - M.r;
const PH = H - M.t - M.b;
const BW = PW / 24;
const hh = (h: number) => `${String(h).padStart(2, "0")}:00`;

function niceMax(v: number) {
  if (v <= 4) return 4;
  const p = 10 ** Math.floor(Math.log10(v));
  const s = [1, 2, 2.5, 5, 10].find((k) => k * p >= v)!;
  return s * p;
}

/**
 * Orders in vs packages reaching RTS, per hour of the selected date (README §3.4b).
 * Window boundaries (12:00, 15:00, 19:00) and CPTs (15:00, 18:00, 22:00) are marked;
 * hours after "data last updated" are shaded because the data can't show them yet.
 */
export default function FlowChart(p: {
  inflow: number[];
  rts: number[];
  clearedToday: number; // backlog packages that reached RTS today (included in the RTS line)
  dataHour: number | null; // fractional hour of "data last updated" if it's on this date (null = whole day covered)
}) {
  const [hover, setHover] = useState<number | null>(null);
  const max = niceMax(Math.max(1, ...p.inflow, ...p.rts));
  const y = (v: number) => M.t + PH - (v / max) * PH;
  const x = (h: number) => M.l + h * BW;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => k * max);
  const lastHour = p.dataHour == null ? 23 : Math.min(23, Math.floor(p.dataHour));
  const line = p.rts
    .slice(0, lastHour + 1)
    .map((v, h) => `${h ? "L" : "M"}${(x(h) + BW / 2).toFixed(1)},${y(v).toFixed(1)}`)
    .join(" ");
  const windows = [...new Set([...CPT_SLOTS.filter((s) => s.startDayOffset === 0).map((s) => s.start), FUTURE_TAT_FROM])].map((t) => +t.slice(0, 2));
  const cpts = CPT_SLOTS.map((s) => ({ h: +s.cptTime.slice(0, 2), label: s.label }));
  const totIn = p.inflow.reduce((a, b) => a + b, 0);
  const totRts = p.rts.reduce((a, b) => a + b, 0);

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Hourly flow: packages in vs. reaching RTS</h2>
          <p className="hint">
            In = packages by CPT reference time ({n(totIn)} today). RTS = packages by RTS time ({n(totRts)} today, including {n(p.clearedToday)}{" "}
            cleared from the backlog). When the bars stay above the line, the floor is falling behind. Dotted lines = order windows; red
            dashed = CPTs.
          </p>
        </div>
      </div>
      <div className="legend" style={{ marginTop: 0, marginBottom: 6 }}>
        <span><i className="sw" style={{ background: "var(--bar)", opacity: 0.55 }} /> Packages in</span>
        <span><i className="sw line" /> Reached RTS</span>
        {p.dataHour != null && <span><i className="sw" style={{ background: "var(--surface-2)", outline: "1px solid var(--line)" }} /> After data last updated</span>}
      </div>
      <div className="flow" onMouseLeave={() => setHover(null)}>
        <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Hourly packages in versus reaching RTS. ${n(totIn)} in, ${n(totRts)} reached RTS.`}>
          {p.dataHour != null && p.dataHour < 24 && (
            <rect x={x(p.dataHour)} y={M.t} width={Math.max(0, x(24) - x(p.dataHour))} height={PH} className="fl-nodata" />
          )}
          {ticks.map((t) => (
            <g key={t}>
              <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} className={t ? "fl-grid" : "fl-axis"} />
              <text x={M.l - 6} y={y(t) + 4} className="fl-tick" textAnchor="end">
                {n(Math.round(t))}
              </text>
            </g>
          ))}
          {p.inflow.map((v, h) => (
            <rect key={h} x={x(h) + BW * 0.18} width={BW * 0.64} y={y(v)} height={Math.max(0, y(0) - y(v))} rx={v ? 3 : 0} className="fl-bar" />
          ))}
          <path d={line} className="fl-line" />
          {p.rts.slice(0, lastHour + 1).map((v, h) => (
            <circle key={h} cx={x(h) + BW / 2} cy={y(v)} r={hover === h ? 4.5 : 3} className="fl-dot" />
          ))}
          {windows.map((h) => (
            <line key={`w${h}`} x1={x(h)} x2={x(h)} y1={M.t} y2={M.t + PH} className="fl-win" />
          ))}
          {cpts.map((c) => (
            <g key={c.label}>
              <line x1={x(c.h)} x2={x(c.h)} y1={M.t - 4} y2={M.t + PH} className="fl-cpt" />
              <text x={x(c.h)} y={M.t - 9} className="fl-cpt-l" textAnchor="middle">
                {c.label}
              </text>
            </g>
          ))}
          {Array.from({ length: 24 }, (_, h) => (
            <text key={h} x={x(h) + BW / 2} y={H - 9} className="fl-tick" textAnchor="middle">
              {h % 2 ? "" : String(h).padStart(2, "0")}
            </text>
          ))}
          {hover != null && <rect x={x(hover)} y={M.t} width={BW} height={PH} className="fl-hover" />}
          {Array.from({ length: 24 }, (_, h) => (
            <rect key={h} x={x(h)} y={0} width={BW} height={H} fill="transparent" onMouseEnter={() => setHover(h)} />
          ))}
        </svg>
        {hover != null && (
          <div className="fl-tip" style={{ left: `${((x(hover) + BW / 2) / W) * 100}%` }}>
            <b>
              {hh(hover)} – {hh(hover + 1)}
            </b>
            <div>In: {n(p.inflow[hover])}</div>
            <div>Reached RTS: {p.dataHour != null && hover > p.dataHour ? "no data yet" : n(p.rts[hover])}</div>
            {p.dataHour == null || hover <= p.dataHour ? (
              <div className="dim">
                {p.rts[hover] - p.inflow[hover] >= 0 ? "+" : "−"}
                {n(Math.abs(p.rts[hover] - p.inflow[hover]))} vs. in
              </div>
            ) : null}
          </div>
        )}
      </div>
    </div>
  );
}
