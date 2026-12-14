import { NextResponse } from "next/server";
import { latestUpload } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Tiny "has new data arrived?" check, polled by open dashboards every minute. Returns only the id of
 * the latest upload (server-cached 30 s), so a new upload shows on every open screen within ~1.5 min
 * without reloading the full payload each time.
 */
export async function GET() {
  const info = await latestUpload().catch(() => null);
  return NextResponse.json({ stamp: info?.stamp ?? null, maxUpdated: info?.maxUpdated ?? null }, { headers: { "Cache-Control": "no-store" } });
}
