"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { toMin } from "@/lib/classify";
import { CARD_PAGE, RTS_RANK } from "@/lib/config";
import type { OrderRow, SlaState } from "@/lib/types";
import { inStageMins, isStuck } from "@/lib/views";

/* ---------- small helpers ---------- */

const fmtShort = (s: string | null) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11, 16)}` : "");
function dur(mins: number | null): string {
  if (mins == null) return "";
  const m = Math.max(0, Math.round(mins));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m % 60}m`;
  return `${m % 60}m`;
}

const STATE_META: Record<SlaState, { cls: string; icon: string }> = {
  Breached: { cls: "crit", icon: "✕" },
  "Late RTS": { cls: "serious", icon: "!" },
  Unverified: { cls: "serious", icon: "?" },
  "At risk": { cls: "warn", icon: "⚠" },
  Unfulfillable: { cls: "crit", icon: "⊘" },
  Open: { cls: "muted", icon: "○" },
  Met: { cls: "good", icon: "✓" },
};
export function StateChip({ s }: { s: SlaState }) {
  const m = STATE_META[s];
  return (
    <span className={`chip ${m.cls}`}>
      <span aria-hidden>{m.icon}</span>
      {s}
    </span>
  );
}

function CopyBtn({ text, what }: { text: string; what: string }) {
  const [ok, setOk] = useState(false);
  return (
    <button
      className={`copy ${ok ? "ok" : ""}`}
      aria-label={`Copy ${what} ${text}`}
      title={`Copy ${what}`}
      onClick={async (e) => {
        e.stopPropagation();
        try {
          await navigator.clipboard.writeText(text);
          setOk(true);
          setTimeout(() => setOk(false), 1200);
        } catch {}
      }}
    >
      {ok ? "✓" : "⧉"}
    </button>
  );
}

/** First value as a chip, the rest as "+N" (all of them on hover). */
function Chips({ vs }: { vs: string[] }) {
  if (!vs.length) return <span className="dim">—</span>;
  return (
    <span className="chips" title={vs.join(", ")}>
      <span className="tag">{vs[0]}</span>
      {vs.length > 1 && <span className="tag more">+{vs.length - 1}</span>}
    </span>
  );
}

/* ---------- columns ---------- */

type Ctx = { nowMin: number; dataMin: number };
type Col = {
  id: string;
  label: string;
  sortKey?: keyof OrderRow;
  sortDir?: 1 | -1; // first click direction
  num?: boolean;
  hidden?: boolean; // hidden by default
  cell: (o: OrderRow, c: Ctx) => React.ReactNode;
};

const COLS: Col[] = [
  {
    id: "pkg",
    label: "Package",
    sortKey: "code",
    cell: (o) =>
      o.pkgCode ? (
        <span className="codecell">
          <span className="mono">{o.pkgCode}</span>
          <CopyBtn text={o.pkgCode} what="package code" />
        </span>
      ) : (
        <span className="dim">no package</span>
      ),
  },
  {
    id: "order",
    label: "Order",
    sortKey: "displayCode",
    cell: (o) => (
      <span className="codecell" title={`Sale order: ${o.orderCode}`}>
        <span className="mono">{o.displayCode}</span>
        <CopyBtn text={o.displayCode} what="order code" />
      </span>
    ),
  },
  { id: "state", label: "SLA status", sortKey: "state", cell: (o) => <StateChip s={o.state} /> },
  { id: "late", label: "Late by", sortKey: "minsLate", sortDir: -1, num: true, cell: (o) => dur(o.minsLate) },
  { id: "cpt", label: "CPT", sortKey: "cptAt", cell: (o) => fmtShort(o.cptAt) },
  {
    id: "stage",
    label: "Stage",
    sortKey: "stageRank",
    cell: (o, c) => (
      <>
        {o.stage}
        {isStuck(o, c.dataMin) && (
          <span className="chip serious" style={{ marginLeft: 6 }} title="Stuck: in this stage too long">
            ⏱
          </span>
        )}
      </>
    ),
  },
  {
    id: "inStage",
    label: "In stage for",
    sortKey: "stageUpdatedAt", // oldest update = longest wait
    sortDir: 1,
    num: true,
    cell: (o, c) => (o.stageRank > 0 && o.stageRank < RTS_RANK ? dur(inStageMins(o, c.dataMin)) : ""),
  },
  {
    id: "channel",
    label: "Channel",
    sortKey: "channel",
    cell: (o) => (
      <>
        <span title={`Unicommerce: ${o.channelRaw}`}>{o.channel}</span> <span className="dim">· {o.group}</span>
      </>
    ),
  },
  {
    id: "facility",
    label: "Facility",
    sortKey: "facility",
    cell: (o) => (
      <span title={`${o.facilityCode} · ${o.location}`}>
        {o.facility} <span className="dim">· {o.location}</span>
      </span>
    ),
  },
  { id: "cat", label: "Category", sortKey: "categories", cell: (o) => <Chips vs={o.categories} /> },
  { id: "sub", label: "Sub-category", sortKey: "subCategories", cell: (o) => <Chips vs={o.subCategories} /> },
  {
    id: "sku",
    label: "SKU",
    sortKey: "skus",
    cell: (o) => (
      <span className="mono sku" title={o.skus}>
        {o.skus}
      </span>
    ),
  },
  { id: "rts", label: "RTS at", sortKey: "rtsAt", cell: (o) => fmtShort(o.rtsAt) },
  {
    id: "ref",
    label: "CPT ref. time",
    sortKey: "createdAt",
    hidden: true,
    cell: (o) => (
      <span title={`Order created ${fmtShort(o.orderCreatedAt)}`}>
        {fmtShort(o.createdAt)} <span className="dim">· {o.basis === "Item updated" ? "updated" : "order"}</span>
      </span>
    ),
  },
  {
    id: "tat",
    label: "Fulfillment TAT",
    sortKey: "fulfillmentTat",
    hidden: true,
    cell: (o, c) => (
      <>
        {fmtShort(o.fulfillmentTat)}
        {o.fulfillmentTat && o.stageRank < 7 && toMin(o.fulfillmentTat) < c.nowMin ? (
          <span className="chip serious" style={{ marginLeft: 6 }}>
            ! TAT passed
          </span>
        ) : null}
      </>
    ),
  },
  { id: "items", label: "Items", sortKey: "items", num: true, hidden: true, cell: (o) => o.items },
  {
    id: "uc",
    label: "Unicommerce status",
    sortKey: "statuses",
    hidden: true,
    cell: (o) => (
      <span className="dim clip" title={o.statuses}>
        {o.statuses}
      </span>
    ),
  },
];

const COL_KEY = "orders-cols-v1";
const ROW_H = 36; // must match .orders td height in globals.css
const OVERSCAN = 12;

function useNarrow(px = 700) {
  const [narrow, setNarrow] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia(`(max-width: ${px}px)`);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [px]);
  return narrow;
}

/**
 * Package details table. Every matching row is reachable: only the rows on screen are rendered
 * (fixed row height), so thousands of packages scroll smoothly. Phones get cards instead.
 */
export default function OrdersTable(p: {
  rows: OrderRow[];
  nowMin: number;
  dataMin: number;
  sort: { key: keyof OrderRow; dir: 1 | -1 };
  onSort: (key: keyof OrderRow, firstDir: 1 | -1) => void;
  tools?: React.ReactNode; // search / count / export, shown in one row with the Columns menu
}) {
  const ctx: Ctx = { nowMin: p.nowMin, dataMin: p.dataMin };
  const narrow = useNarrow();

  // Column choice, saved per browser.
  const [shown, setShown] = useState<Set<string>>(() => new Set(COLS.filter((c) => !c.hidden).map((c) => c.id)));
  useEffect(() => {
    try {
      const s = JSON.parse(localStorage.getItem(COL_KEY) ?? "null");
      if (Array.isArray(s)) setShown(new Set(s.filter((id) => COLS.some((c) => c.id === id))));
    } catch {}
  }, []);
  const toggle = (id: string) =>
    setShown((cur) => {
      const next = new Set(cur);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      if (!next.size) return cur;
      localStorage.setItem(COL_KEY, JSON.stringify([...next]));
      return next;
    });
  const cols = COLS.filter((c) => shown.has(c.id));
  const [colsOpen, setColsOpen] = useState(false);

  // Virtual window
  const box = useRef<HTMLDivElement>(null);
  const [scroll, setScroll] = useState({ top: 0, h: 600 });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    el.scrollTop = 0;
    setScroll({ top: 0, h: el.clientHeight });
  }, [p.rows, narrow]);
  const first = Math.max(0, Math.floor(scroll.top / ROW_H) - OVERSCAN);
  const last = Math.min(p.rows.length, Math.ceil((scroll.top + scroll.h) / ROW_H) + OVERSCAN);

  const [cards, setCards] = useState(CARD_PAGE);
  useEffect(() => setCards(CARD_PAGE), [p.rows]);

  const colsMenu = (
    <div className="cols-menu">
      <button className="btn" onClick={() => setColsOpen((v) => !v)} aria-expanded={colsOpen}>
        Columns ({cols.length}/{COLS.length}) ▾
      </button>
      {colsOpen && (
        <div className="ms-pop cols-pop" onMouseLeave={() => setColsOpen(false)}>
          {COLS.map((c) => (
            <label key={c.id} className="ms-opt">
              <input type="checkbox" checked={shown.has(c.id)} onChange={() => toggle(c.id)} />
              <span>{c.label}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );

  if (narrow)
    return (
      <>
        <div className="tools">{p.tools}</div>
        <div className="ocards">
          {p.rows.slice(0, cards).map((o) => (
            <div key={o.code} className="ocard">
              <div className="ocard-h">
                {COLS[0].cell(o, ctx)}
                <StateChip s={o.state} />
              </div>
              <div className="ocard-g">
                <span>Order</span>
                {COLS[1].cell(o, ctx)}
                <span>CPT</span>
                <span>
                  {fmtShort(o.cptAt)}
                  {o.minsLate ? <b className="late"> · late {dur(o.minsLate)}</b> : null}
                </span>
                <span>Stage</span>
                <span>
                  {o.stage}
                  {o.stageRank > 0 && o.stageRank < RTS_RANK && o.stageUpdatedAt ? <span className="dim"> · {dur(inStageMins(o, p.dataMin))}</span> : null}
                </span>
                <span>Facility</span>
                <span>{o.facility}</span>
                <span>Channel</span>
                <span>{o.channel}</span>
              </div>
            </div>
          ))}
        </div>
        {!p.rows.length && <div className="empty">No packages match.</div>}
        {p.rows.length > cards && (
          <div style={{ marginTop: 10, textAlign: "center" }}>
            <button className="btn" onClick={() => setCards((c) => c + CARD_PAGE)}>
              Show more ({(p.rows.length - cards).toLocaleString("en-IN")} remaining)
            </button>
          </div>
        )}
      </>
    );

  return (
    <>
      <div className="tools">
        {p.tools}
        {colsMenu}
      </div>
      <div className="orders" ref={box} onScroll={(e) => setScroll({ top: e.currentTarget.scrollTop, h: e.currentTarget.clientHeight })}>
        <table>
          <thead>
            <tr>
              {cols.map((c) => (
                <th
                  key={c.id}
                  className={c.num ? "num" : ""}
                  onClick={() => c.sortKey && p.onSort(c.sortKey, c.sortDir ?? 1)}
                  aria-sort={p.sort.key === c.sortKey ? (p.sort.dir === 1 ? "ascending" : "descending") : undefined}
                >
                  {c.label}
                  {p.sort.key === c.sortKey ? (p.sort.dir === 1 ? " ▲" : " ▼") : ""}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {first > 0 && <tr className="spacer" style={{ height: first * ROW_H }} aria-hidden />}
            {p.rows.slice(first, last).map((o) => (
              <tr key={o.code}>
                {cols.map((c) => (
                  <td key={c.id} className={c.num ? "num" : ""}>
                    {c.cell(o, ctx)}
                  </td>
                ))}
              </tr>
            ))}
            {last < p.rows.length && <tr className="spacer" style={{ height: (p.rows.length - last) * ROW_H }} aria-hidden />}
          </tbody>
        </table>
        {!p.rows.length && <div className="empty">No packages match.</div>}
      </div>
    </>
  );
}
