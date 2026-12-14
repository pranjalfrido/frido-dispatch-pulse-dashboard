import { NextResponse } from "next/server";
import { evaluateAlerts } from "@/lib/alerts";
import { getSla, NoUploadError, todayIst } from "@/lib/sla";
import { storeKind, supabase } from "@/lib/store";
import { decode } from "@/lib/wire";

/**
 * Slack alerts, called every 15 min by a scheduler (Vercel Cron or any external cron).
 *   Authorization: Bearer <CRON_SECRET>   (Vercel Cron sends this automatically when CRON_SECRET is set)
 *   ?dry=1   → returns the alerts that would be sent, posts nothing, records nothing (works with alerts off)
 * Env: ALERTS_ENABLED=true, SLACK_WEBHOOK_URL, CRON_SECRET, optional APP_URL (link in messages).
 */
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: Request) {
  const url = new URL(req.url);
  const secret = process.env.CRON_SECRET;
  const authed = secret ? req.headers.get("authorization") === `Bearer ${secret}` : process.env.NODE_ENV !== "production";
  if (!authed) return NextResponse.json({ error: "unauthorized" }, { status: 401 });

  const dry = url.searchParams.get("dry") === "1";
  const enabled = process.env.ALERTS_ENABLED === "true";
  const webhook = process.env.SLACK_WEBHOOK_URL;
  if (!dry && (!enabled || !webhook)) return NextResponse.json({ enabled: false, reason: !enabled ? "ALERTS_ENABLED is not true" : "SLACK_WEBHOOK_URL not set" });

  let alerts;
  try {
    const payload = decode(await getSla(todayIst()));
    alerts = evaluateAlerts(payload, process.env.APP_URL ?? url.origin);
  } catch (e) {
    if (e instanceof NoUploadError) return NextResponse.json({ alerts: [], note: e.message });
    console.error("Alert check failed", e);
    return NextResponse.json({ error: "Could not load the data" }, { status: 500 });
  }
  if (dry) return NextResponse.json({ dry: true, alerts });
  if (!alerts.length) return NextResponse.json({ sent: [] });
  if (storeKind() !== "supabase") return NextResponse.json({ error: "Alerts need Supabase (to remember what was sent)" }, { status: 500 });

  const db = await supabase();
  const { data: seen, error } = await db.from("alert_log").select("key").in("key", alerts.map((a) => a.key));
  if (error) {
    console.error("alert_log read failed", error);
    return NextResponse.json({ error: "alert_log unavailable (run the Phase 4 SQL)" }, { status: 500 });
  }
  const done = new Set((seen ?? []).map((r) => r.key as string));
  const sent: string[] = [];
  const failed: string[] = [];
  for (const a of alerts.filter((x) => !done.has(x.key))) {
    const res = await fetch(webhook!, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ text: a.text }) }).catch(() => null);
    if (!res?.ok) {
      failed.push(a.key); // not recorded, so the next run tries again
      continue;
    }
    // Record first-writer-wins: if two runs overlap, the second insert is ignored.
    await db.from("alert_log").upsert({ key: a.key, message: a.text.slice(0, 2000) }, { onConflict: "key", ignoreDuplicates: true });
    sent.push(a.key);
  }
  await db.from("alert_log").delete().lt("sent_at", new Date(Date.now() - 30 * 86400000).toISOString());
  console.log(`Alerts: sent ${sent.length}, already sent ${done.size}, failed ${failed.length}`);
  return NextResponse.json({ sent, alreadySent: [...done], failed });
}
