"use client";

import { STALE_CRIT_MINUTES, STALE_MINUTES } from "@/lib/config";

const dur = (m: number) => {
  const x = Math.max(0, Math.round(m));
  const d = Math.floor(x / 1440);
  const h = Math.floor((x % 1440) / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${x % 60}m` : `${x}m`;
};

/**
 * How fresh the numbers are, getting louder with age (today only):
 * grey under STALE_MINUTES, yellow up to STALE_CRIT_MINUTES, red beyond (with an Upload now button).
 */
export default function FreshnessBanner(p: { minsOld: number; dataAt: string; unverified: number; compact?: boolean }) {
  const level = p.minsOld > STALE_CRIT_MINUTES ? "crit" : p.minsOld > STALE_MINUTES ? "warn" : "ok";
  if (level === "ok")
    return (
      <div className="fresh ok" role="status">
        <span aria-hidden>✓</span> Data is up to date: updated <b>{dur(p.minsOld)} ago</b> ({p.dataAt}).
      </div>
    );
  return (
    <div className={`fresh ${level}`} role={level === "crit" ? "alert" : "status"}>
      <span aria-hidden>{level === "crit" ? "✕" : "⚠"}</span>
      <span>
        <b>Data is {dur(p.minsOld)} old</b> (last update {p.dataAt}).{" "}
        {p.unverified > 0 && (
          <>
            <b>{p.unverified.toLocaleString("en-IN")} packages</b> show as <b>Unverified</b>: their CPT passed after the last upload, so we can&apos;t tell yet if they made it.{" "}
          </>
        )}
        {!p.compact && level === "warn" && <a href="/upload">Upload a fresh export →</a>}
      </span>
      {!p.compact && level === "crit" && (
        <a className="btn primary fresh-btn" href="/upload">
          Upload now
        </a>
      )}
    </div>
  );
}
