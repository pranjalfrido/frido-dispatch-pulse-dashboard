"use client";

import { useEffect, useId, useMemo, useRef, useState } from "react";

/**
 * Multi-select dropdown with search, "Select all (shown)" and "Clear".
 * An empty selection means "All".
 */
export default function MultiSelect(p: {
  label: string;
  options: string[];
  value: string[];
  onChange: (v: string[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const root = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    search.current?.focus();
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  useEffect(() => {
    if (!open) setQ("");
  }, [open]);

  const shown = useMemo(() => {
    const s = q.trim().toLowerCase();
    return s ? p.options.filter((o) => o.toLowerCase().includes(s)) : p.options;
  }, [p.options, q]);

  const sel = new Set(p.value);
  const toggle = (o: string) => p.onChange(sel.has(o) ? p.value.filter((x) => x !== o) : [...p.value, o]);
  const selectShown = () => p.onChange([...new Set([...p.value, ...shown])]);

  const summary = !p.value.length ? "All" : p.value.length === 1 ? p.value[0] : `${p.value.length} selected`;

  return (
    <div className="field ms" ref={root}>
      <label htmlFor={id}>{p.label}</label>
      <button
        id={id}
        type="button"
        className={`ms-btn ${p.value.length ? "has" : ""}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
        title={p.value.join(", ") || "All"}
      >
        <span className="ms-sum">{summary}</span>
        {p.value.length > 0 && (
          <span
            className="ms-x"
            role="button"
            aria-label={`Clear ${p.label}`}
            onClick={(e) => {
              e.stopPropagation();
              p.onChange([]);
            }}
          >
            ×
          </span>
        )}
        <span className="ms-caret" aria-hidden>
          ▾
        </span>
      </button>
      {open && (
        <div className="ms-pop" role="listbox" aria-multiselectable>
          <input
            ref={search}
            className="ms-search"
            placeholder={`Search ${p.label.toLowerCase()}…`}
            value={q}
            onChange={(e) => setQ(e.target.value)}
          />
          <div className="ms-actions">
            <button type="button" onClick={selectShown} disabled={!shown.length}>
              Select all{q ? " shown" : ""}
            </button>
            <button type="button" onClick={() => p.onChange([])} disabled={!p.value.length}>
              Clear
            </button>
            <span className="dim">{p.value.length ? `${p.value.length} selected` : "All"}</span>
          </div>
          <div className="ms-list">
            {shown.map((o) => (
              <label key={o} className="ms-opt">
                <input type="checkbox" checked={sel.has(o)} onChange={() => toggle(o)} />
                <span>{o}</span>
              </label>
            ))}
            {!shown.length && <div className="ms-empty">No matches</div>}
          </div>
        </div>
      )}
    </div>
  );
}
