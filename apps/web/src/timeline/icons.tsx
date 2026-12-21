// The timeline's icons and spinner. Private stand-ins until M2.7's `src/ui/` primitives land; the
// coordinator swaps them then. 24-unit strokes, drawn at 12, 14 or 16 px (primitives.md).
import { useLayoutEffect, useRef } from "react";
import styles from "./icons.module.css";

const PATHS = {
  chevron: "M9 6l6 6-6 6",
  check: "M5 12.5l4.5 4.5L19 7",
  x: "M6 6l12 12M18 6L6 18",
  terminal: "M4 6l6 6-6 6M12 18h8",
  file: "M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8zM14 3v5h5",
  pencil: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
  search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
  globe:
    "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z",
  plug: "M9 3v5M15 3v5M6 8h12v3a6 6 0 0 1-12 0zM12 17v4",
  thought: "M12 4a6 6 0 0 1 3.5 10.9V17h-7v-2.1A6 6 0 0 1 12 4zM10 20h4",
  dot: "M12 12h.01",
  info: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 11v6M12 7.5h.01",
  alert: "M12 3l9.5 17h-19zM12 10v4M12 17h.01",
  xCircle: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM9 9l6 6M15 9l-6 6",
  stop: "M7 7h10v10H7z",
  clock: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 7v5l3 2",
  agents:
    "M12 5.5a2 2 0 1 0 0-.01M5 18.5a2 2 0 1 0 0-.01M19 18.5a2 2 0 1 0 0-.01M12 7.5v4M12 11.5l-5.5 5M12 11.5l5.5 5",
  shield: "M12 3l7 3v6c0 4.4-3 7.6-7 9-4-1.4-7-4.6-7-9V6z",
  expand: "M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7",
  code: "M8 8l-4 4 4 4M16 8l4 4-4 4",
  copy: "M9 9h10v10H9zM5 15V5h10",
  wrap: "M4 6h16M4 12h13a3 3 0 0 1 0 6h-4M15 16l-2 2 2 2M4 18h5",
  arrowDown: "M12 5v14M6 13l6 6 6-6",
  download: "M12 4v11M7 10l5 5 5-5M5 20h14",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2-2 5 5M15.5 9.5h.01",
  chevronLeft: "M15 6l-6 6 6 6",
  chart: "M4 4v16h16M8 16v-5M12 16V8M16 16v-3",
  camera: "M4 8h3l2-3h6l2 3h3v11H4zM12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z",
  sparkle: "M12 3l2 6 6 2-6 2-2 6-2-6-6-2 6-2zM19 3v4M17 5h4",
  diagram: "M4 4h6v5H4zM14 15h6v5h-6zM7 9v4h10v2",
  block: "M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM5.6 5.6l12.8 12.8",
  undo: "M9 4L4 9l5 5M4 9h10.5a5.5 5.5 0 0 1 0 11H11",
  redo: "M15 4l5 5-5 5M20 9H9.5a5.5 5.5 0 0 0 0 11H13",
} as const;

export type IconName = keyof typeof PATHS;

export function Icon({
  name,
  size = 14,
  className,
}: {
  name: IconName;
  size?: 12 | 14 | 16 | 20;
  className?: string | undefined;
}) {
  return (
    <svg
      className={className ? `${styles.icon} ${className}` : styles.icon}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** One turn per 800 ms. Every spinner starts at the same phase of the document clock, so ten of them
 * turn as one (motion.md rule 7). */
const PERIOD = 800;

export function Spinner({ size = 14 }: { size?: 12 | 14 | 16 }) {
  const ref = useRef<SVGSVGElement>(null);
  useLayoutEffect(() => {
    ref.current?.style.setProperty("animation-delay", `${-(performance.now() % PERIOD)}ms`);
  }, []);
  return (
    <svg
      ref={ref}
      className={styles.spinner}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="8" className={styles.track} />
      <path d="M12 4a8 8 0 0 1 8 8" />
    </svg>
  );
}
