import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Frido Dispatch Pulse",
  description: "Live view of every package against its dispatch cutoff (CPT): pendency, breaches and what to act on next",
};

// Applies the saved theme (Light / Dark) before the first paint, so the page doesn't flash.
const THEME_SCRIPT = `try{var t=localStorage.getItem("theme");if(t==="light"||t==="dark")document.documentElement.dataset.theme=t}catch(e){}`;

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_SCRIPT }} />
      </head>
      <body>{children}</body>
    </html>
  );
}
