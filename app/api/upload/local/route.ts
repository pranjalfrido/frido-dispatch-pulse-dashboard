import { NextResponse } from "next/server";
import { isStamp, storeKind, writeLocal } from "@/lib/store";

export const dynamic = "force-dynamic";

/**
 * Local-dev stand-in for Supabase's signed upload URL (only when Supabase isn't configured
 * and NODE_ENV is not production). The stamp is only issued after the password check.
 */
export async function PUT(req: Request) {
  if (storeKind() !== "local") return NextResponse.json({ error: "Not available" }, { status: 404 });
  const stamp = new URL(req.url).searchParams.get("stamp");
  if (!isStamp(stamp)) return NextResponse.json({ error: "Bad upload id" }, { status: 400 });
  await writeLocal(stamp, Buffer.from(await req.arrayBuffer()));
  return NextResponse.json({ ok: true });
}
