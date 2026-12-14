/**
 * Alert rules (pure). The cron route feeds in today's decoded payload and posts what comes back,
 * skipping keys already in alert_log. Thresholds: ALERT_RULES in lib/config.ts.
 *
 *  - miss:<date>:<CPT>     next CPT today, summed per-facility projected miss ≥ projectedMissMin
 *  - breach:<date>:<CPT>   a CPT window closed (per the data) with ≥ newBreachesMin breached + late RTS
 *  - stale:<data time>     data older than staleMinutes
 *
 * Keys repeat for the same window / data time, so each alert is sent once.
 */
import { toMin } from "./classify";
import { ALERT_RULES, CPT_SLOTS } from "./config";
import type { OrderRow, SlaPayload } from "./types";
import { projectByFacility, rollUp } from "./views";

export interface Alert {
  key: string;
  kind: "miss" | "breach" | "stale";
  text: string; // Slack mrkdwn
}

const n = (x: number) => x.toLocaleString("en-IN");
const hhmm = (s: string | null) => (s ? s.slice(11, 16) : "—");
const dur = (m: number) => (m >= 60 ? `${Math.floor(m / 60)}h ${m % 60}m` : `${m}m`);

export function evaluateAlerts(p: Pick<SlaPayload, "date" | "nowIst" | "dataUpdatedAt" | "orders">, url = "", rules = ALERT_RULES): Alert[] {
  const nowMin = toMin(p.nowIst);
  const t = p.nowIst.slice(11, 16);
  if (p.date !== p.nowIst.slice(0, 10) || t < rules.activeFrom || t > rules.activeTo) return [];
  const dataMin = p.dataUpdatedAt ? toMin(p.dataUpdatedAt) : nowMin;
  const link = url ? ` <${url}|Open dashboard>` : "";
  const out: Alert[] = [];
  const rows = p.orders.filter((o) => o.row !== "CLEARED");

  // 1. Stale data
  const age = nowMin - dataMin;
  if (p.dataUpdatedAt && age > rules.staleMinutes) {
    const unverified = rows.filter((o) => o.state === "Unverified").length;
    out.push({
      key: `stale:${p.dataUpdatedAt}`,
      kind: "stale",
      text:
        `:hourglass: *Data is ${dur(age)} old* (last update ${hhmm(p.dataUpdatedAt)} IST).` +
        (unverified ? ` ${n(unverified)} packages are *Unverified* until fresh data arrives.` : "") +
        ` Please upload a fresh Unicommerce export.${url ? ` <${url.replace(/\/?$/, "/upload")}|Upload>` : ""}`,
    });
  }

  // 2. Projected miss for the next CPT
  const facs = projectByFacility(p.orders, p.date, nowMin, dataMin);
  const roll = rollUp(facs);
  if (facs.length && roll.miss >= rules.projectedMissMin) {
    const cpt = facs[0];
    const list = facs
      .filter((f) => f.projectedMiss > 0)
      .slice(0, rules.topFacilities)
      .map((f) => `• ${f.facility}: ${n(f.projectedMiss)} of ${n(f.pending)} pending (${f.ratePerHour.toFixed(0)}/h now, needs ${f.requiredPerHour.toFixed(0)}/h)`)
      .join("\n");
    out.push({
      key: `miss:${p.date}:${cpt.cptKey}`,
      kind: "miss",
      text: `:warning: *${cpt.cptLabel}: ${n(roll.miss)} packages projected to miss* (${roll.willMiss} facilit${roll.willMiss === 1 ? "y" : "ies"} behind, data ${hhmm(p.dataUpdatedAt)} IST).${link}\n${list}`,
    });
  }

  // 3. CPT windows that have closed with breaches
  for (const s of CPT_SLOTS) {
    if (toMin(`${p.date} ${s.cptTime}`) > dataMin) continue; // not closed per the data yet
    const br = rows.filter((o) => o.row === s.key && (o.state === "Breached" || o.state === "Late RTS"));
    if (br.length < rules.newBreachesMin) continue;
    const total = rows.filter((o) => o.row === s.key).length;
    const pending = br.filter((o) => o.state === "Breached").length;
    const byFac = topCounts(br, rules.topFacilities);
    out.push({
      key: `breach:${p.date}:${s.key}`,
      kind: "breach",
      text: `:x: *${s.label} closed with ${n(br.length)} breached* of ${n(total)} (${n(pending)} still not RTS, ${n(br.length - pending)} late RTS).${link}\n${byFac}`,
    });
  }
  return out;
}

function topCounts(rows: OrderRow[], k: number): string {
  const m = new Map<string, number>();
  for (const o of rows) m.set(o.facility, (m.get(o.facility) ?? 0) + 1);
  return [...m.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, k)
    .map(([f, c]) => `• ${f}: ${n(c)}`)
    .join("\n");
}
