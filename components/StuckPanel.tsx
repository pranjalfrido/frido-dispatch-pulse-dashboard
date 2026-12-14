"use client";

import { RTS_RANK, STAGES, STUCK_HOURS, TOP_N } from "@/lib/config";
import type { OrderRow } from "@/lib/types";
import { inStageMins, isStuck } from "@/lib/views";

const n = (x: number) => x.toLocaleString("en-IN");
const dur = (m: number) => {
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  return d ? `${d}d ${h}h` : `${h}h ${Math.round(m % 60)}m`;
};
/** Stages that can be "stuck", in order; each gets one step of the same hue (later stage = darker). */
const STUCK_STAGES = STAGES.map((s, i) => ({ s, i })).filter(({ i }) => STUCK_HOURS[i] != null && i < RTS_RANK);
const LONGEST = 8;

/**
 * Stuck packages (README §3.4c): per facility, a bar split by the stage the packages are stuck in,
 * then the individual packages that have waited longest. Click a bar segment, a facility name or
 * a package to list those packages in the Stuck tab.
 */
export default function StuckPanel(p: { rows: OrderRow[]; dataMin: number; onPick: (facility: string, stage?: number) => void }) {
  const by = new Map<string, { counts: number[]; total: number; oldest: number }>();
  const stuck: { o: OrderRow; m: number }[] = [];
  const stageTotals = STAGES.map(() => 0);
  for (const o of p.rows) {
    if (!isStuck(o, p.dataMin)) continue;
    const m = inStageMins(o, p.dataMin) ?? 0;
    stuck.push({ o, m });
    stageTotals[o.stageRank]++;
    const f = by.get(o.facility) ?? { counts: STAGES.map(() => 0), total: 0, oldest: 0 };
    f.counts[o.stageRank]++;
    f.total++;
    f.oldest = Math.max(f.oldest, m);
    by.set(o.facility, f);
  }
  const list = [...by.entries()].sort((a, b) => b[1].total - a[1].total).slice(0, TOP_N);
  const max = Math.max(1, ...list.map(([, f]) => f.total));
  const longest = stuck.sort((a, b) => b.m - a.m).slice(0, LONGEST);

  return (
    <div className="card">
      <div className="card-head">
        <div>
          <h2>Stuck packages</h2>
          <p className="hint">
            <b>{n(stuck.length)}</b> packages haven&apos;t moved for too long ({STUCK_STAGES.map(({ s, i }) => `${s} ≥ ${STUCK_HOURS[i]}h`).join(", ")}, measured to data last
            updated). Click a bar, facility or package to list them.
          </p>
        </div>
      </div>

      {list.length ? (
        <>
          <div className="legend sk-legend">
            {STUCK_STAGES.map(({ s, i }, k) => (
              <span key={s}>
                <i className={`sw sk${k + 1}`} /> {s} <b>{n(stageTotals[i])}</b>
              </span>
            ))}
          </div>

          <div className="sk-bars">
            <div className="sk-row sk-head">
              <span>Facility</span>
              <span />
              <span className="num">Stuck</span>
              <span className="num">Longest</span>
            </div>
            {list.map(([f, r]) => (
              <div key={f} className="sk-row">
                <button className="sk-lab" onClick={() => p.onPick(f)} title={`List all ${r.total} stuck at ${f}`}>
                  {f}
                </button>
                <span className="sk-track">
                  <span className="sk-stack" style={{ width: `${(r.total / max) * 100}%` }}>
                    {STUCK_STAGES.map(({ s, i }, k) =>
                      r.counts[i] ? (
                        <button
                          key={s}
                          className={`sk-seg sk${k + 1}`}
                          style={{ flex: r.counts[i] }}
                          onClick={() => p.onPick(f, i)}
                          title={`${f} · ${s}: ${n(r.counts[i])} stuck. Click to list.`}
                          aria-label={`${f}, ${s}: ${r.counts[i]} stuck`}
                        />
                      ) : null,
                    )}
                  </span>
                </span>
                <b className="num">{n(r.total)}</b>
                <span className="num dim">{dur(r.oldest)}</span>
              </div>
            ))}
          </div>

          <h3 className="sk-sub">Waiting longest</h3>
          <table className="sk-long">
            <tbody>
              {longest.map(({ o, m }) => (
                <tr key={o.code} onClick={() => p.onPick(o.facility, o.stageRank)} title="Click to list this facility's packages stuck in this stage">
                  <td className="mono">{o.pkgCode ?? o.displayCode}</td>
                  <td>{o.facility}</td>
                  <td className="dim">{o.stage}</td>
                  <td className="num">
                    <b>{dur(m)}</b>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      ) : (
        <div className="empty">Nothing stuck in these filters.</div>
      )}
    </div>
  );
}
