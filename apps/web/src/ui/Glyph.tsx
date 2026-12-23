import type { CSSProperties, ReactNode } from "react";

/** The frame of a drawn icon: the 16 px grid, 1.5 px strokes, round caps. Its paths go inside. */
export function Glyph({
  size,
  style,
  children,
}: {
  size: 12 | 14 | 16;
  style?: CSSProperties;
  children: ReactNode;
}) {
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
      style={{ flex: "none", ...style }}
    >
      {children}
    </svg>
  );
}
