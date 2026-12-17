import { Paperclip } from "lucide-react";
import { useTooltip } from "../ui";

/**
 * Context used by the conversation, as a 16px ring in the control bar
 * (03 P1 #7). It replaces the caption line under the composer, so no line can
 * appear and move the composer. Above 80% the ring turns orange and prints
 * the percentage. It is focusable so keyboard users get the tooltip too.
 * Until the conversation has reported any use it is not drawn at all: an
 * empty circle at rest read as a radio button or an unknown control. It
 * first appears during a run, when the bar's end group changes anyway.
 */
export function ContextRing({ percent, cost }: { percent: number | null; cost?: string | null }) {
  const known = percent !== null && Number.isFinite(percent);
  const value = known ? Math.max(0, Math.min(100, percent!)) : 0;
  const warn = value > 80;
  const text = `Context ${Math.round(value)}% used${cost ? ` · ${cost} this thread` : ""}`;
  const { triggerProps, tooltip } = useTooltip({ content: text, placement: "top" });
  if (!known) return null;
  const radius = 6;
  const circumference = 2 * Math.PI * radius;
  return <>
    <span
      {...triggerProps}
      className={`context-ring${warn ? " warn" : ""}`}
      role="img"
      tabIndex={0}
      aria-label={text}
    >
      <svg width="16" height="16" viewBox="0 0 16 16" aria-hidden="true">
        <circle className="context-ring-track" cx="8" cy="8" r={radius} />
        <circle
          className="context-ring-value"
          cx="8"
          cy="8"
          r={radius}
          strokeDasharray={`${(value / 100) * circumference} ${circumference}`}
          transform="rotate(-90 8 8)"
        />
      </svg>
      {warn && <span className="context-ring-number ui-num" aria-hidden="true">{Math.round(value)}%</span>}
    </span>
    {tooltip}
  </>;
}

/** Attach (03 P1 #1): a 28px paperclip, or a count chip once files are attached. */
export function AttachButton({ count, onClick }: { count: number; onClick: () => void }) {
  return (
    <button
      type="button"
      className={`toolbar-button attach-button${count ? " has-attachments" : ""}`}
      data-ct-control="attach"
      onClick={onClick}
      title="Attach files or images"
      aria-label={count ? `Attach files, ${count} attached` : "Attach files or images"}
    >
      <Paperclip size={16} aria-hidden="true" />
      {count > 0 && <span className="ui-num">{count}</span>}
    </button>
  );
}
