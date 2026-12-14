import { NextResponse } from "next/server";
import { missing } from "@/lib/history";
import { storeKind, supabase } from "@/lib/store";

/**
 * Saved views (named filter presets), per browser. `owner` is a random id the browser keeps in
 * localStorage; there are no logins, so a view is private to the browser that saved it.
 *   GET    ?owner=…                    → { status, views: [{ id, name, query }] }
 *   POST   { owner, name, query }      → saves (same name = overwrite)
 *   DELETE ?owner=…&id=…
 */
export const dynamic = "force-dynamic";

const MAX_VIEWS = 50;
const okOwner = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9-]{8,64}$/.test(s);
const okId = (s: unknown): s is string => typeof s === "string" && /^[0-9a-f-]{36}$/i.test(s);

function fail(e: { code?: string; message?: string }) {
  if (missing(e)) return NextResponse.json({ status: "not-set-up", views: [] });
  console.error("Saved views", e);
  return NextResponse.json({ status: "error", error: "Saved views are unavailable right now." }, { status: 500 });
}

export async function GET(req: Request) {
  if (storeKind() !== "supabase") return NextResponse.json({ status: "not-configured", views: [] });
  const owner = new URL(req.url).searchParams.get("owner");
  if (!okOwner(owner)) return NextResponse.json({ error: "bad owner" }, { status: 400 });
  const db = await supabase();
  const { data, error } = await db.from("saved_views").select("id, name, query").eq("owner", owner).order("name");
  if (error) return fail(error);
  return NextResponse.json({ status: "ok", views: data });
}

export async function POST(req: Request) {
  if (storeKind() !== "supabase") return NextResponse.json({ error: "Saved views need Supabase." }, { status: 400 });
  const b = (await req.json().catch(() => null)) as { owner?: unknown; name?: unknown; query?: unknown } | null;
  const name = typeof b?.name === "string" ? b.name.trim().slice(0, 60) : "";
  const query = typeof b?.query === "string" ? b.query.replace(/^\?/, "") : "";
  if (!okOwner(b?.owner) || !name || query.length > 4000) return NextResponse.json({ error: "Name the view (up to 60 characters)." }, { status: 400 });
  const db = await supabase();
  const { count, error: cErr } = await db.from("saved_views").select("id", { count: "exact", head: true }).eq("owner", b.owner);
  if (cErr) return fail(cErr);
  if ((count ?? 0) >= MAX_VIEWS) return NextResponse.json({ error: `Up to ${MAX_VIEWS} saved views; delete one first.` }, { status: 400 });
  const { data, error } = await db
    .from("saved_views")
    .upsert({ owner: b.owner, name, query }, { onConflict: "owner,name" })
    .select("id, name, query")
    .single();
  if (error) return fail(error);
  return NextResponse.json({ status: "ok", view: data });
}

export async function DELETE(req: Request) {
  if (storeKind() !== "supabase") return NextResponse.json({ error: "Saved views need Supabase." }, { status: 400 });
  const q = new URL(req.url).searchParams;
  const owner = q.get("owner");
  const id = q.get("id");
  if (!okOwner(owner) || !okId(id)) return NextResponse.json({ error: "bad request" }, { status: 400 });
  const db = await supabase();
  const { error } = await db.from("saved_views").delete().eq("owner", owner).eq("id", id);
  if (error) return fail(error);
  return NextResponse.json({ status: "ok" });
}
