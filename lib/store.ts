import "server-only";
import { createHash, timingSafeEqual } from "node:crypto";
import { mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { gunzipSync } from "node:zlib";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import type { Snapshot, SnapshotMeta } from "./ingest";

/**
 * Where uploaded Unicommerce exports live.
 *  - Supabase Storage (private bucket) when SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are set.
 *  - Otherwise, in local dev only, the folder `.uploads/` (git-ignored) so the flow can be tested.
 * Files: snapshots/<stamp>.json.gz (data, gzip JSON) + meta/<stamp>.json (small summary).
 */

const BUCKET = process.env.SUPABASE_BUCKET || "pendency-uploads";
const KEEP = 10; // snapshots kept; older ones are deleted after each upload
const LOCAL_DIR = path.join(process.cwd(), ".uploads");

/**
 * Accepts the names the Vercel ↔ Supabase integration injects, as well as our own.
 * The key must be the server-side secret (service_role / sb_secret_…), never the anon/publishable key.
 */
const SUPA_URL = () => process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL || "";
const SUPA_KEY = () => process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SECRET_KEY || "";

export type StoreKind = "supabase" | "local" | "none";
export function storeKind(): StoreKind {
  if (SUPA_URL() && SUPA_KEY()) return "supabase";
  return process.env.NODE_ENV === "production" ? "none" : "local";
}

let client: SupabaseClient | null = null;
let clientFor = ""; // url+key the client was built with; rebuilt if the env changes
let bucketReady = false;
async function sb(): Promise<SupabaseClient> {
  if (client && clientFor !== SUPA_URL() + SUPA_KEY()) {
    client = null;
    bucketReady = false;
    latestCache = null;
  }
  if (!client) {
    const key = SUPA_KEY();
    clientFor = SUPA_URL() + key;
    let jwtRole = "";
    try {
      jwtRole = key.split(".").length === 3 ? JSON.parse(Buffer.from(key.split(".")[1], "base64url").toString()).role : "";
    } catch {}
    if (key.startsWith("sb_publishable_") || jwtRole === "anon") {
      throw new Error(
        "The Supabase key is the public (publishable/anon) key. Use the secret key (sb_secret_… or service_role) in SUPABASE_SERVICE_ROLE_KEY.",
      );
    }
    client = createClient(SUPA_URL(), key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }
  if (!bucketReady) {
    const { data } = await client.storage.getBucket(BUCKET);
    if (!data) {
      const { error } = await client.storage.createBucket(BUCKET, { public: false });
      if (error && !/already exists/i.test(error.message)) throw error;
    }
    bucketReady = true;
  }
  return client;
}

/** Server-side Supabase client (secret key) for other modules, e.g. lib/history.ts. */
export async function supabase(): Promise<SupabaseClient> {
  return sb();
}

/* ---------- password ---------- */

export function uploadPasswordSet(): boolean {
  return !!process.env.UPLOAD_PASSWORD;
}
export function checkPassword(given: unknown): boolean {
  const want = process.env.UPLOAD_PASSWORD;
  if (!want || typeof given !== "string") return false;
  const h = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(h(given), h(want));
}

/* ---------- paths ---------- */

const STAMP_RE = /^\d{8}T\d{6}Z-[a-z0-9]{6}$/;
export const newStamp = () =>
  `${new Date().toISOString().replace(/[-:]/g, "").slice(0, 15)}Z-${Math.random().toString(36).slice(2, 8).padEnd(6, "0")}`;
export const isStamp = (s: unknown): s is string => typeof s === "string" && STAMP_RE.test(s);
const dataPath = (stamp: string) => `snapshots/${stamp}.json.gz`;
const metaPath = (stamp: string) => `meta/${stamp}.json`;

/* ---------- upload target ---------- */

/** Where the browser should PUT the gzipped snapshot. */
export async function uploadTarget(stamp: string): Promise<{ url: string; method: "PUT" }> {
  if (storeKind() === "supabase") {
    const { data, error } = await (await sb()).storage.from(BUCKET).createSignedUploadUrl(dataPath(stamp));
    if (error || !data) throw error ?? new Error("no signed url");
    return { url: data.signedUrl, method: "PUT" };
  }
  if (storeKind() === "local") return { url: `/api/upload/local?stamp=${stamp}`, method: "PUT" };
  throw new Error("Upload storage is not configured");
}

/** Dev-only local PUT target. */
export async function writeLocal(stamp: string, body: Buffer) {
  await mkdir(path.join(LOCAL_DIR, "snapshots"), { recursive: true });
  await writeFile(path.join(LOCAL_DIR, dataPath(stamp)), body);
}

/* ---------- read / write ---------- */

async function readBytes(p: string): Promise<Buffer | null> {
  if (storeKind() === "supabase") {
    const { data, error } = await (await sb()).storage.from(BUCKET).download(p);
    if (error || !data) return null;
    return Buffer.from(await data.arrayBuffer());
  }
  try {
    return await readFile(path.join(LOCAL_DIR, p));
  } catch {
    return null;
  }
}

async function writeBytes(p: string, body: Buffer, type: string) {
  if (storeKind() === "supabase") {
    const { error } = await (await sb()).storage.from(BUCKET).upload(p, body, { contentType: type, upsert: true });
    if (error) throw error;
    return;
  }
  await mkdir(path.dirname(path.join(LOCAL_DIR, p)), { recursive: true });
  await writeFile(path.join(LOCAL_DIR, p), body);
}

async function listNames(folder: "snapshots" | "meta"): Promise<string[]> {
  if (storeKind() === "supabase") {
    const { data, error } = await (await sb())
      .storage.from(BUCKET)
      .list(folder, { limit: 1000, sortBy: { column: "name", order: "desc" } });
    if (error) throw error;
    return (data ?? []).map((f) => f.name);
  }
  try {
    return (await readdir(path.join(LOCAL_DIR, folder))).sort().reverse();
  } catch {
    return [];
  }
}

async function removePaths(paths: string[]) {
  if (!paths.length) return;
  if (storeKind() === "supabase") {
    await (await sb()).storage.from(BUCKET).remove(paths);
    return;
  }
  await Promise.all(paths.map((p) => rm(path.join(LOCAL_DIR, p), { force: true })));
}

/** Parse an uploaded snapshot (gzip JSON; also accepts plain JSON). */
export async function readSnapshot(stamp: string): Promise<Snapshot | null> {
  const buf = await readBytes(dataPath(stamp));
  if (!buf) return null;
  const json = buf[0] === 0x1f && buf[1] === 0x8b ? gunzipSync(buf).toString("utf8") : buf.toString("utf8");
  const snap = JSON.parse(json) as Snapshot;
  if (snap?.v !== 1 || !Array.isArray(snap.cols) || !Array.isArray(snap.rows)) throw new Error("Not a snapshot file");
  return snap;
}

export interface UploadInfo extends SnapshotMeta {
  stamp: string;
}

/** Called after the browser's PUT: verify the file, write its summary, prune old uploads. */
export async function commitUpload(stamp: string): Promise<UploadInfo> {
  const snap = await readSnapshot(stamp);
  if (!snap) throw new Error("Uploaded file not found");
  const meta: SnapshotMeta = { ...snap.meta, rows: snap.rows.length };
  await writeBytes(metaPath(stamp), Buffer.from(JSON.stringify(meta)), "application/json");

  const stamps = (await listNames("meta")).map((n) => n.replace(/\.json$/, "")).filter(isStamp);
  const old = stamps.slice(KEEP);
  await removePaths(old.flatMap((s) => [metaPath(s), dataPath(s)]));
  latestCache = null;
  return { stamp, ...meta };
}

let latestCache: { at: number; info: UploadInfo | null } | null = null;

/** Most recent committed upload (cached for 30 s). */
export async function latestUpload(): Promise<UploadInfo | null> {
  if (storeKind() === "none") return null;
  if (latestCache && Date.now() - latestCache.at < 30_000) return latestCache.info;
  const stamp = (await listNames("meta")).map((n) => n.replace(/\.json$/, "")).find(isStamp);
  let info: UploadInfo | null = null;
  if (stamp) {
    const buf = await readBytes(metaPath(stamp));
    if (buf) info = { stamp, ...(JSON.parse(buf.toString("utf8")) as SnapshotMeta) };
  }
  latestCache = { at: Date.now(), info };
  return info;
}

/** Recent uploads for the upload page. */
export async function recentUploads(n = 5): Promise<UploadInfo[]> {
  if (storeKind() === "none") return [];
  const stamps = (await listNames("meta")).map((x) => x.replace(/\.json$/, "")).filter(isStamp).slice(0, n);
  const out = await Promise.all(
    stamps.map(async (s) => {
      const b = await readBytes(metaPath(s));
      return b ? ({ stamp: s, ...JSON.parse(b.toString("utf8")) } as UploadInfo) : null;
    }),
  );
  return out.filter((x): x is UploadInfo => !!x);
}
