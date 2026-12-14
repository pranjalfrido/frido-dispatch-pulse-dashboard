/**
 * Dashboard view ⇄ URL query string, so a link reproduces the exact view.
 *
 *   ?date=2026-12-12&group=D2C&facility=A&facility=B&tab=stuck&row=BACKLOG&stage=2&age=1&cf=X&q=SO123
 *
 * Multi-selects repeat their key. Defaults are left out (tab "breached", no cell, no search).
 */
import type { RowKey } from "./types";

export const TAB_KEYS = ["breached", "unverified", "atrisk", "stuck", "unfulfillable", "pending", "all"] as const;
export type Tab = (typeof TAB_KEYS)[number];
export const DEFAULT_TAB: Tab = "breached";

/** Matrix cell / heatmap selection that narrows the details table. */
export type CellSel = { row?: RowKey; stage?: number; age?: number; facility?: string };

export const FILTER_KEYS = ["group", "channel", "location", "facility", "category", "sub"] as const;
export type FilterKey = (typeof FILTER_KEYS)[number];

export interface ViewState {
  date?: string;
  filters: Record<FilterKey, string[]>;
  tab: Tab;
  cell: CellSel | null;
  q: string;
  /** TV / floor mode: big type, Next CPT strip + matrix only. */
  tv?: boolean;
}

const ROW_KEYS: RowKey[] = ["BACKLOG", "CPT15", "CPT18", "CPT22", "FUTURE"];
const int = (s: string | null) => (s != null && /^\d{1,2}$/.test(s) ? Number(s) : undefined);

export function emptyFilters(): Record<FilterKey, string[]> {
  return { group: [], channel: [], location: [], facility: [], category: [], sub: [] };
}

export function toQuery(s: Partial<ViewState>, opts: { withDate?: boolean } = {}): string {
  const q = new URLSearchParams();
  if (opts.withDate !== false && s.date) q.set("date", s.date);
  for (const k of FILTER_KEYS) for (const v of s.filters?.[k] ?? []) q.append(k, v);
  if (s.tab && s.tab !== DEFAULT_TAB) q.set("tab", s.tab);
  const c = s.cell;
  if (c) {
    if (c.row) q.set("row", c.row);
    if (c.stage != null) q.set("stage", String(c.stage));
    if (c.age != null) q.set("age", String(c.age));
    if (c.facility) q.set("cf", c.facility);
  }
  if (s.q?.trim()) q.set("q", s.q.trim());
  if (s.tv) q.set("tv", "1");
  return q.toString();
}

export function fromQuery(input: URLSearchParams | string): ViewState {
  const q = typeof input === "string" ? new URLSearchParams(input.replace(/^\?/, "")) : input;
  const filters = emptyFilters();
  for (const k of FILTER_KEYS) filters[k] = [...new Set(q.getAll(k).filter(Boolean))];
  const tab = q.get("tab");
  const row = q.get("row") as RowKey | null;
  const cell: CellSel = {
    row: row && ROW_KEYS.includes(row) ? row : undefined,
    stage: int(q.get("stage")),
    age: int(q.get("age")),
    facility: q.get("cf") || undefined,
  };
  const date = q.get("date");
  return {
    date: date && /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : undefined,
    filters,
    tab: (TAB_KEYS as readonly string[]).includes(tab ?? "") ? (tab as Tab) : DEFAULT_TAB,
    cell: Object.values(cell).some((v) => v != null) ? cell : null,
    q: q.get("q") ?? "",
    tv: q.get("tv") === "1",
  };
}
