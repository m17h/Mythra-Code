import { useId } from "react";
import { CARET, FOLD, LEFT, MID, RIGHT } from "./markPaths.ts";
import "./MythraMarkColors.css";

/** The static brand mark (the sidebar's brand row). Its gradients are the brand's own (`--mark-*`). */
export function MythraMark({ size = 18 }: { size?: number }) {
  const id = `mark-${useId().replace(/[^\w-]/g, "")}`;
  return (
    <svg
      className="mythra-mark"
      width={size}
      height={size}
      viewBox="0 0 1024 1024"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient
          id={`${id}-a`}
          x1="170"
          y1="180"
          x2="620"
          y2="700"
          gradientUnits="userSpaceOnUse"
        >
          <stop className="mythra-mark-stop--cyan-a" stopColor="#FFC15E" />
          <stop className="mythra-mark-stop--cyan-b" offset="1" stopColor="#FF9A2E" />
        </linearGradient>
        <linearGradient
          id={`${id}-b`}
          x1="430"
          y1="400"
          x2="610"
          y2="840"
          gradientUnits="userSpaceOnUse"
        >
          <stop className="mythra-mark-stop--blue-a" stopColor="#FF7A1F" />
          <stop className="mythra-mark-stop--blue-b" offset="1" stopColor="#E8480C" />
        </linearGradient>
        <linearGradient
          id={`${id}-f`}
          x1="500"
          y1="230"
          x2="820"
          y2="430"
          gradientUnits="userSpaceOnUse"
        >
          <stop className="mythra-mark-stop--fold-a" stopColor="#F96A16" />
          <stop className="mythra-mark-stop--fold-b" offset="1" stopColor="#D9480A" />
        </linearGradient>
      </defs>
      <path d={FOLD} fill={`url(#${id}-f)`} />
      <path d={RIGHT} fill={`url(#${id}-a)`} />
      <path d={MID} fill={`url(#${id}-b)`} />
      <path d={LEFT} fill={`url(#${id}-a)`} />
      <path d={CARET} fill="var(--mythra-mark-caret, #fff4e6)" />
    </svg>
  );
}
