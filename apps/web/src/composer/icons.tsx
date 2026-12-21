// The composer's icons, from the round 3.1 icon family (16 px grid, 1.5 px strokes, round caps).
// Private until M2.7 lands the shared icon primitive in src/ui/; then these move there.
const PATHS = {
  plus: <path d="M8 3.25v9.5M3.25 8h9.5" />,
  chevron: <path d="M3.75 6.25 8 10.5l4.25-4.25" />,
  shield: <path d="M8 1.75 13 3.6v4.2c0 3-2.05 5.25-5 6.45-2.95-1.2-5-3.45-5-6.45V3.6z" />,
  person: (
    <>
      <circle cx="8" cy="5.25" r="2.75" />
      <path d="M2.75 13.75c.55-2.6 2.7-4.25 5.25-4.25s4.7 1.65 5.25 4.25" />
    </>
  ),
  mic: (
    <>
      <rect x="5.75" y="1.75" width="4.5" height="7.5" rx="2.25" />
      <path d="M3.25 7.5a4.75 4.75 0 0 0 9.5 0M8 12.25v2" />
    </>
  ),
  send: <path d="M8 13V3.5M3.75 7.75 8 3.5l4.25 4.25" />,
  stop: <rect x="4" y="4" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
  x: <path d="m4 4 8 8M12 4l-8 8" />,
  queue: (
    <>
      <path d="M2.75 4h10.5M2.75 8h10.5M2.75 12h6" />
      <path d="m11 10.5 2 1.5-2 1.5" />
    </>
  ),
  clock: (
    <>
      <circle cx="8" cy="8" r="6.25" />
      <path d="M8 4.75V8l2.25 1.5" />
    </>
  ),
  image: (
    <>
      <rect x="2" y="2.75" width="12" height="10.5" rx="2" />
      <circle cx="5.75" cy="6.25" r="1.25" />
      <path d="m2.5 12 3.75-3.5 2.5 2.25 2-1.75 3 2.75" />
    </>
  ),
  spinner: <path d="M8 1.75a6.25 6.25 0 1 1-6.25 6.25" />,
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({ name, size = 16 }: { name: IconName; size?: 12 | 14 | 16 }) {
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
