// Three icons the drawer needs that src/ui/Icon.tsx doesn't have yet, drawn from the same round 3.1
// family (16 px grid, 1.5 px strokes, round caps). They can move into the shared set later.
const PATHS = {
  restart: <path d="M2.75 8a5.25 5.25 0 1 0 1.6-3.8M2.75 2.75v2.75H5.5" />,
  clear: (
    <>
      <circle cx="8" cy="8" r="5.75" />
      <path d="m4 12 8-8" />
    </>
  ),
  external: (
    <path d="M9.25 2.75h4v4M13.25 2.75 7.5 8.5M11.75 9.5v2.75a1 1 0 0 1-1 1h-7a1 1 0 0 1-1-1v-7a1 1 0 0 1 1-1H6.5" />
  ),
};

export type DrawerIconName = keyof typeof PATHS;

export function DrawerIcon({ name, size = 14 }: { name: DrawerIconName; size?: 12 | 14 | 16 }) {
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
      style={{ display: "block", flex: "none" }}
    >
      {PATHS[name]}
    </svg>
  );
}
