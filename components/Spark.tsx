"use client";

/**
 * Tiny 7-day sparkline for a KPI tile. Past days are a thin line; the last point (today, live) is a
 * hollow dot because the day isn't finished. Gaps (no history for a day) break the line.
 */
export default function Spark({ points, label }: { points: { date: string; v: number | null }[]; label: string }) {
  const W = 84;
  const H = 22;
  const vals = points.map((p) => p.v).filter((v): v is number => v != null);
  if (vals.length < 2) return null;
  const lo = Math.min(...vals);
  const hi = Math.max(...vals);
  const span = hi - lo || 1;
  const x = (i: number) => 2 + (i * (W - 4)) / Math.max(1, points.length - 1);
  const y = (v: number) => H - 3 - ((v - lo) / span) * (H - 6);
  let d = "";
  points.forEach((p, i) => {
    if (p.v == null) return;
    const prev = points[i - 1];
    d += `${i && prev?.v != null ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)} `;
  });
  const last = points[points.length - 1];
  const fmt = (v: number | null) => (v == null ? "no data" : Number.isInteger(v) ? v.toLocaleString("en-IN") : v.toFixed(1));
  return (
    <svg
      className="spark"
      width={W}
      height={H}
      viewBox={`0 0 ${W} ${H}`}
      role="img"
      aria-label={`${label}, last ${points.length} days: ${points.map((p) => `${p.date.slice(8, 10)}/${p.date.slice(5, 7)} ${fmt(p.v)}`).join(", ")}`}
    >
      <title>{points.map((p) => `${p.date.slice(8, 10)}/${p.date.slice(5, 7)}: ${fmt(p.v)}`).join("\n")}</title>
      <path d={d} className="spark-l" />
      {last.v != null && <circle cx={x(points.length - 1)} cy={y(last.v)} r={2.6} className="spark-now" />}
    </svg>
  );
}
