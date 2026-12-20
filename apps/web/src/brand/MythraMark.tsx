import { useId } from "react";
import "./MythraMarkColors.css";

const FOLD = "M495 344 685 229q15-9 30 0l119 71-195 127Z";
const RIGHT = "M704 385 834 300v329q0 17-15 26l-111 67q-20 12-20-12V408Z";
const MID = "M414 405 610 522v217q0 15-13 23l-149 89q-23 14-23-14V454Z";
const LEFT =
  "M190 159q15-9 30 0l395 235q23 14 6 34l-68 78q-12 14-28 4L329 393v316q0 20-17 30-12 7-24 0l-107-64q-17-10-17-30V184q0-17 14-25 6-4 12 0Z";
const CARET = "M463 560 548 638 463 716v-56l24-22-24-22Z";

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
