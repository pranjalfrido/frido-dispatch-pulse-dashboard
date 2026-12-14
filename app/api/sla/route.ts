import { NextResponse } from "next/server";
import { getSla, NoUploadError, todayIst } from "@/lib/sla";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const url = new URL(req.url);
  const date = url.searchParams.get("date") ?? todayIst();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    return NextResponse.json({ error: "date must be YYYY-MM-DD" }, { status: 400 });
  }
  try {
    const data = await getSla(date, url.searchParams.get("refresh") === "1");
    return NextResponse.json(data);
  } catch (e) {
    if (e instanceof NoUploadError) return NextResponse.json({ error: e.message }, { status: 404 });
    console.error("SLA load failed", e);
    return NextResponse.json({ error: "Could not load the data. Try Refresh, or upload the export again." }, { status: 500 });
  }
}
