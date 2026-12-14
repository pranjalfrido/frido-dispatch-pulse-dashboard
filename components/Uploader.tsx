"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { buildSnapshot, REQUIRED_COLS, type BuildResult } from "@/lib/ingest";

interface UploadInfo {
  stamp: string;
  fileName: string;
  uploadedAt: string;
  rows: number;
  orders: number;
  minCreated: string | null;
  maxCreated: string | null;
  maxUpdated: string | null;
  facilities: number;
  channels: number;
}
interface Status {
  store: "supabase" | "local" | "none";
  passwordSet: boolean;
  recent: UploadInfo[];
  error?: string;
}

type Phase =
  | { k: "idle" }
  | { k: "reading"; name: string }
  | { k: "ready"; name: string; res: BuildResult }
  | { k: "sending"; name: string; res: BuildResult; step: string }
  | { k: "done"; info: UploadInfo }
  | { k: "error"; msg: string; res?: BuildResult; name?: string };

const fmtTs = (s: string | null | undefined) => {
  if (!s) return "—";
  const d = s.includes("T") ? new Date(s) : new Date(s.replace(" ", "T") + "+05:30");
  if (isNaN(+d)) return s;
  return d.toLocaleString("en-IN", { day: "2-digit", month: "short", hour: "2-digit", minute: "2-digit", hour12: false, timeZone: "Asia/Kolkata" });
};
const n = (x: number) => x.toLocaleString("en-IN");
const mb = (b: number) => `${(b / 1048576).toFixed(1)} MB`;

async function readTable(file: File): Promise<unknown[][][]> {
  const name = file.name.toLowerCase();
  if (name.endsWith(".csv") || name.endsWith(".txt") || file.type === "text/csv") {
    const Papa = (await import("papaparse")).default;
    return new Promise((resolve, reject) =>
      Papa.parse<unknown[]>(file, {
        skipEmptyLines: "greedy",
        complete: (r) => resolve([r.data]),
        error: (e) => reject(e),
      }),
    );
  }
  const XLSX = await import("xlsx");
  const wb = XLSX.read(await file.arrayBuffer(), { type: "array", dense: true });
  return wb.SheetNames.map((s) => XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[s], { header: 1, raw: true, defval: null }));
}

async function gzip(text: string): Promise<Blob> {
  const stream = new Blob([text]).stream().pipeThrough(new CompressionStream("gzip"));
  return new Response(stream).blob();
}

export default function Uploader() {
  const [status, setStatus] = useState<Status | null>(null);
  const [phase, setPhase] = useState<Phase>({ k: "idle" });
  const [password, setPassword] = useState("");
  const [drag, setDrag] = useState(false);
  const input = useRef<HTMLInputElement>(null);

  const loadStatus = useCallback(async () => {
    try {
      setStatus(await (await fetch("/api/upload", { cache: "no-store" })).json());
    } catch {
      setStatus(null);
    }
  }, []);
  useEffect(() => {
    loadStatus();
    try {
      setPassword(sessionStorage.getItem("upload-pw") ?? "");
    } catch {}
  }, [loadStatus]);

  const pick = async (file: File | undefined) => {
    if (!file) return;
    setPhase({ k: "reading", name: file.name });
    try {
      const sheets = await readTable(file);
      // first sheet that has the required headers
      let res: BuildResult | null = null;
      for (const t of sheets) {
        const r = buildSnapshot(t, file.name);
        if (r.snapshot || !res || r.missing.length < res.missing.length) res = r;
        if (r.snapshot) break;
      }
      if (!res) throw new Error("The file is empty.");
      if (!res.snapshot) {
        setPhase({
          k: "error",
          name: file.name,
          res,
          msg: res.missing.length
            ? `This doesn't look like a Unicommerce sale-order export. Missing columns: ${res.missing.join(", ")}.`
            : "No item rows found in the file.",
        });
        return;
      }
      setPhase({ k: "ready", name: file.name, res });
    } catch (e) {
      setPhase({ k: "error", msg: `Could not read the file: ${e instanceof Error ? e.message : String(e)}` });
    }
  };

  // A failed publish (e.g. wrong password) keeps the parsed file, so it can be retried.
  const retryable = phase.k === "error" && !!phase.res?.snapshot && !!phase.name;
  const canPublish = (phase.k === "ready" || retryable) && !!password;

  const publish = async () => {
    if (!canPublish) return;
    const name = (phase as { name: string }).name;
    const res = (phase as { res: BuildResult }).res;
    const post = async (body: object) => {
      const r = await fetch("/api/upload", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ password, ...body }) });
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `Server error ${r.status}`);
      return j;
    };
    try {
      setPhase({ k: "sending", name, res, step: "Checking password…" });
      const target: { stamp: string; url: string; method: string } = await post({ action: "sign" });
      try {
        sessionStorage.setItem("upload-pw", password);
      } catch {}

      setPhase({ k: "sending", name, res, step: "Compressing…" });
      const snap = { ...res.snapshot!, meta: { ...res.snapshot!.meta, uploadedAt: new Date().toISOString() } };
      const blob = await gzip(JSON.stringify(snap));

      setPhase({ k: "sending", name, res, step: `Uploading ${mb(blob.size)}…` });
      const put = await fetch(target.url, {
        method: target.method,
        headers: { "content-type": "application/octet-stream", "x-upsert": "false" },
        body: blob,
      });
      if (!put.ok) throw new Error(`Storage rejected the file (${put.status}) ${await put.text().catch(() => "")}`.trim());

      setPhase({ k: "sending", name, res, step: "Publishing…" });
      const done: { upload: UploadInfo } = await post({ action: "commit", stamp: target.stamp });
      setPhase({ k: "done", info: done.upload });
      loadStatus();
    } catch (e) {
      setPhase({ k: "error", name, res, msg: e instanceof Error ? e.message : String(e) });
    }
  };

  const latest = status?.recent[0];
  const res = phase.k === "ready" || phase.k === "sending" || phase.k === "error" ? phase.res : undefined;
  const meta = res?.snapshot?.meta;
  const olderThanLatest = !!(meta?.maxUpdated && latest?.maxUpdated && meta.maxUpdated < latest.maxUpdated);
  const busy = phase.k === "reading" || phase.k === "sending";

  return (
    <div className="wrap up">
      <div className="top">
        <div>
          <h1>Upload Unicommerce data · Frido Dispatch Pulse</h1>
          <div className="sub">Drop the Uniware sale-order export here — the dashboard updates within a minute</div>
        </div>
        <div className="meta">
          <Link className="btn" href="/">
            ← Back to dashboard
          </Link>
        </div>
      </div>

      {status?.store === "none" && (
        <div className="err">Upload storage isn&apos;t configured on this server. Set SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY.</div>
      )}
      {status && !status.passwordSet && <div className="err">UPLOAD_PASSWORD isn&apos;t set on this server, so uploads are disabled.</div>}
      {status?.store === "local" && (
        <div className="stale">
          <b>Local test mode.</b> Supabase isn&apos;t configured, so uploads are saved in this computer&apos;s <code>.uploads</code> folder.
        </div>
      )}

      <div className="grid2">
        <div className="card">
          <h2>1. Choose the export file</h2>
          <p className="hint">
            Unicommerce → Exports → Sale Orders (last 7 days), CSV or XLSX. Needs at least: {REQUIRED_COLS.join(", ")}.
          </p>
          <div
            className={`drop ${drag ? "over" : ""}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDrag(true);
            }}
            onDragLeave={() => setDrag(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDrag(false);
              if (!busy) pick(e.dataTransfer.files[0]);
            }}
            onClick={() => !busy && input.current?.click()}
            role="button"
            tabIndex={0}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && !busy && input.current?.click()}
          >
            <input
              ref={input}
              type="file"
              accept=".csv,.xlsx,.xls,text/csv"
              hidden
              onChange={(e) => {
                pick(e.target.files?.[0]);
                e.target.value = "";
              }}
            />
            {phase.k === "reading" ? (
              <span>Reading {phase.name}…</span>
            ) : (
              <span>
                <b>Drop the file here</b> or click to choose
              </span>
            )}
          </div>

          {res && meta && (
            <div className="preview">
              <div className="pv-name">{phase.k !== "idle" && "name" in phase ? phase.name : meta.fileName}</div>
              <dl>
                <dt>Item rows</dt>
                <dd>{n(meta.rows)}</dd>
                <dt>Orders</dt>
                <dd>{n(meta.orders)}</dd>
                <dt>Orders created</dt>
                <dd>
                  {fmtTs(meta.minCreated)} → {fmtTs(meta.maxCreated)}
                </dd>
                <dt>Data last updated</dt>
                <dd>
                  <b>{fmtTs(meta.maxUpdated)}</b>
                </dd>
                <dt>Facilities · channels</dt>
                <dd>
                  {meta.facilities} · {meta.channels}
                </dd>
                <dt>Item statuses</dt>
                <dd className="pv-st">
                  {res.statusCounts.slice(0, 8).map(([s, c]) => (
                    <span key={s} className="chip">
                      {s} {n(c)}
                    </span>
                  ))}
                </dd>
              </dl>
              {res.warnings.map((w) => (
                <div key={w} className="pv-warn">
                  ⚠ {w}
                </div>
              ))}
              {olderThanLatest && (
                <div className="pv-warn">
                  ⚠ This file&apos;s data ({fmtTs(meta.maxUpdated)}) is older than the last upload ({fmtTs(latest!.maxUpdated)}). The dashboard
                  always shows the newest data, so it would not change.
                </div>
              )}
            </div>
          )}
        </div>

        <div className="card">
          <h2>2. Publish</h2>
          <p className="hint">Only the columns the dashboard needs are sent. The newest data (this upload or SharePoint → BigQuery) is shown.</p>
          <div className="field" style={{ maxWidth: 320 }}>
            <label htmlFor="pw">Upload password</label>
            <input
              id="pw"
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => {
                setPassword(e.target.value);
                // typing a new password clears a failed attempt's error
                if (retryable) setPhase({ k: "ready", name: phase.name!, res: phase.res! });
              }}
              onKeyDown={(e) => e.key === "Enter" && canPublish && publish()}
            />
          </div>
          <div style={{ marginTop: 12, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}>
            <button className="btn primary" onClick={publish} disabled={!canPublish}>
              {retryable ? "Try again" : "Publish to dashboard"}
            </button>
            {phase.k === "sending" && <span className="dim">{phase.step}</span>}
          </div>

          {phase.k === "error" && <div className="err" style={{ marginTop: 12 }}>{phase.msg}</div>}
          {phase.k === "done" && (
            <div className="ok">
              <b>✓ Published.</b> {n(phase.info.rows)} item rows, data up to <b>{fmtTs(phase.info.maxUpdated)}</b>.{" "}
              <Link href="/">Open the dashboard →</Link>
            </div>
          )}

          <h2 style={{ marginTop: 22 }}>Recent uploads</h2>
          {!status ? (
            <p className="hint">Loading…</p>
          ) : status.recent.length === 0 ? (
            <p className="hint">{status.error ?? "No uploads yet. The dashboard is using SharePoint → BigQuery."}</p>
          ) : (
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    <th>Uploaded</th>
                    <th>File</th>
                    <th>Data up to</th>
                    <th className="num">Rows</th>
                  </tr>
                </thead>
                <tbody>
                  {status.recent.map((u) => (
                    <tr key={u.stamp}>
                      <td>{fmtTs(u.uploadedAt)}</td>
                      <td className="clip" title={u.fileName}>
                        {u.fileName}
                      </td>
                      <td>{fmtTs(u.maxUpdated)}</td>
                      <td className="num">{n(u.rows)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
