import { NextResponse } from "next/server";
import { dailySeries, filtersFrom, historyStatus, kpiAt } from "@/lib/history";
import { dayPoints } from "@/lib/historyCalc";

export const dynamic = "force-dynamic";

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const STAMP = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/;
const addDays = (d: string, n: number) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
};

const cache = new Map<string, { at: number; body: unknown }>();

/**
 * KPI history for the dashboard tiles (loaded after the main numbers, never blocks them):
 *   ?date=YYYY-MM-DD&dataAt=YYYY-MM-DD HH:MM&facility=…&group=…&channel=…&location=…&category=…
 * → days: the 7 days before `date` (sparklines); yesterday: KPI counts at dataAt − 24 h.
 */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const date = q.get("date") ?? "";
  const dataAt = q.get("dataAt") ?? "";
  if (!DATE.test(date) || (dataAt && !STAMP.test(dataAt))) return NextResponse.json({ error: "bad date" }, { status: 400 });
  const key = q.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60000) return NextResponse.json(hit.body);

  const f = filtersFrom(q);
  const [series, yesterday] = await Promise.all([
    dailySeries(addDays(date, -7), addDays(date, -1), f).catch(() => null),
    // categories aren't stored per KPI snapshot, so "vs yesterday" is skipped when filtering by them
    dataAt && !f.categories?.length ? kpiAt(`${addDays(dataAt.slice(0, 10), -1)} ${dataAt.slice(11)}`, f).catch(() => null) : null,
  ]);
  const body = { ...historyStatus(), days: series ? dayPoints(series) : [], yesterday };
  if (cache.size > 200) cache.clear();
  cache.set(key, { at: Date.now(), body });
  return NextResponse.json(body);
}
