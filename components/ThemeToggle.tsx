"use client";

import { useEffect, useState } from "react";

type Theme = "auto" | "light" | "dark";
const NEXT: Record<Theme, Theme> = { auto: "light", light: "dark", dark: "auto" };
const LABEL: Record<Theme, string> = { auto: "◐ Auto", light: "☀ Light", dark: "☾ Dark" };

/** Light / Dark / Auto (follows the computer's setting). Saved per browser. */
export default function ThemeToggle() {
  const [theme, setTheme] = useState<Theme>("auto");
  useEffect(() => {
    const t = localStorage.getItem("theme");
    if (t === "light" || t === "dark") setTheme(t);
  }, []);
  const change = () => {
    const t = NEXT[theme];
    setTheme(t);
    if (t === "auto") {
      localStorage.removeItem("theme");
      delete document.documentElement.dataset.theme;
    } else {
      localStorage.setItem("theme", t);
      document.documentElement.dataset.theme = t;
    }
  };
  return (
    <button className="btn" onClick={change} title="Colour theme: Auto follows your computer's light/dark setting. Click to switch.">
      {LABEL[theme]}
    </button>
  );
}
