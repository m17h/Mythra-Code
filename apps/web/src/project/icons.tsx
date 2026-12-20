// Icons the project surfaces need that src/ui/Icon.tsx doesn't have yet, from the same family
// (round 3.2 icons.js: 16 px grid, 1.5 px strokes, round caps). Move them to src/ui/ when another
// surface needs one.
const PATHS = {
  book: (
    <path d="M3.25 12.75V3.5A1.75 1.75 0 0 1 5 1.75h7.75v9.5H5a1.75 1.75 0 0 0-1.75 1.75A1.75 1.75 0 0 0 5 14.75h7.75" />
  ),
  file: (
    <>
      <path d="M9.25 1.75H4.5A1.5 1.5 0 0 0 3 3.25v9.5a1.5 1.5 0 0 0 1.5 1.5h7a1.5 1.5 0 0 0 1.5-1.5V5.5z" />
      <path d="M9.25 1.75V5.5H13" />
    </>
  ),
  external: (
    <path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.75 9.5v2.75a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H6.5" />
  ),
  checks: (
    <path d="m2.25 4.25 1.25 1.25 2.25-2.5M2.25 10.25l1.25 1.25 2.25-2.5M8.25 4.5h5.5M8.25 10.5h5.5" />
  ),
  sparkle: (
    <>
      <path d="M8 1.75c.45 3.1 1.55 4.2 4.75 4.75C9.55 7.05 8.45 8.15 8 11.25 7.55 8.15 6.45 7.05 3.25 6.5 6.45 5.95 7.55 4.85 8 1.75z" />
      <path d="M12.5 10.25c.2 1.3.7 1.8 2 2-1.3.2-1.8.7-2 2-.2-1.3-.7-1.8-2-2 1.3-.2 1.8-.7 2-2z" />
    </>
  ),
  info: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 7.25v4" />
      <circle cx="8" cy="5" r="0.8" fill="currentColor" stroke="none" />
    </>
  ),
  search: (
    <>
      <circle cx="7" cy="7" r="4.25" />
      <path d="m10.2 10.2 3.3 3.3" />
    </>
  ),
} as const;

export type ProjectIconName = keyof typeof PATHS;

export function PIcon({ name, size = 14 }: { name: ProjectIconName; size?: 12 | 14 | 16 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.5"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      style={{ flex: "none" }}
    >
      {PATHS[name]}
    </svg>
  );
}
