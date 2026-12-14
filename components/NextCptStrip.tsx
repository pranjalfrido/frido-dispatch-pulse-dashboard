"use client";

import { useState } from "react";
import { PROJECTION_TIGHT_RATIO, PROJECTION_WINDOW_MINUTES } from "@/lib/config";
import type { Projection } from "@/lib/projection";
import type { FacilityProjection } from "@/lib/views";

const n = (x: number) => Math.round(x).toLocaleString("en-IN");
const TONE = { "Will miss": "crit", Tight: "warn", "On track": "good" } as const;
const ICON = { "Will miss": "✕", Tight: "◷", "On track": "✓" } as const;

function dur(mins: number) {
  const m = Math.max(0, Math.round(mins));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

/** "Next CPT" command strip (README §3.2a): per-facility pending vs. rate for the next CPT today. */
export default function NextCptStrip(p: {
  total: Projection; // all facilities pooled (for pending / rate context)
  roll: { miss: number; status: Projection["status"]; willMiss: number; tight: number; facilities: number };
  facilities: FacilityProjection[];
  minsToCpt: number; // real clock
  dataAt: string; // "DD/MM HH:MM"
  selected: string[]; // facility filter
  onPick: (facility: string) => void;
  defaultOpen?: boolean; // facility table starts hidden, except on the TV screen
}) {
  const { total: t, roll: r } = p;
  const [open, setOpen] = useState(!!p.defaultOpen);
  return (
    <div className="card strip">
      <div className="card-head">
        <div>
          <h2>
            Next CPT: {t.cptLabel} <span className="dim">· in {dur(p.minsToCpt)}</span>{" "}
            <span className={`chip ${TONE[r.status]}`}>
              {ICON[r.status]} {r.willMiss ? `${r.willMiss} of ${r.facilities} ${r.facilities === 1 ? "facility" : "facilities"} will miss` : r.status}
            </span>
            <span className="strip-miss">
              projected to miss <b className={r.miss ? "t-crit" : ""}>{n(r.miss)}</b>
            </span>
          </h2>
          {open && (
          <p className="hint">
            {n(t.pending)} packages still to reach RTS (unfulfillable left out). Per facility: rate = packages that reached RTS in the last{" "}
            {PROJECTION_WINDOW_MINUTES} min of data (up to {p.dataAt}); time left is counted from then; miss = max(0, pending − rate × hours
            left). The total adds up the facilities, because one site&apos;s spare speed can&apos;t pack another&apos;s orders. Tight = needed ≥{" "}
            {Math.round(PROJECTION_TIGHT_RATIO * 100)}% of the rate. Click a facility to filter the page; click again to clear.
          </p>
          )}
        </div>
        {p.facilities.length > 0 && (
          <button className="btn" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
            {open ? "Hide facilities ▴" : `Show ${p.facilities.length} ${p.facilities.length === 1 ? "facility" : "facilities"} ▾`}
          </button>
        )}
      </div>
      {!open ? null : p.facilities.length ? (
        <div className="scroll">
          <table className="strip-t">
            <thead>
              <tr>
                <th>Facility</th>
                <th className="num">Pending</th>
                <th className="num">Current rate</th>
                <th className="num">Needed rate</th>
                <th className="num">Projected miss</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {p.facilities.map((f) => (
                <tr
                  key={f.facility}
                  className={p.selected.includes(f.facility) ? "sel" : ""}
                  onClick={() => p.onPick(f.facility)}
                  title={`${f.facility}: ${n(f.rtsInWindow)} reached RTS in the last ${PROJECTION_WINDOW_MINUTES} min of data. Needed ${n(f.pending)} ÷ ${f.hoursLeft.toFixed(2)} h. Miss = max(0, ${n(f.pending)} − ${n(f.ratePerHour)} × ${f.hoursLeft.toFixed(2)}).`}
                >
                  <td>{f.facility}</td>
                  <td className="num">{n(f.pending)}</td>
                  <td className="num">{n(f.ratePerHour)}/h</td>
                  <td className="num">{n(f.requiredPerHour)}/h</td>
                  <td className="num">
                    <b className={f.projectedMiss ? "t-crit" : ""}>{n(f.projectedMiss)}</b>
                  </td>
                  <td>
                    <span className={`chip ${TONE[f.status]}`}>
                      {ICON[f.status]} {f.status}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="empty">Nothing pending for {t.cptLabel} in these filters.</div>
      )}
    </div>
  );
}
