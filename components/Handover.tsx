"use client";

import { memo } from "react";
import { toMin } from "@/lib/classify";
import { CPT_SLOTS, HANDOVER_LIMITS, RTS_RANK, STAGES } from "@/lib/config";
import { projectNextCpt } from "@/lib/projection";
import type { OrderRow, RowKey, SlaPayload } from "@/lib/types";
import { ageLabel, backlogAgeing, breachBars, inStageMins, isStuck, projectByFacility, rollUp, skuShortage } from "@/lib/views";

const n = (x: number) => x.toLocaleString("en-IN");
const nz = (x: number) => (x ? n(x) : "");
const pct = (a: number, b: number) => (b ? `${((a / b) * 100).toFixed(1)}%` : "—");
const short = (s: string | null) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}` : "—");
const dur = (m: number | null) => (m == null ? "" : m >= 60 ? `${Math.floor(m / 60)}h ${Math.round(m % 60)}m` : `${Math.round(m)}m`);

const MATRIX_ROWS: { key: RowKey; label: string }[] = [
  { key: "BACKLOG", label: "Carry-forward backlog" },
  ...CPT_SLOTS.map((s) => ({ key: s.key as RowKey, label: s.label })),
  { key: "FUTURE", label: "Under future TAT" },
];

/**
 * One-page shift handover (19:00), shown only when printing (CSS). Uses the page's current filters.
 * KPIs, matrix, top breached groups, stuck list and unfulfillable SKUs. Memoised: recalculates
 * only when the data or filters change.
 */
export default memo(Handover);

function Handover(p: { data: SlaPayload; rows: OrderRow[]; cleared: OrderRow[]; filters: string }) {
  const { data, rows } = p;
  const nowMin = toMin(data.nowIst);
  const dataMin = data.dataUpdatedAt ? toMin(data.dataUpdatedAt) : nowMin;
  const isToday = data.date === data.nowIst.slice(0, 10);

  const by = (row: RowKey, f: (o: OrderRow) => boolean = () => true) => rows.filter((o) => o.row === row && f(o)).length;
  const today = rows.filter((o) => o.row === "CPT15" || o.row === "CPT18" || o.row === "CPT22");
  const cnt = (xs: OrderRow[], s: string) => xs.filter((o) => o.state === s).length;
  const met = cnt(today, "Met");
  const resolved = met + cnt(today, "Late RTS") + cnt(today, "Breached");
  const backlog = rows.filter((o) => o.row === "BACKLOG");
  const blBreach = cnt(backlog, "Breached") + cnt(backlog, "Late RTS");
  const ageing = backlogAgeing(rows, data.date);
  const all = [...rows, ...p.cleared];
  const next = isToday ? projectNextCpt(all, data.date, nowMin, dataMin) : null;
  const roll = next ? rollUp(projectByFacility(all, data.date, nowMin, dataMin)) : null;

  const kpis: [string, string, string?][] = [
    ["Packages in today's CPTs", n(today.length), `${n(met)} met`],
    ["Today's CPTs on track", pct(met, resolved), `${n(resolved)} resolved`],
    ["Overall SLA incl. backlog", pct(met, resolved + blBreach)],
    ["Breached (incl. late RTS)", n(cnt(rows, "Breached") + cnt(rows, "Late RTS")), `${n(cnt(rows, "Breached"))} still pending`],
    ["Carry-forward backlog", n(backlog.length), ageing.map((c, i) => `${ageLabel(i + 1)} ${n(c)}`).join(" · ")],
    ["Unfulfillable", n(cnt(rows, "Unfulfillable"))],
    ["At risk", n(cnt(rows, "At risk"))],
    ["Unverified", n(cnt(rows, "Unverified"))],
    ["Under future TAT", n(by("FUTURE"))],
  ];
  if (next && roll) kpis.splice(7, 0, [`Projected to miss ${next.cptLabel}`, n(roll.miss), roll.status]);

  const stages = STAGES.map((s, i) => ({ s, i }));
  const facBars = breachBars(rows, "facility").slice(0, HANDOVER_LIMITS.groups);
  const chBars = breachBars(rows, "channel").slice(0, HANDOVER_LIMITS.groups);
  const stuck = rows
    .filter((o) => isStuck(o, dataMin))
    .map((o) => ({ o, m: inStageMins(o, dataMin) }))
    .sort((a, b) => (b.m ?? 0) - (a.m ?? 0));
  const short_ = skuShortage(rows);

  return (
    <section className="handover" aria-hidden>
      <header className="ho-head">
        <div>
          <h1>Shift handover · Frido Dispatch Pulse</h1>
          <div>
            CPT date <b>{data.date}</b> · data last updated <b>{short(data.dataUpdatedAt)}</b> · printed <b>{short(data.nowIst)}</b> IST
          </div>
          <div>Filters: {p.filters || "none (all packages)"}</div>
        </div>
      </header>

      <div className="ho-kpis">
        {kpis.map(([k, v, s]) => (
          <div key={k}>
            <span>{k}</span>
            <b>{v}</b>
            {s && <small>{s}</small>}
          </div>
        ))}
      </div>

      <h2>Pendency by CPT window × stage</h2>
      <table className="ho-t">
        <thead>
          <tr>
            <th>Row</th>
            {stages.map(({ s }) => (
              <th key={s}>{s}</th>
            ))}
            <th>Total</th>
            <th>Breached</th>
          </tr>
        </thead>
        <tbody>
          {MATRIX_ROWS.map((r) => (
            <tr key={r.key}>
              <td>{r.label}</td>
              {stages.map(({ s, i }) => (
                <td key={s}>{nz(by(r.key, (o) => o.stageRank === i))}</td>
              ))}
              <td>
                <b>{n(by(r.key))}</b>
              </td>
              <td>{nz(by(r.key, (o) => o.state === "Breached" || o.state === "Late RTS"))}</td>
            </tr>
          ))}
        </tbody>
      </table>

      <div className="ho-2">
        {[
          ["Top breached facilities", facBars],
          ["Top breached channels", chBars],
        ].map(([title, bars]) => (
          <div key={title as string}>
            <h2>{title as string}</h2>
            <table className="ho-t">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Breached</th>
                  <th>Still pending</th>
                  <th>Due</th>
                </tr>
              </thead>
              <tbody>
                {(bars as ReturnType<typeof breachBars>).map((b) => (
                  <tr key={b.key}>
                    <td>{b.key}</td>
                    <td>{n(b.pending + b.late)}</td>
                    <td>{n(b.pending)}</td>
                    <td>{n(b.volume)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>

      <h2>
        Stuck packages ({n(stuck.length)}
        {stuck.length > HANDOVER_LIMITS.stuck ? `, longest ${HANDOVER_LIMITS.stuck} shown` : ""})
      </h2>
      <table className="ho-t">
        <thead>
          <tr>
            <th>Package / order</th>
            <th>Facility</th>
            <th>Channel</th>
            <th>Stage</th>
            <th>In stage for</th>
            <th>CPT</th>
          </tr>
        </thead>
        <tbody>
          {stuck.slice(0, HANDOVER_LIMITS.stuck).map(({ o, m }) => (
            <tr key={o.code}>
              <td>{o.pkgCode ?? o.displayCode}</td>
              <td>{o.facility}</td>
              <td>{o.channel}</td>
              <td>{o.stageRank < RTS_RANK ? o.stage : ""}</td>
              <td>{dur(m)}</td>
              <td>{short(o.cptAt)}</td>
            </tr>
          ))}
          {!stuck.length && (
            <tr>
              <td colSpan={6}>None.</td>
            </tr>
          )}
        </tbody>
      </table>

      <h2>
        Unfulfillable SKUs ({n(short_.length)}
        {short_.length > HANDOVER_LIMITS.skus ? `, top ${HANDOVER_LIMITS.skus} shown` : ""})
      </h2>
      <table className="ho-t">
        <thead>
          <tr>
            <th>SKU</th>
            <th>Sub-category</th>
            <th>Facility</th>
            <th>Packages blocked</th>
            <th>Oldest CPT</th>
          </tr>
        </thead>
        <tbody>
          {short_.slice(0, HANDOVER_LIMITS.skus).map((r) => (
            <tr key={`${r.sku}|${r.facility}`}>
              <td>{r.sku}</td>
              <td>{r.subCategory}</td>
              <td>{r.facility}</td>
              <td>{n(r.packages)}</td>
              <td>{short(r.oldestCpt)}</td>
            </tr>
          ))}
          {!short_.length && (
            <tr>
              <td colSpan={5}>None.</td>
            </tr>
          )}
        </tbody>
      </table>
    </section>
  );
}
