"use client";

import { useEffect, useMemo, useState } from "react";
import { CPT_SLOTS, SLA_TARGET_PCT, SLA_WARN_PCT, TREND_DAYS } from "@/lib/config";
import type { SeriesRow } from "@/lib/historyCalc";
import Logo from "./Logo";
import MultiSelect from "./MultiSelect";

type Resp = { status: string; message?: string; from: string; to: string; rows: SeriesRow[] };

const n = (x: number) => x.toLocaleString("en-IN");
const ddmm = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
const addDays = (d: string, k: number) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + k)).toISOString().slice(0, 10);
};
const datesBetween = (a: string, b: string) => {
  const out: string[] = [];
  for (let d = a; d <= b; d = addDays(d, 1)) out.push(d);
  return out;
};
const pctOf = (met: number, den: number) => (den ? (met / den) * 100 : null);
const tone = (p: number | null) => (p == null ? "" : p >= SLA_TARGET_PCT ? "good" : p >= SLA_WARN_PCT ? "warn" : "crit");

interface Agg {
  total: number;
  met: number;
  late: number;
  breached: number;
  unful: number;
}
const zero = (): Agg => ({ total: 0, met: 0, late: 0, breached: 0, unful: 0 });
const add = (a: Agg, r: SeriesRow) => {
  a.total += r.total;
  a.met += r.met;
  a.late += r.late_rts;
  a.breached += r.breached;
  a.unful += r.unfulfillable;
};
const resolved = (a: Agg) => a.met + a.late + a.breached;

/* ---------- small SVG charts (one axis each; values carry labels on hover) ---------- */

function LineChart(p: {
  dates: string[];
  series: { key: string; label: string; values: (number | null)[]; dashed?: boolean }[];
  target?: number;
  height?: number;
  yMin?: number;
  yMax?: number;
  unit?: string;
  compact?: boolean; // narrow panel: smaller canvas so text stays readable
}) {
  const [hover, setHover] = useState<number | null>(null);
  const W = p.compact ? 380 : 960;
  const H = p.height ?? 220;
  const M = { l: 40, r: p.compact ? 16 : 70, t: 12, b: 24 };
  const PW = W - M.l - M.r;
  const PH = H - M.t - M.b;
  const vals = p.series.flatMap((s) => s.values).filter((v): v is number => v != null);
  const lo = p.yMin ?? Math.min(0, ...vals);
  const hi = p.yMax ?? Math.max(1, ...vals);
  const x = (i: number) => M.l + (p.dates.length < 2 ? PW / 2 : (i * PW) / (p.dates.length - 1));
  const y = (v: number) => M.t + PH - ((v - lo) / (hi - lo || 1)) * PH;
  const ticks = [0, 0.25, 0.5, 0.75, 1].map((k) => lo + k * (hi - lo));
  const path = (vs: (number | null)[]) =>
    vs.reduce((d, v, i) => (v == null ? d : `${d}${i && vs[i - 1] != null ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)} `), "");
  const fmt = (v: number | null) => (v == null ? "no data" : `${p.unit === "%" ? v.toFixed(1) : n(Math.round(v))}${p.unit ?? ""}`);
  const lastIdx = (vs: (number | null)[]) => vs.map((v, i) => (v == null ? -1 : i)).filter((i) => i >= 0).pop();
  return (
    <div className="flow" onMouseLeave={() => setHover(null)}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={p.series.map((s) => s.label).join(", ")}>
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={W - M.r} y1={y(t)} y2={y(t)} className={t === lo ? "fl-axis" : "fl-grid"} />
            <text x={M.l - 6} y={y(t) + 4} className="fl-tick" textAnchor="end">
              {p.unit === "%" ? `${Math.round(t)}%` : n(Math.round(t))}
            </text>
          </g>
        ))}
        {p.target != null && !p.compact && (
          <g>
            <line x1={M.l} x2={W - M.r} y1={y(p.target)} y2={y(p.target)} className="tr-target" />
            <text x={W - M.r + 4} y={y(p.target) + 4} className="tr-target-l">
              target {p.target}%
            </text>
          </g>
        )}
        {p.target != null && p.compact && <line x1={M.l} x2={W - M.r} y1={y(p.target)} y2={y(p.target)} className="tr-target" />}
        {p.series.map((s) => {
          const li = lastIdx(s.values);
          return (
            <g key={s.key}>
              <path d={path(s.values)} className={`tr-line ${s.dashed ? "dashed" : ""}`} />
              {s.values.map((v, i) => (v == null ? null : <circle key={i} cx={x(i)} cy={y(v)} r={hover === i ? 4 : 2.5} className={`tr-dot ${s.dashed ? "dashed" : ""}`} />))}
              {li != null && p.series.length > 1 && (
                <text x={x(li) + 6} y={y(s.values[li]!) + 4} className="tr-direct">
                  {s.label}
                </text>
              )}
            </g>
          );
        })}
        {p.dates.map((d, i) =>
          i % Math.max(1, Math.ceil(p.dates.length / (p.compact ? 5 : 12))) === 0 ? (
            <text key={d} x={x(i)} y={H - 6} className="fl-tick" textAnchor="middle">
              {ddmm(d)}
            </text>
          ) : null,
        )}
        {hover != null && <line x1={x(hover)} x2={x(hover)} y1={M.t} y2={M.t + PH} className="tr-cross" />}
        {p.dates.map((d, i) => {
          const w = PW / Math.max(1, p.dates.length - 1);
          return <rect key={d} x={x(i) - w / 2} y={0} width={w} height={H} fill="transparent" onMouseEnter={() => setHover(i)} />;
        })}
      </svg>
      {hover != null && (
        <div className="fl-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
          <b>{ddmm(p.dates[hover])}</b>
          {p.series.map((s) => (
            <div key={s.key}>
              {p.series.length > 1 ? `${s.label}: ` : ""}
              {fmt(s.values[hover])}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** Tiny bar chart for small multiples: shared y max so panels compare. */
function MiniBars(p: { dates: string[]; values: (number | null)[]; max: number; title: string; sub: string }) {
  const W = 300;
  const H = 90;
  const bw = W / p.dates.length;
  return (
    <div className="tr-mini">
      <div className="tr-mini-h">
        <b title={p.title}>{p.title}</b>
        <span className="dim">{p.sub}</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${p.title}: ${p.sub}`}>
        <line x1={0} x2={W} y1={H - 1} y2={H - 1} className="fl-axis" />
        {p.values.map((v, i) =>
          v ? (
            <rect key={i} x={i * bw + bw * 0.15} width={bw * 0.7} y={H - 1 - (v / p.max) * (H - 6)} height={(v / p.max) * (H - 6)} rx={2} className="tr-mbar">
              <title>{`${ddmm(p.dates[i])}: ${n(v)}`}</title>
            </rect>
          ) : null,
        )}
      </svg>
    </div>
  );
}

/* ---------- page ---------- */

export default function Trends() {
  const [days, setDays] = useState(TREND_DAYS);
  const [resp, setResp] = useState<Resp | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [facility, setFacility] = useState<string[]>([]);

  useEffect(() => {
    let live = true;
    setError(null);
    fetch(`/api/trends?days=${days}`)
      .then(async (r) => {
        const b = await r.json();
        if (!r.ok) throw new Error(b.error || `HTTP ${r.status}`);
        if (live) setResp(b);
      })
      .catch((e) => live && setError(String(e.message ?? e)));
    return () => {
      live = false;
    };
  }, [days]);

  const v = useMemo(() => {
    if (!resp) return null;
    const rows = resp.rows.filter((r) => !facility.length || facility.includes(r.facility));
    const dates = datesBetween(resp.from, resp.to);
    const byDate = new Map<string, { win: Record<string, Agg>; all: Agg; backlog: SeriesRow[] }>();
    for (const d of dates) byDate.set(d, { win: Object.fromEntries(CPT_SLOTS.map((s) => [s.key, zero()])), all: zero(), backlog: [] });
    const facBreach = new Map<string, Map<string, number>>();
    const facWeek = new Map<string, { cur: Agg; prev: Agg }>();
    const weekStart = addDays(resp.to, -6);
    const prevStart = addDays(resp.to, -13);
    for (const r of rows) {
      const b = byDate.get(r.cpt_date);
      if (!b) continue;
      if (r.cpt_window === "BACKLOG") {
        b.backlog.push(r);
        continue;
      }
      add(b.win[r.cpt_window], r);
      add(b.all, r);
      const fb = facBreach.get(r.facility) ?? new Map<string, number>();
      fb.set(r.cpt_date, (fb.get(r.cpt_date) ?? 0) + r.breached + r.late_rts);
      facBreach.set(r.facility, fb);
      const w = facWeek.get(r.facility) ?? { cur: zero(), prev: zero() };
      if (r.cpt_date >= weekStart) add(w.cur, r);
      else if (r.cpt_date >= prevStart) add(w.prev, r);
      facWeek.set(r.facility, w);
    }
    const day = dates.map((d) => byDate.get(d)!);
    const blTotal = (d: (typeof day)[number]) => (d.backlog.length ? d.backlog.reduce((s, r) => s + r.total, 0) : null);
    const facilities = [...facBreach.entries()]
      .map(([f, m]) => ({ f, total: [...m.values()].reduce((a, b) => a + b, 0), values: dates.map((d) => m.get(d) ?? null) }))
      .sort((a, b) => b.total - a.total);
    return {
      dates,
      rows,
      allFacilities: [...new Set(resp.rows.map((r) => r.facility))].sort(),
      overall: day.map((d) => pctOf(d.all.met, resolved(d.all))),
      inclBacklog: day.map((d) => {
        if (!d.backlog.length) return null;
        const bb = d.backlog.reduce((s, r) => s + r.breached, 0);
        return pctOf(d.all.met, resolved(d.all) + bb);
      }),
      perWindow: CPT_SLOTS.map((s) => ({ key: s.key, label: s.label, values: day.map((d) => pctOf(d.win[s.key].met, resolved(d.win[s.key]))) })),
      volume: day.map((d) => (d.all.total ? d.all.total : null)),
      facilities,
      facMax: Math.max(1, ...facilities.flatMap((f) => f.values.map((x) => x ?? 0))),
      backlog: day.map((d) => ({
        d1: d.backlog.reduce((s, r) => s + r.backlog_d1, 0),
        d2: d.backlog.reduce((s, r) => s + r.backlog_d2, 0),
        d3: d.backlog.reduce((s, r) => s + r.backlog_d3plus, 0),
        total: blTotal(d),
      })),
      wow: [...facWeek.entries()]
        .map(([f, w]) => ({
          f,
          curPct: pctOf(w.cur.met, resolved(w.cur)),
          prevPct: pctOf(w.prev.met, resolved(w.prev)),
          curBr: w.cur.breached + w.cur.late,
          prevBr: w.prev.breached + w.prev.late,
          curVol: w.cur.total,
          prevVol: w.prev.total,
        }))
        .filter((w) => w.curVol || w.prevVol)
        .sort((a, b) => b.curVol - a.curVol),
      weekStart,
      prevStart,
    };
  }, [resp, facility]);

  const capturedDays = v ? v.overall.filter((x) => x != null).length : 0;
  const blMax = v ? Math.max(1, ...v.backlog.map((b) => b.d1 + b.d2 + b.d3)) : 1;

  return (
    <div className="wrap">
      <div className="top">
        <div>
          <h1 className="brand"><Logo />Trends · Frido Dispatch Pulse</h1>
          <div className="sub">Closed CPT windows from the history saved after each data load · {resp ? `${ddmm(resp.from)} – ${ddmm(resp.to)}` : ""}</div>
        </div>
        <div className="meta">
          <a className="btn" href="/">
            ← Dashboard
          </a>
        </div>
      </div>

      <div className="filters">
        <div className="field" style={{ flex: "0 1 160px" }}>
          <label htmlFor="t-days">Period</label>
          <select id="t-days" value={days} onChange={(e) => setDays(Number(e.target.value))}>
            {[14, 30, 60, 90].map((d) => (
              <option key={d} value={d}>
                Last {d} days
              </option>
            ))}
          </select>
        </div>
        <MultiSelect label="Facility" value={facility} onChange={setFacility} options={v?.allFacilities ?? []} />
      </div>

      {error && <div className="err">Could not load trends: {error}</div>}
      {!resp && !error && <div className="loading">Loading history…</div>}
      {resp && resp.status === "not-configured" && (
        <div className="card">
          <h2>History needs Supabase</h2>
          <p className="hint">Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY (see README §5). History is saved in Supabase Postgres.</p>
        </div>
      )}
      {resp && resp.status === "not-set-up" && (
        <div className="card">
          <h2>History tables aren&apos;t set up yet</h2>
          <p className="hint">
            Open Supabase → SQL Editor, paste <code>supabase/migrations/20261212000000_sla_history.sql</code> from this repo and run it. The next
            data load (or the next dashboard refresh) starts filling the history; the current upload back-fills its closed CPT windows straight away.
          </p>
        </div>
      )}
      {resp && resp.status === "error" && <div className="err">History is unavailable right now: {resp.message}</div>}

      {v && resp?.status === "ok" && (
        <>
          {capturedDays < 2 && (
            <div className="stale">
              Only {capturedDays} day{capturedDays === 1 ? "" : "s"} of history so far. It grows with every upload; each upload also back-fills the closed
              windows it contains (about a week).
            </div>
          )}

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Daily SLA %</h2>
                <p className="hint">
                  Solid: Met ÷ (Met + Late RTS + Breached) over the day&apos;s closed CPT windows. Dashed: the same with that day&apos;s carry-forward backlog
                  breaches added to the bottom (only on days the backlog was captured). Line at {SLA_TARGET_PCT}% = target.
                </p>
              </div>
            </div>
            <LineChart
              dates={v.dates}
              unit="%"
              target={SLA_TARGET_PCT}
              yMin={Math.min(SLA_WARN_PCT - 15, ...[...v.overall, ...v.inclBacklog].filter((x): x is number => x != null).map((x) => Math.floor(x / 10) * 10))}
              yMax={100}
              series={[
                { key: "o", label: "CPT windows", values: v.overall },
                { key: "b", label: "incl. backlog", values: v.inclBacklog, dashed: true },
              ]}
            />
            <div className="tr-grid3">
              {v.perWindow.map((w) => {
                const known = w.values.filter((x): x is number => x != null);
                const avg = known.length ? known.reduce((a, b) => a + b, 0) / known.length : null;
                return (
                  <div key={w.key}>
                    <div className="tr-mini-h">
                      <b>{w.label}</b>
                      <span className={`chip ${tone(avg)}`}>{avg == null ? "—" : `avg ${avg.toFixed(1)}%`}</span>
                    </div>
                    <LineChart dates={v.dates} unit="%" target={SLA_TARGET_PCT} height={170} compact yMin={Math.min(50, ...known.map((x) => Math.floor(x / 10) * 10))} yMax={100} series={[{ key: w.key, label: w.label, values: w.values }]} />
                  </div>
                );
              })}
            </div>
          </div>

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Breached by facility</h2>
                <p className="hint">Breached + Late RTS per day in closed CPT windows. Same scale on every panel (max {n(v.facMax)}), sorted by total.</p>
              </div>
            </div>
            {v.facilities.length ? (
              <div className="tr-multiples">
                {v.facilities.filter((f) => f.total > 0).slice(0, 12).map((f) => (
                  <MiniBars key={f.f} dates={v.dates} values={f.values} max={v.facMax} title={f.f} sub={`${n(f.total)} in ${days} days`} />
                ))}
              </div>
            ) : (
              <div className="empty">No breaches recorded.</div>
            )}
          </div>

          <div className="grid2">
            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Backlog size and age</h2>
                  <p className="hint">Carry-forward backlog at the last data load of each day, by age of CPT. Days without a capture are blank.</p>
                </div>
              </div>
              <div className="legend" style={{ marginTop: 0, marginBottom: 6 }}>
                <span><i className="sw age1" /> D-1</span>
                <span><i className="sw age2" /> D-2</span>
                <span><i className="sw age4" /> D-3+</span>
              </div>
              <svg viewBox="0 0 480 200" className="tr-stack" role="img" aria-label="Backlog by day and age">
                <line x1={0} x2={480} y1={199} y2={199} className="fl-axis" />
                {v.backlog.map((b, i) => {
                  const bw = 480 / v.dates.length;
                  const h = (k: number) => (k / blMax) * 180;
                  let yy = 199;
                  const segs = [
                    { k: b.d1, c: "age1" },
                    { k: b.d2, c: "age2" },
                    { k: b.d3, c: "age4" },
                  ].map((s) => {
                    const hh = h(s.k);
                    yy -= hh;
                    return s.k ? <rect key={s.c} x={i * bw + bw * 0.15} width={bw * 0.7} y={yy} height={Math.max(0, hh - 1.5)} className={s.c} /> : null;
                  });
                  return (
                    <g key={i}>
                      <title>{`${ddmm(v.dates[i])}: ${b.total == null ? "no capture" : `${n(b.total)} (D-1 ${n(b.d1)} · D-2 ${n(b.d2)} · D-3+ ${n(b.d3)})`}`}</title>
                      {segs}
                    </g>
                  );
                })}
              </svg>
            </div>

            <div className="card">
              <div className="card-head">
                <div>
                  <h2>Week over week</h2>
                  <p className="hint">
                    Last 7 days ({ddmm(v.weekStart)}–{ddmm(resp.to)}) vs the 7 before. SLA % = Met ÷ resolved in closed windows. ▲ in SLA is good; ▲ in
                    breaches is bad.
                  </p>
                </div>
              </div>
              <div className="scroll">
                <table className="wow">
                  <thead>
                    <tr>
                      <th>Facility</th>
                      <th className="num">SLA %</th>
                      <th>vs prev.</th>
                      <th className="num">Breached</th>
                      <th>vs prev.</th>
                      <th className="num">Packages</th>
                    </tr>
                  </thead>
                  <tbody>
                    {v.wow.map((w) => {
                      const dp = w.curPct != null && w.prevPct != null ? w.curPct - w.prevPct : null;
                      const db = w.prevVol ? w.curBr - w.prevBr : null;
                      return (
                        <tr key={w.f}>
                          <td>{w.f}</td>
                          <td className="num">{w.curPct == null ? "—" : `${w.curPct.toFixed(1)}%`}</td>
                          <td>{dp == null ? <span className="dim">—</span> : <span className={`chip ${Math.abs(dp) < 0.05 ? "muted" : dp > 0 ? "good" : "crit"}`}>{dp >= 0 ? "▲" : "▼"} {Math.abs(dp).toFixed(1)} pts</span>}</td>
                          <td className="num">{n(w.curBr)}</td>
                          <td>{db == null ? <span className="dim">—</span> : <span className={`chip ${db === 0 ? "muted" : db < 0 ? "good" : "crit"}`}>{db > 0 ? "▲" : db < 0 ? "▼" : "="} {n(Math.abs(db))}</span>}</td>
                          <td className="num">{n(w.curVol)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
