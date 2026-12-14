"use client";

import { useEffect, useState } from "react";

type View = { id: string; name: string; query: string };

/** Random id for this browser; saved views belong to it (there are no logins). */
function ownerId(): string {
  const K = "pendency-owner";
  let id = localStorage.getItem(K);
  if (!id) {
    id = crypto.randomUUID();
    localStorage.setItem(K, id);
  }
  return id;
}

/**
 * "Saved views" dropdown: pick a named preset to apply its filters, tab, cell and search
 * (not the date), save the current view under a name, or delete the selected one.
 */
export default function SavedViews(p: { currentQuery: string; onApply: (query: string) => void }) {
  const [views, setViews] = useState<View[]>([]);
  const [status, setStatus] = useState<string>("loading");
  const [sel, setSel] = useState("");
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState("");
  const [msg, setMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch(`/api/views?owner=${ownerId()}`)
      .then((r) => r.json())
      .then((b: { status: string; views?: View[] }) => {
        setStatus(b.status);
        setViews(b.views ?? []);
      })
      .catch(() => setStatus("error"));
  }, []);

  // Once the page is changed by hand, the dropdown no longer names it.
  const selView = views.find((v) => v.id === sel);
  useEffect(() => {
    if (selView && selView.query !== p.currentQuery) setSel("");
  }, [p.currentQuery, selView]);

  const flash = (m: string) => {
    setMsg(m);
    setTimeout(() => setMsg(null), 2500);
  };

  const save = async () => {
    const n = name.trim();
    if (!n) return;
    const res = await fetch("/api/views", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ owner: ownerId(), name: n, query: p.currentQuery }),
    });
    const b = await res.json().catch(() => ({}));
    if (!res.ok) return flash(b.error ?? "Couldn't save");
    setViews((vs) => [...vs.filter((v) => v.name !== b.view.name), b.view].sort((a, c) => a.name.localeCompare(c.name)));
    setSel(b.view.id);
    setNaming(false);
    setName("");
    flash("Saved ✓");
  };

  const remove = async () => {
    if (!selView || !window.confirm(`Delete the saved view "${selView.name}"?`)) return;
    const res = await fetch(`/api/views?owner=${ownerId()}&id=${selView.id}`, { method: "DELETE" });
    if (!res.ok) return flash("Couldn't delete");
    setViews((vs) => vs.filter((v) => v.id !== selView.id));
    setSel("");
  };

  if (status === "not-configured") return null;
  const off = status === "not-set-up" || status === "error";

  return (
    <div className="field saved-views" style={{ flex: "0 1 230px" }}>
      <label htmlFor="f-view">Saved views</label>
      {naming ? (
        <form
          className="sv-row"
          onSubmit={(e) => {
            e.preventDefault();
            save();
          }}
        >
          <input id="f-view" autoFocus maxLength={60} placeholder="Name, e.g. GGN D2C" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="btn" type="submit" disabled={!name.trim()}>
            Save
          </button>
          <button className="btn" type="button" onClick={() => setNaming(false)} aria-label="Cancel">
            ✕
          </button>
        </form>
      ) : (
        <div className="sv-row">
          <select
            id="f-view"
            value={sel}
            disabled={off}
            title={off ? "Saved views aren't set up yet (run the Phase 4 SQL in Supabase, see README §5)" : undefined}
            onChange={(e) => {
              const v = views.find((x) => x.id === e.target.value);
              setSel(e.target.value);
              if (v) p.onApply(v.query);
            }}
          >
            <option value="">{off ? "Not set up" : views.length ? "Choose…" : "None saved yet"}</option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <button className="btn" onClick={() => setNaming(true)} disabled={off} title="Save the current filters, tab and selection under a name">
            ★
          </button>
          {selView && (
            <button className="btn" onClick={remove} title={`Delete "${selView.name}"`} aria-label="Delete saved view">
              🗑
            </button>
          )}
        </div>
      )}
      {msg && <span className="sv-msg">{msg}</span>}
    </div>
  );
}
