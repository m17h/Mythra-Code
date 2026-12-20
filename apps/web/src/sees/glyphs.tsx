// The panel's own glyphs, drawn in the Mythra icon family (16 px grid, 1.5 px round strokes; round
// 3.2 icons.js "eye", "book" and "sparkle"). Kept here until the shared icon set takes them.
const svg = {
  viewBox: "0 0 16 16",
  fill: "none",
  stroke: "currentColor",
  strokeWidth: 1.5,
  strokeLinecap: "round",
  strokeLinejoin: "round",
} as const;

export function EyeIcon({ size = 16 }: { size?: 14 | 16 }) {
  return (
    <svg width={size} height={size} {...svg} aria-hidden="true">
      <path d="M1.5 8s2.35-4.5 6.5-4.5S14.5 8 14.5 8s-2.35 4.5-6.5 4.5S1.5 8 1.5 8z" />
      <circle cx="8" cy="8" r="2" />
    </svg>
  );
}

export function BookIcon({ size = 14 }: { size?: 14 | 16 }) {
  return (
    <svg width={size} height={size} {...svg} aria-hidden="true">
      <path d="M3.25 12.75V3.5A1.75 1.75 0 0 1 5 1.75h7.75v9.5H5a1.75 1.75 0 0 0-1.75 1.75A1.75 1.75 0 0 0 5 14.75h7.75" />
    </svg>
  );
}

export function SparkleIcon({ size = 14 }: { size?: 14 | 16 }) {
  return (
    <svg width={size} height={size} {...svg} aria-hidden="true">
      <path d="M8 1.75c.45 3.1 1.55 4.2 4.75 4.75C9.55 7.05 8.45 8.15 8 11.25 7.55 8.15 6.45 7.05 3.25 6.5 6.45 5.95 7.55 4.85 8 1.75z" />
      <path d="M12.5 10.25c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2z" />
    </svg>
  );
}
