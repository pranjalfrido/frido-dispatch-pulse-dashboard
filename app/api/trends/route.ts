import { NextResponse } from "next/server";
import { dailySeries, filtersFrom, historyStatus } from "@/lib/history";

export const dynamic = "force-dynamic";

const cache = new Map<string, { at: number; body: unknown }>();
const istToday = () => new Date(Date.now() + 330 * 60000).toISOString().slice(0, 10);
const addDays = (d: string, n: number) => {
  const [y, m, dd] = d.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, dd + n)).toISOString().slice(0, 10);
};

/** Trends page data: per date × window × facility for the last `days` days (default 30, max 120). */
export async function GET(req: Request) {
  const q = new URL(req.url).searchParams;
  const days = Math.min(120, Math.max(7, Number(q.get("days")) || 30));
  const key = q.toString();
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < 60000) return NextResponse.json(hit.body);
  const to = istToday();
  const rows = await dailySeries(addDays(to, -(days - 1)), to, filtersFrom(q)).catch(() => null);
  const body = { ...historyStatus(), from: addDays(to, -(days - 1)), to, rows: rows ?? [] };
  if (cache.size > 100) cache.clear();
  cache.set(key, { at: Date.now(), body });
  return NextResponse.json(body);
}
