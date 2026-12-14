"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { KpiAt } from "@/lib/history";
import type { DayPoint } from "@/lib/historyCalc";
import Spark from "./Spark";
import { toMin } from "@/lib/classify";
import {
  AT_RISK_MINUTES,
  CHANNEL_GROUP_ORDER,
  CPT_SLOTS,
  FUTURE_TAT_FROM,
  PROJECTION_WINDOW_MINUTES,
  REFRESH_MINUTES,
  RTS_RANK,
  SLA_TARGET_PCT,
  SLA_WARN_PCT,
  STAGES,
  TV_REFRESH_MINUTES,
  STUCK_HOURS,
  VERSION_POLL_SECONDS,
} from "@/lib/config";
import { projectNextCpt } from "@/lib/projection";
import type { OrderRow, RowKey, SlaPayload, SlaState, SlaWire } from "@/lib/types";
import { DEFAULT_TAB, fromQuery, toQuery, type CellSel, type Tab, type ViewState } from "@/lib/urlState";
import { decode } from "@/lib/wire";
import {
  ageLabel,
  backlogAge,
  backlogAgeing,
  facilityHeat,
  hourlyFlow,
  inStageMins,
  isStuck,
  projectByFacility,
  rollUp,
  skuShortage,
} from "@/lib/views";
import BreachChart from "./BreachChart";
import DataQualityPanel, { qualityIssueCount } from "./DataQualityPanel";
import FacilityHeatmap from "./FacilityHeatmap";
import FlowChart from "./FlowChart";
import MultiSelect from "./MultiSelect";
import NextCptStrip from "./NextCptStrip";
import FreshnessBanner from "./FreshnessBanner";
import Handover from "./Handover";
import Logo from "./Logo";
import OrdersTable from "./OrdersTable";
import SavedViews from "./SavedViews";
import ShortagePanel from "./ShortagePanel";
import StuckPanel from "./StuckPanel";
import ThemeToggle from "./ThemeToggle";

/* ---------- helpers ---------- */

const ROWS: { key: RowKey; label: string; window: string; cptTime?: string; start?: string; startDayOffset?: number }[] = [
  { key: "BACKLOG", label: "Carry-forward backlog", window: "Earlier CPTs, still not RTS" },
  ...CPT_SLOTS.map((s) => ({
    key: s.key as RowKey,
    label: s.label,
    window: s.window,
    cptTime: s.cptTime,
    start: s.start,
    startDayOffset: s.startDayOffset,
  })),
  { key: "FUTURE", label: "Under future TAT", window: `After ${FUTURE_TAT_FROM} → next day CPT 15:00`, start: FUTURE_TAT_FROM, startDayOffset: 0 },
];

const addDays = (d: string, n: number) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
};
const fmtN = (n: number) => n.toLocaleString("en-IN");
const pct = (num: number, den: number) => (den ? (num / den) * 100 : null);
const slaTone = (p: number | null) => (p == null ? undefined : p >= SLA_TARGET_PCT ? "good" : p >= SLA_WARN_PCT ? "warn" : "crit");

const TABS: { key: Tab; label: string; test: (o: OrderRow, dataMin: number) => boolean }[] = [
  { key: "breached", label: "Breached", test: (o) => o.state === "Breached" || o.state === "Late RTS" },
  { key: "unverified", label: "Unverified (needs fresh data)", test: (o) => o.state === "Unverified" },
  { key: "atrisk", label: "At risk", test: (o) => o.state === "At risk" },
  { key: "stuck", label: "⏱ Stuck", test: (o, dataMin) => isStuck(o, dataMin) },
  { key: "unfulfillable", label: "Unfulfillable", test: (o) => o.state === "Unfulfillable" },
  { key: "pending", label: "All pending (not RTS)", test: (o) => o.stageRank < RTS_RANK },
  { key: "all", label: "All packages", test: () => true },
];
const stuckRule = Object.entries(STUCK_HOURS)
  .map(([r, h]) => `${STAGES[+r]} ≥ ${h}h`)
  .join(", ");

function dur(mins: number | null): string {
  if (mins == null) return "";
  const m = Math.max(0, Math.round(mins));
  const d = Math.floor(m / 1440);
  const h = Math.floor((m % 1440) / 60);
  const mm = m % 60;
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${mm}m`;
  return `${mm}m`;
}

const fmtShort = (s: string | null) => (s ? `${s.slice(8, 10)}/${s.slice(5, 7)} ${s.slice(11)}` : "");
const fmtDate = (d: string) =>
  new Date(`${d}T00:00:00Z`).toLocaleDateString("en-IN", { weekday: "short", day: "2-digit", month: "short", timeZone: "UTC" });

/** Multi-select match: empty selection = All. */
const pick = (sel: string[], v: string) => !sel.length || sel.includes(v);
const pickAny = (sel: string[], vs: string[]) => !sel.length || vs.some((v) => sel.includes(v));

const uniq = (xs: string[]) => [...new Set(xs.filter(Boolean))].sort((a, b) => a.localeCompare(b));


function downloadCsv(rows: OrderRow[], name: string, dataMin: number) {
  const cols: [string, (o: OrderRow) => string | number | null][] = [
    ["Shipping Package Code", (o) => o.pkgCode ?? "(no package)"],
    ["Order", (o) => o.displayCode],
    ["Sale Order Code", (o) => o.orderCode],
    ["Channel", (o) => o.channel],
    ["Unicommerce Channel", (o) => o.channelRaw],
    ["Channel Group", (o) => o.group],
    ["Facility", (o) => o.facility],
    ["Facility Code", (o) => o.facilityCode],
    ["Location", (o) => o.location],
    ["Category", (o) => o.categories.join(" | ")],
    ["Sub-category", (o) => o.subCategories.join(" | ")],
    ["SKUs", (o) => o.skus],
    ["Items", (o) => o.items],
    ["Order Created", (o) => o.orderCreatedAt],
    ["CPT Reference Time", (o) => o.createdAt],
    ["CPT Basis", (o) => o.basis],
    ["CPT", (o) => o.cptAt],
    ["Stage", (o) => o.stage],
    ["Stage Updated At", (o) => o.stageUpdatedAt],
    ["In Stage For (min, to data time)", (o) => (o.stageRank > 0 && o.stageRank < RTS_RANK ? inStageMins(o, dataMin) : null)],
    ["Blocked SKUs", (o) => (o.blocked ?? []).map(([s]) => s).join(" | ")],
    ["SLA Status", (o) => o.state],
    ["Late By (min)", (o) => o.minsLate],
    ["RTS At", (o) => o.rtsAt],
    ["Fulfillment TAT", (o) => o.fulfillmentTat],
    ["Unicommerce Status (item / package)", (o) => o.statuses],
    ["Courier", (o) => o.courier],
  ];
  const esc = (v: unknown) => {
    const s = v == null ? "" : String(v);
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const csv = [cols.map((c) => c[0]).join(","), ...rows.map((o) => cols.map((c) => esc(c[1](o))).join(","))].join("\n");
  const url = URL.createObjectURL(new Blob(["﻿" + csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

/* ---------- component ---------- */

export default function Dashboard() {
  const [date, setDate] = useState<string>("");
  const [data, setData] = useState<SlaPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Multi-select filters: empty array = All
  const [group, setGroup] = useState<string[]>([]);
  const [channel, setChannel] = useState<string[]>([]);
  const [facility, setFacility] = useState<string[]>([]);
  const [location, setLocation] = useState<string[]>([]);
  const [category, setCategory] = useState<string[]>([]);
  const [sub, setSub] = useState<string[]>([]);

  const [cellSel, setCellSel] = useState<CellSel | null>(null);
  const [tab, setTab] = useState<Tab>(DEFAULT_TAB);
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<{ key: keyof OrderRow; dir: 1 | -1 }>({ key: "minsLate", dir: -1 });
  const [qualityOpen, setQualityOpen] = useState(false);
  const [backlogOpen, setBacklogOpen] = useState(false);

  const load = useCallback(
    async (force = false) => {
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        if (date) qs.set("date", date);
        if (force) qs.set("refresh", "1");
        const res = await fetch(`/api/sla?${qs}`, { cache: "no-store" });
        const body = await res.json();
        if (!res.ok) throw new Error(body.error || `HTTP ${res.status}`);
        setData(decode(body as SlaWire));
        if (!date) setDate((body as SlaWire).date);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        setLoading(false);
      }
    },
    [date],
  );

  /* ---------- view ⇄ URL (shareable links, saved views) ---------- */
  const [tv, setTv] = useState(false); // ?tv=1 wall-screen mode
  const [ready, setReady] = useState(false); // URL read; nothing loads before, so a shared date isn't fetched twice
  const applyView = useCallback((v: ViewState, opts: { keepDate?: boolean } = {}) => {
    if (!opts.keepDate && v.date) setDate(v.date);
    setGroup(v.filters.group);
    setChannel(v.filters.channel);
    setLocation(v.filters.location);
    setFacility(v.filters.facility);
    setCategory(v.filters.category);
    setSub(v.filters.sub);
    setTab(v.tab);
    setCellSel(v.cell);
    setSearch(v.q);
  }, []);
  useEffect(() => {
    const v = fromQuery(window.location.search);
    applyView(v);
    setTv(!!v.tv);
    setReady(true);
  }, [applyView]);

  const todayStr = data?.nowIst.slice(0, 10);
  const view: ViewState = useMemo(
    () => ({ date, filters: { group, channel, location, facility, category, sub }, tab, cell: cellSel, q: search, tv }),
    [date, group, channel, location, facility, category, sub, tab, cellSel, search, tv],
  );
  // Keep the address bar in step (today's date left out, so a bookmark keeps showing "today").
  useEffect(() => {
    if (!ready) return;
    const qs = toQuery(view, { withDate: !!date && date !== todayStr });
    const next = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
    if (next !== `${window.location.pathname}${window.location.search}`) window.history.replaceState(null, "", next);
  }, [view, ready, date, todayStr]);
  const [copied, setCopied] = useState(false);
  const copyLink = async () => {
    // The copied link always pins the date, so it shows the same day whenever it's opened.
    const url = `${window.location.origin}${window.location.pathname}?${toQuery(view, { withDate: true })}`;
    try {
      await navigator.clipboard.writeText(url);
    } catch {
      window.prompt("Copy this link:", url);
    }
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  useEffect(() => {
    if (ready) load();
  }, [load, ready]);
  useEffect(() => {
    if (!ready) return;
    const id = setInterval(() => load(), (tv ? TV_REFRESH_MINUTES : REFRESH_MINUTES) * 60000);
    return () => clearInterval(id);
  }, [load, ready, tv]);

  // Keyboard: "/" jumps to the package search, Esc clears the matrix-cell selection.
  const searchRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = !!el && (el.tagName === "INPUT" || el.tagName === "TEXTAREA" || el.tagName === "SELECT" || el.isContentEditable);
      if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey && !e.altKey) {
        e.preventDefault();
        searchRef.current?.focus();
        searchRef.current?.scrollIntoView({ block: "center", behavior: "smooth" });
      } else if (e.key === "Escape") {
        setCellSel(null);
        if (typing) el?.blur();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // New upload → reload within ~1 min on every open screen (cheap poll; the full refresh stays at 15 min).
  const seenStamp = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const check = async () => {
      if (document.hidden) return;
      try {
        const { stamp } = (await (await fetch("/api/version", { cache: "no-store" })).json()) as { stamp: string | null };
        if (seenStamp.current === undefined) seenStamp.current = stamp;
        else if (stamp !== seenStamp.current) {
          seenStamp.current = stamp;
          load();
        }
      } catch {}
    };
    check();
    const id = setInterval(check, VERSION_POLL_SECONDS * 1000);
    return () => clearInterval(id);
  }, [load]);

  // CLEARED rows (backlog that reached RTS today) only feed throughput: rates and the flow chart.
  const { orders, cleared } = useMemo(() => {
    const all = data?.orders ?? [];
    return { orders: all.filter((o) => o.row !== "CLEARED"), cleared: all.filter((o) => o.row === "CLEARED") };
  }, [data]);

  // Filter options cascade from the group/channel choice.
  const opts = useMemo(() => {
    const inGroup = orders.filter((o) => pick(group, o.group));
    return {
      groups: CHANNEL_GROUP_ORDER.filter((g) => orders.some((o) => o.group === g)),
      channels: uniq(inGroup.map((o) => o.channel)),
      locations: uniq(orders.map((o) => o.location)),
      facilities: uniq(orders.filter((o) => pick(location, o.location)).map((o) => o.facility)),
      categories: uniq(orders.flatMap((o) => o.categories)),
      subs: uniq(
        orders
          .filter((o) => pickAny(category, o.categories))
          .flatMap((o) => o.subCategories),
      ),
    };
  }, [orders, group, category, location]);

  // When a parent filter narrows the options, drop child selections that no longer exist.
  useEffect(() => {
    const prune = (set: (f: (v: string[]) => string[]) => void, valid: string[]) =>
      set((v) => (v.every((x) => valid.includes(x)) ? v : v.filter((x) => valid.includes(x))));
    if (!orders.length) return;
    prune(setChannel, opts.channels);
    prune(setFacility, opts.facilities);
    prune(setSub, opts.subs);
  }, [opts, orders.length]);

  const activeFilters = [group, channel, location, facility, category, sub].filter((f) => f.length).length;

  /** Every filter except Facility (the next-CPT strip lists all facilities and highlights the chosen ones). */
  const matchNoFacility = useCallback(
    (o: OrderRow) =>
      pick(group, o.group) &&
      pick(channel, o.channel) &&
      pick(location, o.location) &&
      pickAny(category, o.categories) &&
      pickAny(sub, o.subCategories),
    [group, channel, location, category, sub],
  );
  const filtered = useMemo(() => orders.filter((o) => matchNoFacility(o) && pick(facility, o.facility)), [orders, matchNoFacility, facility]);
  const clearedFiltered = useMemo(() => cleared.filter((o) => matchNoFacility(o) && pick(facility, o.facility)), [cleared, matchNoFacility, facility]);

  const nowMin = data ? toMin(data.nowIst) : 0;
  const dataMin = data?.dataUpdatedAt ? toMin(data.dataUpdatedAt) : nowMin;
  // Live clock (IST) for the header, freshness banner and countdowns. The payload's nowIst is
  // fixed when the server built it (cached up to 15 min); classifications still use that.
  const [tick, setTick] = useState(() => Date.now());
  useEffect(() => {
    const id = setInterval(() => setTick(Date.now()), 30000);
    return () => clearInterval(id);
  }, []);
  const liveIst = new Date(tick + 330 * 60000).toISOString().slice(0, 16).replace("T", " ");
  const liveMin = toMin(liveIst);
  const staleMins = liveMin - dataMin;

  /* KPIs — one pass: counts by matrix row × SLA state */
  const kpi = useMemo(() => {
    const c: Record<string, Record<string, number>> = {};
    for (const o of filtered) {
      const r = (c[o.row] ??= {});
      r[o.state] = (r[o.state] ?? 0) + 1;
      r.total = (r.total ?? 0) + 1;
    }
    const get = (row: RowKey, s: string) => c[row]?.[s] ?? 0;
    const sumCpt = (s: string) => get("CPT15", s) + get("CPT18", s) + get("CPT22", s);
    const sumAll = (s: string) => (["BACKLOG", "CPT15", "CPT18", "CPT22", "FUTURE"] as RowKey[]).reduce((n, r) => n + get(r, s), 0);
    const today = { total: sumCpt("total"), met: sumCpt("Met"), late: sumCpt("Late RTS"), breached: sumCpt("Breached") };
    const todayResolved = today.met + today.late + today.breached;
    const backlog = {
      total: get("BACKLOG", "total"),
      breached: get("BACKLOG", "Breached"),
      late: get("BACKLOG", "Late RTS"),
      unful: get("BACKLOG", "Unfulfillable"),
      unverified: get("BACKLOG", "Unverified"),
    };
    const overallDen = todayResolved + backlog.breached + backlog.late;
    return {
      byRow: { CPT15: get("CPT15", "total"), CPT18: get("CPT18", "total"), CPT22: get("CPT22", "total") },
      today,
      todayResolved,
      todayPct: pct(today.met, todayResolved),
      overallDen,
      overallPct: pct(today.met, overallDen),
      backlog,
      breachedPending: sumAll("Breached"),
      lateRts: sumAll("Late RTS"),
      breached: sumAll("Breached") + sumAll("Late RTS"),
      atRisk: sumAll("At risk"),
      unverified: sumAll("Unverified"),
      unful: sumAll("Unfulfillable"),
      unfulToday: sumCpt("Unfulfillable"),
      unfulFuture: get("FUTURE", "Unfulfillable"),
      future: get("FUTURE", "total"),
    };
  }, [filtered]);

  /*
   * Matrix — one pass. Row ids: the RowKey, plus "BACKLOG#<age>" for the backlog ageing sub-rows.
   * Per row id: packages, count by stage, stuck count by stage, count by SLA state.
   */
  const matrix = useMemo(() => {
    type R = { list: OrderRow[]; byStage: number[]; stuck: number[]; state: Record<string, number> };
    const m = new Map<string, R>();
    const at = (id: string) => {
      let r = m.get(id);
      if (!r) m.set(id, (r = { list: [], byStage: STAGES.map(() => 0), stuck: STAGES.map(() => 0), state: {} }));
      return r;
    };
    const add = (id: string, o: OrderRow, stuck: boolean) => {
      const r = at(id);
      r.list.push(o);
      r.byStage[o.stageRank]++;
      if (stuck) r.stuck[o.stageRank]++;
      r.state[o.state] = (r.state[o.state] ?? 0) + 1;
    };
    for (const o of filtered) {
      const stuck = isStuck(o, dataMin);
      add(o.row, o, stuck);
      add("TOTAL", o, stuck);
      if (o.row === "BACKLOG" && data) add(`BACKLOG#${backlogAge(o, data.date)}`, o, stuck);
    }
    return { get: (id: string) => m.get(id) ?? at(id) };
  }, [filtered, dataMin, data]);

  const rowCptMin = (r: { key: RowKey; cptTime?: string }) =>
    r.key === "BACKLOG" ? -Infinity : r.cptTime && data ? toMin(`${data.date} ${r.cptTime}`) : Infinity;

  const inSel = useCallback(
    (o: OrderRow) =>
      !cellSel ||
      ((cellSel.row == null || o.row === cellSel.row) &&
        (cellSel.stage == null || o.stageRank === cellSel.stage) &&
        (cellSel.facility == null || o.facility === cellSel.facility) &&
        (cellSel.age == null || (o.row === "BACKLOG" && !!data && backlogAge(o, data.date) === cellSel.age))),
    [cellSel, data],
  );

  /* Order table */
  const tableRows = useMemo(() => {
    const t = TABS.find((x) => x.key === tab)!;
    const q = search.trim().toLowerCase();
    const rows = filtered.filter(
      (o) =>
        t.test(o, dataMin) &&
        inSel(o) &&
        (!q ||
          o.displayCode.toLowerCase().includes(q) ||
          o.code.toLowerCase().includes(q) ||
          o.orderCode.toLowerCase().includes(q) ||
          o.skus.toLowerCase().includes(q) ||
          o.channel.toLowerCase().includes(q) ||
          o.channelRaw.toLowerCase().includes(q)),
    );
    const { key, dir } = sort;
    return rows.sort((a, b) => {
      const av = a[key] as unknown;
      const bv = b[key] as unknown;
      if (av == null && bv == null) return 0;
      if (av == null) return 1;
      if (bv == null) return -1;
      if (typeof av === "number" && typeof bv === "number") return (av - bv) * dir;
      return String(av).localeCompare(String(bv)) * dir;
    });
  }, [filtered, tab, inSel, search, sort, dataMin]);

  const tabCounts = useMemo(() => {
    const c: Record<string, number> = {};
    for (const o of filtered) for (const t of TABS) if (t.test(o, dataMin)) c[t.key] = (c[t.key] ?? 0) + 1;
    return c;
  }, [filtered, dataMin]);

  const pickCell = (row?: RowKey, stage?: number, extra: Omit<CellSel, "row" | "stage"> = {}) => {
    setCellSel({ row, stage, ...extra });
    setTab(stage == null || stage >= RTS_RANK ? "all" : stage === 0 ? "unfulfillable" : "pending");
    document.getElementById("orders")?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const resetFilters = () => {
    setGroup([]);
    setChannel([]);
    setLocation([]);
    setFacility([]);
    setCategory([]);
    setSub([]);
    setCellSel(null);
  };

  const sortBy = (key: keyof OrderRow, firstDir: 1 | -1) =>
    setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: firstDir }));

  const isToday = data ? data.date === data.nowIst.slice(0, 10) : false;

  /* Projected miss for the next CPT (today only). Backlog cleared today counts towards the RTS rate. */
  const proj = useMemo(
    () => (data && isToday ? projectNextCpt([...filtered, ...clearedFiltered], data.date, nowMin, dataMin) : null),
    [filtered, clearedFiltered, data, isToday, nowMin, dataMin],
  );
  /* Same, per facility, ignoring the Facility filter (the strip is how you pick one). */
  const facProj = useMemo(() => {
    if (!data || !isToday || !proj) return [];
    const rows = [...orders, ...cleared].filter(matchNoFacility);
    return projectByFacility(rows, data.date, nowMin, dataMin);
  }, [orders, cleared, matchNoFacility, data, isToday, proj, nowMin, dataMin]);
  const stripTotal = useMemo(() => {
    if (!data || !isToday || !proj) return null;
    return projectNextCpt([...orders, ...cleared].filter(matchNoFacility), data.date, nowMin, dataMin);
  }, [orders, cleared, matchNoFacility, data, isToday, proj, nowMin, dataMin]);

  /* KPI tile: per facility within all filters, summed (see rollUp). */
  const projRoll = useMemo(() => {
    if (!data || !isToday || !proj) return null;
    return rollUp(projectByFacility([...filtered, ...clearedFiltered], data.date, nowMin, dataMin));
  }, [filtered, clearedFiltered, data, isToday, proj, nowMin, dataMin]);
  const stripRoll = useMemo(() => rollUp(facProj), [facProj]);

  const ageing = useMemo(() => (data ? backlogAgeing(filtered, data.date) : []), [filtered, data]);
  const heat = useMemo(() => facilityHeat(filtered), [filtered]);
  const shortage = useMemo(() => skuShortage(filtered), [filtered]);
  const flow = useMemo(() => (data ? hourlyFlow([...filtered, ...clearedFiltered], data.date) : null), [filtered, clearedFiltered, data]);
  const dataHour =
    data?.dataUpdatedAt && data.dataUpdatedAt.slice(0, 10) === data.date
      ? +data.dataUpdatedAt.slice(11, 13) + +data.dataUpdatedAt.slice(14, 16) / 60
      : data?.dataUpdatedAt && data.dataUpdatedAt.slice(0, 10) < data.date
        ? 0
        : null;

  /* History for the tiles: 7-day sparklines + "vs yesterday same time". Loaded after the main data. */
  const [hist, setHist] = useState<{ status: string; days: DayPoint[]; yesterday: KpiAt | null } | null>(null);
  const dataUpdatedAt = data?.dataUpdatedAt ?? null;
  const dataDate = data?.date ?? "";
  useEffect(() => {
    if (!dataDate || sub.length) {
      setHist(null); // sub-categories aren't stored in history
      return;
    }
    const qs = new URLSearchParams({ date: dataDate });
    if (dataUpdatedAt) qs.set("dataAt", dataUpdatedAt);
    for (const [k, vs] of [["facility", facility], ["group", group], ["channel", channel], ["location", location], ["category", category]] as const)
      vs.forEach((v) => qs.append(k, v));
    let live = true;
    fetch(`/api/history?${qs}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((b) => live && setHist(b))
      .catch(() => live && setHist(null));
    return () => {
      live = false;
    };
  }, [dataDate, dataUpdatedAt, facility, group, channel, location, category, sub.length]);

  /** Sparkline points: the 7 days before the viewed date (closed windows) + the live value now. */
  const spark = (pick: (d: DayPoint) => number | null, now: number | null) => {
    if (!hist?.days?.length || !data) return undefined;
    const by = new Map(hist.days.map((d) => [d.date, d]));
    const pts = Array.from({ length: 7 }, (_, i) => {
      const date = addDays(data.date, i - 7);
      const d = by.get(date);
      return { date, v: d ? pick(d) : null };
    });
    return [...pts, { date: data.date, v: now }];
  };
  /** "vs yesterday same time": `up` says whether a rise is good (true), bad (false) or neutral (null). */
  const vsY = (now: number | null, then: number | null, up: boolean | null, isPct = false) => {
    if (!isToday || now == null || then == null || !hist?.yesterday) return undefined;
    const d = now - then;
    const txt = isPct ? `${d >= 0 ? "▲" : "▼"} ${Math.abs(d).toFixed(1)} pts` : `${d > 0 ? "▲" : d < 0 ? "▼" : "="} ${fmtN(Math.abs(d))}`;
    const tone = d === 0 || up == null ? "" : (d > 0) === up ? "good" : "crit";
    return { text: `${d === 0 ? "= " : txt} vs yesterday ${hist.yesterday.dataAsOf.slice(11)}`, tone };
  };
  const y = hist?.yesterday ?? null;
  const yPct = (num: number, den: number) => (den ? (num / den) * 100 : null);

  const pickFacility = (f: string) => {
    setFacility((cur) => (cur.length === 1 && cur[0] === f ? [] : [f]));
    setCellSel(null);
  };

  const filterSummary = (
    [
      ["D2C/MP", group],
      ["Channel", channel],
      ["Location", location],
      ["Facility", facility],
      ["Category", category],
      ["Sub-category", sub],
    ] as const
  )
    .filter(([, v]) => v.length)
    .map(([k, v]) => `${k}: ${v.join(", ")}`)
    .join(" · ");

  /* ---------- render ---------- */
  return (
    <div className={`wrap ${tv ? "tv" : ""}`}>
      {data && !tv && <Handover data={data} rows={filtered} cleared={clearedFiltered} filters={filterSummary} />}
      <div className="top">
        <div>
          <h1 className="brand"><Logo size={tv ? 40 : 28} />Frido Dispatch Pulse</h1>
          {!tv && <div className="sub">Every package, ready to ship before its cutoff (CPT) · live from the latest Unicommerce upload</div>}
        </div>
        <div className="meta">
          {data && tv && (
            <>
              <span>
                Now (IST) <b>{fmtShort(liveIst)}</b>
              </span>
              <span>
                Data last updated <b>{fmtShort(data.dataUpdatedAt)}</b>
              </span>
              <a className="btn" href={`/?${toQuery({ ...view, tv: false }, { withDate: !!date && date !== todayStr })}`}>
                Exit TV
              </a>
            </>
          )}
          {data && !tv && (
            <>
              <span>
                Now (IST) <b>{fmtShort(liveIst)}</b>
              </span>
              <span>
                Data last updated <b>{fmtShort(data.dataUpdatedAt)}</b>
              </span>
              <span
                className="src"
                title={
                  data.source?.kind === "upload"
                    ? `Uploaded file: ${data.source.label}${data.source.uploadedAt ? ` (${new Date(data.source.uploadedAt).toLocaleString("en-IN")})` : ""}`
                    : "SharePoint → BigQuery sync"
                }
              >
                Source <b>{data.source?.kind === "upload" ? "Upload" : "BigQuery"}</b>
              </span>
              {data.quality && (
                <button
                  className={`dq-chip ${qualityIssueCount(data.quality) ? "has" : ""}`}
                  onClick={() => setQualityOpen(true)}
                  title="Mapping gaps and suspect rows in the data. Click for the lists."
                >
                  {qualityIssueCount(data.quality) ? "⚠" : "✓"} Data quality
                  {qualityIssueCount(data.quality) ? <b>{fmtN(qualityIssueCount(data.quality))}</b> : null}
                </button>
              )}
            </>
          )}
          {!tv && (
            <>
              <button className="btn" onClick={copyLink} title="Copy a link to exactly this view (date, filters, tab, selection, search)">
                {copied ? "Link copied ✓" : "Copy link"}
              </button>
              <button className="btn" onClick={() => window.print()} disabled={!data} title="One-page shift handover: print or save as PDF">
                Handover
              </button>
              <a className="btn" href="/trends">
                Trends
              </a>
              <a className="btn" href={`/?${toQuery({ ...view, tv: true }, { withDate: !!date && date !== todayStr })}`} title="Wall-screen mode: big type, next CPT and the matrix only">
                TV mode
              </a>
              <ThemeToggle />
              <a className="btn" href="/upload">
                Upload data
              </a>
              <button className="btn" onClick={() => load(true)} disabled={loading}>
                {loading ? "Loading…" : "Refresh"}
              </button>
            </>
          )}
        </div>
      </div>

      {data && isToday && <FreshnessBanner minsOld={staleMins} dataAt={fmtShort(data.dataUpdatedAt)} unverified={kpi.unverified} compact={tv} />}

      {!tv && (
      <div className="filters">
        <div className="field" style={{ flex: "0 1 170px" }}>
          <label htmlFor="f-date">CPT date</label>
          <select id="f-date" value={date} onChange={(e) => { setDate(e.target.value); setCellSel(null); }}>
            {[...new Set([...(date ? [date] : []), ...(data?.availableDates ?? [])])].sort().reverse().map((d) => (
              <option key={d} value={d}>
                {fmtDate(d)}
                {d === data?.nowIst.slice(0, 10) ? " (today)" : ""}
              </option>
            ))}
          </select>
        </div>
        <MultiSelect label="D2C / MP" value={group} onChange={setGroup} options={opts.groups} />
        <MultiSelect label="Channel" value={channel} onChange={setChannel} options={opts.channels} />
        <MultiSelect label="Location" value={location} onChange={setLocation} options={opts.locations} />
        <MultiSelect label="Facility" value={facility} onChange={setFacility} options={opts.facilities} />
        <MultiSelect label="Category" value={category} onChange={setCategory} options={opts.categories} />
        <MultiSelect label="Sub-category" value={sub} onChange={setSub} options={opts.subs} />
        <button className="btn" onClick={resetFilters} disabled={!activeFilters}>
          Clear all{activeFilters ? ` (${activeFilters})` : ""}
        </button>
        <SavedViews currentQuery={toQuery(view, { withDate: false })} onApply={(q) => applyView(fromQuery(q), { keepDate: true })} />
      </div>
      )}

      {qualityOpen && data?.quality && <DataQualityPanel q={data.quality} onClose={() => setQualityOpen(false)} />}

      {error && (
        <div className="err">
          Could not load data: {error} <a href="/upload">Upload data →</a>
        </div>
      )}
      {!data && loading && !error && <Skeleton />}
      {data && orders.length > 0 && filtered.length === 0 && (
        <div className="card empty-filters">
          <b>No packages match these filters</b> for {fmtDate(data.date)}.{" "}
          <button className="btn" onClick={resetFilters}>
            Clear all filters
          </button>
        </div>
      )}


      {data && (
        <>
          {!tv && (
          <div className="kpis">
            <Kpi
              label="Packages in today's CPTs"
              spark={spark((d) => d.todayTotal, kpi.today.total)}
              delta={vsY(kpi.today.total, y?.todayTotal ?? null, null)}
              value={kpi.today.total}
              sub={`${fmtN(kpi.today.met)} RTS on time`}
              info={`CPT 15:00 + CPT 18:00 + CPT 22:00\n= ${fmtN(kpi.byRow.CPT15)} + ${fmtN(kpi.byRow.CPT18)} + ${fmtN(kpi.byRow.CPT22)} = ${fmtN(kpi.today.total)}\nMet (RTS on or before CPT): ${fmtN(kpi.today.met)}`}
              onClick={() => { setCellSel(null); setTab("all"); }}
            />
            <Kpi
              label="Today's CPTs on track"
              spark={spark((d) => d.onTrackPct, kpi.todayPct)}
              delta={vsY(kpi.todayPct, y ? yPct(y.todayMet, y.todayMet + y.todayLate + y.todayBreached) : null, true, true)}
              value={kpi.todayPct == null ? "—" : `${kpi.todayPct.toFixed(1)}%`}
              sub={kpi.todayResolved ? `${fmtN(kpi.todayResolved)} of ${fmtN(kpi.today.total)} resolved` : "no CPT has closed yet"}
              tone={slaTone(kpi.todayPct)}
              info={`Met ÷ (Met + Late RTS + Breached), today's CPT windows only\n= ${fmtN(kpi.today.met)} ÷ (${fmtN(kpi.today.met)} + ${fmtN(kpi.today.late)} + ${fmtN(kpi.today.breached)})\n${fmtN(kpi.today.total - kpi.todayResolved)} packages not resolved yet (open, at risk, unverified or unfulfillable) are left out.`}
            />
            <Kpi
              label="Overall SLA incl. backlog"
              spark={spark((d) => d.overallPct, kpi.overallPct)}
              delta={vsY(kpi.overallPct, y ? yPct(y.todayMet, y.todayMet + y.todayLate + y.todayBreached + y.backlogBreached + y.backlogLate) : null, true, true)}
              value={kpi.overallPct == null ? "—" : `${kpi.overallPct.toFixed(1)}%`}
              sub={kpi.overallDen ? `${fmtN(kpi.backlog.breached)} backlog breaches counted` : "nothing resolved yet"}
              tone={slaTone(kpi.overallPct)}
              info={`Met ÷ (Met + Late RTS + Breached), today's CPT windows + carry-forward backlog\n= ${fmtN(kpi.today.met)} ÷ (${fmtN(kpi.today.met)} + ${fmtN(kpi.today.late + kpi.backlog.late)} + ${fmtN(kpi.today.breached + kpi.backlog.breached)})\nBacklog unfulfillable (${fmtN(kpi.backlog.unful)}) and unverified (${fmtN(kpi.backlog.unverified)}) are left out.`}
            />
            <Kpi
              label="Breached"
              spark={spark((d) => d.breached, kpi.breached)}
              delta={vsY(kpi.breached, y ? y.todayLate + y.todayBreached + y.backlogBreached + y.backlogLate : null, false)}
              icon="✕"
              tone="crit"
              value={kpi.breached}
              sub={`${fmtN(kpi.breachedPending)} still pending · ${fmtN(kpi.lateRts)} late RTS`}
              info={`Breached (not RTS, CPT passed before data last updated) + Late RTS (RTS after CPT)\n= ${fmtN(kpi.breachedPending)} + ${fmtN(kpi.lateRts)} = ${fmtN(kpi.breached)}, across today's CPTs and the backlog.\nUnfulfillable packages are counted separately.`}
              active={tab === "breached" && !cellSel}
              onClick={() => { setCellSel(null); setTab("breached"); }}
            />
            {kpi.unverified > 0 && (
              <Kpi
                label="Unverified"
                icon="?"
                tone="warn"
                value={kpi.unverified}
                sub="CPT passed after last upload"
                info={`Not RTS in the data, CPT passed after the data was last updated (${fmtShort(data.dataUpdatedAt)}).\nA fresh upload decides Met / Late RTS / Breached. = ${fmtN(kpi.unverified)}`}
                active={tab === "unverified" && !cellSel}
                onClick={() => { setCellSel(null); setTab("unverified"); }}
              />
            )}
            <Kpi
              label="At risk"
              icon="◷"
              tone="warn"
              value={kpi.atRisk}
              sub={isToday ? `not RTS, CPT within ${AT_RISK_MINUTES} min` : "only for today"}
              info={`Not RTS and the CPT is ${AT_RISK_MINUTES} min or less from now = ${fmtN(kpi.atRisk)}`}
              active={tab === "atrisk" && !cellSel}
              onClick={() => { setCellSel(null); setTab("atrisk"); }}
            />
            <Kpi
              label="Projected to miss"
              icon="↘"
              tone={projRoll ? (projRoll.status === "Will miss" ? "crit" : projRoll.status === "Tight" ? "warn" : "good") : undefined}
              value={proj && projRoll ? projRoll.miss : "—"}
              sub={
                !isToday
                  ? "only for today"
                  : proj && projRoll
                    ? `${projRoll.willMiss ? `${projRoll.willMiss} of ${projRoll.facilities} ${projRoll.facilities === 1 ? "facility" : "facilities"} will miss` : projRoll.status} · ${proj.cptLabel} in ${dur(toMin(proj.cptAt) - nowMin)}`
                    : "no CPT left today"
              }
              info={
                proj && projRoll
                  ? `Next CPT ${proj.cptLabel}: ${dur(proj.hoursLeft * 60)} after data last updated (${fmtShort(data.dataUpdatedAt)}). Pending and rate are as of that time, so the clock starts there.\nWorked out per facility, then added up: one site's spare speed can't pack another site's orders.\nPer facility: miss = max(0, pending − its RTS rate in the last ${PROJECTION_WINDOW_MINUTES} min of data × hours left)\nSum over ${projRoll.facilities} facilities = ${fmtN(projRoll.miss)} (Will miss: ${projRoll.willMiss}, Tight: ${projRoll.tight})\nAll facilities pooled, for reference: ${fmtN(proj.pending)} pending at ${proj.ratePerHour.toFixed(0)}/h, needed ${proj.requiredPerHour.toFixed(0)}/h. See the Next CPT strip for each facility.`
                  : "Shown for today's next CPT only."
              }
              onClick={proj ? () => pickCell(proj.cptKey) : undefined}
            />
            <Kpi
              label="Carry-forward backlog"
              spark={spark((d) => d.backlog, kpi.backlog.total)}
              delta={vsY(kpi.backlog.total, y?.backlogTotal ?? null, false)}
              value={kpi.backlog.total}
              sub={`= ${fmtN(kpi.backlog.breached)} breached + ${fmtN(kpi.backlog.unful)} unfulfillable${kpi.backlog.unverified ? ` + ${fmtN(kpi.backlog.unverified)} unverified` : ""}`}
              info={`Packages from earlier CPT dates that are still not RTS\n= breached ${fmtN(kpi.backlog.breached)} + unfulfillable ${fmtN(kpi.backlog.unful)} + unverified ${fmtN(kpi.backlog.unverified)} = ${fmtN(kpi.backlog.total)}\nUnfulfillable is checked first, so those aren't in the Breached tile.\nBy age of CPT: ${ageing.map((v, i) => `${ageLabel(i + 1)} ${fmtN(v)}`).join(" · ")}\nCleared today (reached RTS): ${fmtN(clearedFiltered.length)}`}
              onClick={() => pickCell("BACKLOG")}
            >
              {kpi.backlog.total > 0 && <AgeBar counts={ageing} />}
            </Kpi>
            <Kpi
              label="Current unfulfillable"
              spark={spark((d) => d.unfulfillable, kpi.unful)}
              delta={vsY(kpi.unful, y?.unfulfillable ?? null, false)}
              icon="⊘"
              tone="crit"
              value={kpi.unful}
              sub="no inventory allocated"
              info={`Packages whose lowest item is UNFULFILLABLE, any CPT\n= today's CPTs ${fmtN(kpi.unfulToday)} + backlog ${fmtN(kpi.backlog.unful)} + future TAT ${fmtN(kpi.unfulFuture)} = ${fmtN(kpi.unful)}`}
              active={tab === "unfulfillable" && !cellSel}
              onClick={() => { setCellSel(null); setTab("unfulfillable"); }}
            />
            <Kpi
              label="Under future TAT"
              value={kpi.future}
              sub={`after ${FUTURE_TAT_FROM} → next CPT 15:00`}
              info={`CPT reference time on ${data.date} at or after ${FUTURE_TAT_FROM}; due 15:00 the next day = ${fmtN(kpi.future)}`}
              onClick={() => pickCell("FUTURE")}
            />
          </div>
          )}

          <div className="card">
            <div className="card-head">
              <div>
                <h2>Pendency by CPT window × status</h2>
                <p className="hint">
                  Shipping packages, counted at their lowest item stage; items with no package yet count once per order. Red = CPT passed and not RTS (breached). Amber = CPT within {AT_RISK_MINUTES} min. ⏱ = packages stuck in that stage ({stuckRule}, measured to data last updated). Click a number to list them; click the backlog row&apos;s ▸ to split it by age.
                </p>
              </div>
            </div>
            <div className="scroll">
              <table className="matrix">
                <thead>
                  <tr>
                    <th>CPT window</th>
                    {STAGES.map((s, i) => (
                      <th key={s} className={`num ${i >= RTS_RANK ? "done-col" : ""} ${i === RTS_RANK ? "sep" : ""}`}>
                        {i >= RTS_RANK ? "✓ " : ""}
                        {s}
                      </th>
                    ))}
                    <th className="num sep">Total</th>
                    <th className="num">Breached</th>
                  </tr>
                </thead>
                <tbody>
                  {[
                    ...ROWS.flatMap((r) =>
                      r.key === "BACKLOG" && backlogOpen
                        ? [
                            { ...r, id: "BACKLOG", age: undefined as number | undefined, sub: false },
                            ...ageing.map((_, i) => ({
                              ...r,
                              id: `BACKLOG#${i + 1}`,
                              age: i + 1,
                              sub: true,
                              label: ageLabel(i + 1),
                              window:
                                i + 1 >= ageing.length
                                  ? `CPT on ${fmtDate(addDays(data.date, -(i + 1)))} or earlier`
                                  : `CPT on ${fmtDate(addDays(data.date, -(i + 1)))}`,
                            })),
                          ]
                        : [{ ...r, id: r.key as string, age: undefined as number | undefined, sub: false }],
                    ),
                  ].map((r) => {
                    const cptMin = rowCptMin(r);
                    const passed = cptMin < nowMin;
                    const confirmed = cptMin < dataMin; // CPT passed before the last upload
                    const soon = !passed && cptMin - nowMin <= AT_RISK_MINUTES;
                    const md = matrix.get(r.id);
                    const n = (s: SlaState) => md.state[s] ?? 0;
                    const rowPending = n("Breached");
                    const rowLate = n("Late RTS");
                    const rowBreached = rowPending + rowLate;
                    const breachTip = `Breached ${fmtN(rowBreached)} = still pending ${fmtN(rowPending)} + late RTS ${fmtN(rowLate)}.\nNot counted here: unfulfillable ${fmtN(n("Unfulfillable"))}, unverified ${fmtN(n("Unverified"))}.`;
                    // Window opens at/after the data's last update → nothing can be in it yet.
                    const startMin = r.start ? toMin(`${addDays(data.date, r.startDayOffset ?? 0)} ${r.start}`) : null;
                    const notStarted = startMin != null && startMin >= dataMin && md.list.length === 0;
                    const isBacklogHead = r.key === "BACKLOG" && !r.sub;
                    const extra = r.age != null ? { age: r.age } : {};
                    return (
                      <tr key={r.id} className={r.sub ? "subrow" : ""}>
                        <td className="rowh">
                          {isBacklogHead && (
                            <button
                              className="expander"
                              aria-expanded={backlogOpen}
                              aria-label={backlogOpen ? "Hide backlog by age" : "Show backlog by age"}
                              onClick={() => setBacklogOpen((v) => !v)}
                            >
                              {backlogOpen ? "▾" : "▸"}
                            </button>
                          )}
                          {r.label}
                          <small>
                            {r.window}
                            {r.cptTime && (passed ? ` · CPT passed${confirmed ? "" : " (after last upload)"}` : ` · due in ${dur(cptMin - nowMin)}`)}
                          </small>
                        </td>
                        {notStarted ? (
                          <>
                            <td colSpan={STAGES.length} className="notstarted">
                              Not started in data · window opens {r.start}, data last updated {fmtShort(data.dataUpdatedAt)}
                            </td>
                            <td className="num sep dim">—</td>
                            <td className="num dim">—</td>
                          </>
                        ) : (
                          <>
                            {STAGES.map((_, i) => {
                              const c = md.byStage[i];
                              const st = md.stuck[i];
                              const open = i < RTS_RANK;
                              const cls = !c
                                ? "zero"
                                : open && confirmed && r.key !== "FUTURE"
                                  ? "crit"
                                  : open && passed && r.key !== "FUTURE"
                                    ? "unver"
                                    : open && soon
                                      ? "warn"
                                      : !open
                                        ? "done"
                                        : "";
                              const sel = cellSel?.row === r.key && cellSel?.stage === i && cellSel?.age === r.age && !cellSel?.facility;
                              return (
                                <td
                                  key={i}
                                  className={`cell ${cls} ${sel ? "sel" : ""} ${i === RTS_RANK ? "sep" : ""}`}
                                  onClick={() => c && pickCell(r.key, i, extra)}
                                  title={c ? `${r.label} · ${STAGES[i]}: ${fmtN(c)} packages${st ? `\n⏱ ${fmtN(st)} stuck (in ${STAGES[i]} ≥ ${STUCK_HOURS[i]}h)` : ""}` : undefined}
                                >
                                  {st ? (
                                    <span
                                      className="stuck"
                                      role="button"
                                      onClick={(e) => {
                                        e.stopPropagation();
                                        pickCell(r.key, i, extra);
                                        setTab("stuck");
                                      }}
                                    >
                                      ⏱{fmtN(st)}
                                    </span>
                                  ) : null}
                                  {c ? fmtN(c) : "·"}
                                </td>
                              );
                            })}
                            <td className="num sep">
                              <b>{fmtN(md.list.length)}</b>
                            </td>
                            <td className="num" title={breachTip}>
                              {rowBreached ? <span className="chip crit">✕ {fmtN(rowBreached)}</span> : <span className="dim">0</span>}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                  <tr className="total">
                    <td>Total</td>
                    {STAGES.map((_, i) => {
                      const c = matrix.get("TOTAL").byStage[i];
                      const st = matrix.get("TOTAL").stuck[i];
                      return (
                        <td
                          key={i}
                          className={`cell ${c ? "" : "zero"} ${i === RTS_RANK ? "sep" : ""}`}
                          onClick={() => c && pickCell(undefined, i)}
                          title={st ? `⏱ ${fmtN(st)} stuck in ${STAGES[i]}` : undefined}
                        >
                          {st ? <span className="stuck">⏱{fmtN(st)}</span> : null}
                          {c ? fmtN(c) : "·"}
                        </td>
                      );
                    })}
                    <td className="num sep">{fmtN(filtered.length)}</td>
                    <td
                      className="num"
                      title={`Breached ${fmtN(kpi.breached)} = still pending ${fmtN(kpi.breachedPending)} + late RTS ${fmtN(kpi.lateRts)}.\nNot counted here: unfulfillable ${fmtN(kpi.unful)}, unverified ${fmtN(kpi.unverified)}.`}
                    >
                      {fmtN(kpi.breached)}
                    </td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="legend">
              <span><i className="sw" style={{ background: "var(--crit-bg)", outline: "1px solid var(--crit)" }} /> Breached (CPT passed, not RTS)</span>
              <span><i className="sw" style={{ background: "var(--serious-bg)", outline: "1px solid var(--serious)" }} /> Unverified (CPT passed after last data upload)</span>
              <span><i className="sw" style={{ background: "var(--warn-bg)", outline: "1px solid var(--warn)" }} /> At risk (CPT ≤ {AT_RISK_MINUTES} min)</span>
              <span>✓ RTS and beyond = SLA stage reached</span>
              <span>⏱ Stuck: {stuckRule}</span>
            </div>
          </div>

          {stripTotal && (
            <NextCptStrip
              total={stripTotal}
              roll={stripRoll}
              facilities={facProj}
              minsToCpt={toMin(stripTotal.cptAt) - liveMin}
              dataAt={fmtShort(data.dataUpdatedAt)}
              selected={facility}
              onPick={pickFacility}
              defaultOpen={tv}
            />
          )}


          {!tv && (
          <>
          <div className="grid2 even">
            <FacilityHeatmap
              rows={heat}
              sel={cellSel}
              onPick={(f, row) => pickCell(row, undefined, { facility: f })}
            />
            <BreachChart rows={filtered} />
          </div>

          <div className="grid2 even">
            <StuckPanel
              rows={filtered}
              dataMin={dataMin}
              onPick={(f, stage) => {
                pickCell(undefined, stage, { facility: f });
                setTab("stuck");
              }}
            />
            <ShortagePanel rows={shortage} packages={kpi.unful} date={data.date} />
          </div>

          {flow && <FlowChart inflow={flow.inflow} rts={flow.rts} clearedToday={clearedFiltered.length} dataHour={dataHour} />}

          <div className="card" id="orders">
            <div className="card-head">
              <div>
                <h2>Package details</h2>
                <p className="hint">Fulfillment TAT is the channel promise from Unicommerce, shown for reference. RTS time ≈ invoice creation time. In stage for = data last updated − last update of the package&apos;s lowest-stage item; ⏱ = stuck ({stuckRule}).</p>
              </div>
            </div>
            <div className="tabs">
              {TABS.map((t) => (
                <button key={t.key} aria-pressed={tab === t.key} onClick={() => setTab(t.key)}>
                  {t.label} ({(tabCounts[t.key] ?? 0).toLocaleString("en-IN")})
                </button>
              ))}
            </div>
            <OrdersTable
              rows={tableRows}
              nowMin={nowMin}
              dataMin={dataMin}
              sort={sort}
              onSort={sortBy}
              tools={
                <>
              <input ref={searchRef} aria-keyshortcuts="/" placeholder="Search package, order code, SKU or channel…  (press /)" value={search} onChange={(e) => setSearch(e.target.value)} />
              {cellSel && (
                <span className="filter-chip">
                  {cellSel.row ? ROWS.find((r) => r.key === cellSel.row)!.label : "All windows"}
                  {cellSel.stage != null ? ` · ${STAGES[cellSel.stage]}` : ""}
                  <button aria-label="Clear cell filter" onClick={() => setCellSel(null)}>×</button>
                </span>
              )}
              <span className="dim">{tableRows.length.toLocaleString("en-IN")} packages</span>
              <button className="btn" onClick={() => downloadCsv(tableRows, `sla-${tab}-${data.date}.csv`, dataMin)} disabled={!tableRows.length}>
                Export CSV
              </button>
                </>
              }
            />
          </div>
          </>
          )}
        </>
      )}
    </div>
  );
}


function Kpi(p: {
  label: string;
  value: number | string;
  sub?: string;
  icon?: string;
  tone?: "crit" | "warn" | "good";
  info?: string; // exact formula + counts, shown on the ⓘ
  active?: boolean;
  onClick?: () => void;
  children?: React.ReactNode;
  spark?: { date: string; v: number | null }[];
  delta?: { text: string; tone: string };
}) {
  return (
    <button className={`kpi ${p.tone ?? ""}`} aria-pressed={!!p.active} onClick={p.onClick} aria-description={p.info}>
      <div className="k">
        {p.icon && <span aria-hidden>{p.icon}</span>}
        <span className="kl" title={p.label}>
          {p.label}
        </span>
        {p.info && (
          <span className="kpi-info" aria-hidden>
            ⓘ<span className="kpi-tip">{p.info}</span>
          </span>
        )}
      </div>
      <div className="v">{typeof p.value === "number" ? p.value.toLocaleString("en-IN") : p.value}</div>
      {p.sub && <div className="s">{p.sub}</div>}
      {(p.spark || p.delta) && (
        <span className="kpi-hist">
          {p.spark && <Spark points={p.spark} label={p.label} />}
          {p.delta && <span className={`kpi-delta ${p.delta.tone}`}>{p.delta.text}</span>}
        </span>
      )}
      {p.children}
    </button>
  );
}

/** Grey placeholders while the first data loads, shaped like the page. */
function Skeleton() {
  return (
    <div className="skel" aria-busy="true" aria-label="Loading data">
      <div className="skel-block" style={{ height: 92 }} />
      <div className="kpis">
        {Array.from({ length: 10 }, (_, i) => (
          <div key={i} className="kpi skel-tile">
            <span className="skel-line" style={{ width: "60%" }} />
            <span className="skel-line big" style={{ width: "40%" }} />
            <span className="skel-line" style={{ width: "70%" }} />
          </div>
        ))}
      </div>
      <div className="skel-block" style={{ height: 300 }} />
      <p className="dim" style={{ textAlign: "center" }}>Loading the latest data…</p>
    </div>
  );
}

/** Backlog ageing mini-bar: one hue, darker = older CPT. Labels under it carry the numbers. */
function AgeBar({ counts }: { counts: number[] }) {
  const total = counts.reduce((a, b) => a + b, 0);
  return (
    <span className="agebar" aria-label={`Backlog by age: ${counts.map((v, i) => `${ageLabel(i + 1)} ${v}`).join(", ")}`}>
      <span className="agebar-track">
        {counts.map((v, i) =>
          v ? <span key={i} className={`age${i + 1}`} style={{ flex: v }} title={`${ageLabel(i + 1)}: ${fmtN(v)} (${((v / total) * 100).toFixed(0)}%)`} /> : null,
        )}
      </span>
      <span className="agebar-lab">
        {counts.map((v, i) => (
          <span key={i}>
            <i className={`age${i + 1}`} />
            {ageLabel(i + 1)} {fmtN(v)}
          </span>
        ))}
      </span>
    </span>
  );
}
