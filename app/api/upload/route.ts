import { after, NextResponse } from "next/server";
import { clearSlaCache, getSla, todayIst } from "@/lib/sla";
import {
  checkPassword,
  commitUpload,
  isStamp,
  newStamp,
  recentUploads,
  storeKind,
  uploadPasswordSet,
  uploadTarget,
} from "@/lib/store";

export const dynamic = "force-dynamic";

/** Upload page status: is storage configured + recent uploads. No secrets returned. */
export async function GET() {
  try {
    return NextResponse.json({
      store: storeKind(),
      passwordSet: uploadPasswordSet(),
      recent: await recentUploads(5),
    });
  } catch (e) {
    console.error("Upload status failed", e);
    return NextResponse.json({ store: storeKind(), passwordSet: uploadPasswordSet(), recent: [], error: "Storage unavailable" });
  }
}

/**
 * Two steps, both password-protected:
 *   { action: "sign", password }          → where the browser PUTs the gzipped snapshot
 *   { action: "commit", password, stamp } → verify the file, make it live, clear the cache
 * The file goes browser → storage directly, so Vercel's 4.5 MB request limit doesn't apply.
 */
export async function POST(req: Request) {
  let body: { action?: string; password?: string; stamp?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Bad request" }, { status: 400 });
  }
  if (storeKind() === "none") {
    return NextResponse.json({ error: "Upload storage is not configured on the server (Supabase env vars missing)." }, { status: 503 });
  }
  if (!uploadPasswordSet()) {
    return NextResponse.json({ error: "UPLOAD_PASSWORD is not set on the server." }, { status: 503 });
  }
  if (!checkPassword(body.password)) {
    await new Promise((r) => setTimeout(r, 800)); // slow down guessing
    return NextResponse.json({ error: "Wrong upload password." }, { status: 401 });
  }

  try {
    if (body.action === "sign") {
      const stamp = newStamp();
      return NextResponse.json({ stamp, ...(await uploadTarget(stamp)) });
    }
    if (body.action === "commit") {
      if (!isStamp(body.stamp)) return NextResponse.json({ error: "Bad upload id" }, { status: 400 });
      const info = await commitUpload(body.stamp);
      clearSlaCache();
      // Pre-compute today's numbers right after replying (≈3 s of parsing + masters), so whoever opens
      // the dashboard next gets them from cache instead of waiting; this also writes the history.
      after(() => getSla(todayIst()).catch((e) => console.error("Warm-up after upload failed", e)));
      return NextResponse.json({ ok: true, upload: info });
    }
    return NextResponse.json({ error: "Unknown action" }, { status: 400 });
  } catch (e) {
    console.error("Upload failed", e);
    return NextResponse.json({ error: e instanceof Error ? e.message : "Upload failed" }, { status: 500 });
  }
}
