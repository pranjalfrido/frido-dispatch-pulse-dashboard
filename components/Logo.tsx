/** Frido Dispatch Pulse mark: dark disc, light ring, white pulse line (same drawing as app/icon.svg). */
export default function Logo({ size = 28 }: { size?: number }) {
  return (
    <svg className="logo" width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="30" fill="#111111" />
      <circle cx="32" cy="32" r="28.5" fill="none" stroke="#ffffff" strokeOpacity="0.28" strokeWidth="2" />
      <polyline points="13,34 22,34 26,24 32,44 37,18 41,34 51,34" fill="none" stroke="#ffffff" strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}
