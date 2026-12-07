import { memo, useEffect, useState } from "react";
import { Check, ChevronRight, CircleDashed, CircleDot, ListChecks, ShieldAlert, TriangleAlert, X, type LucideIcon } from "lucide-react";
import { latestCompactActivity, type CompactWorkEntry, type CompactWorkState } from "../lib/compactActivity";
import { PixelWorkingMark } from "./PixelWorkingMark";
import "./ActivityStatus.css";

export type ActivityStatusCategory =
  | "research" | "files" | "commands" | "thinking" | "writing" | "agents" | "compaction" | "approval" | "working";

export interface LiveActivityDescriptor {
  category: ActivityStatusCategory;
  label: string;
  /** Only generic waiting may borrow an occasional light-hearted phrase. */
  playful: boolean;
  /** The concrete step in progress (a command line, a file), from the provider's own event. */
  detail?: string;
}

/** Calm, plain verbs for the live line. */
const LIVE_VERBS: Record<string, string> = { research: "Reading", files: "Editing", commands: "Running", thinking: "Thinking" };

function liveDetail(activity: { kind: string; title: string }): string | undefined {
  if (activity.kind !== "command" && activity.kind !== "file") return undefined;
  const line = activity.title.split("\n").find((part) => part.trim())?.trim() ?? "";
  if (!line) return undefined;
  return line.length > 96 ? `${line.slice(0, 95)}…` : line;
}

/** Longest thought shown on the live line; the pill clips anything wider. */
const THOUGHT_CHARS = 88;

/**
 * The model's latest thought for the live line: its newest paragraph with
 * Markdown emphasis removed. A long paragraph shows its newest words, so the
 * line keeps moving while the model thinks. The full text stays in the
 * run's details.
 */
export function liveThought(detail: string | undefined): string | undefined {
  const paragraphs = (detail ?? "").split(/\n+/)
    .map((part) => part.replace(/^\s*(?:#{1,6}\s+|>\s*|[-*]\s+)/, "").replace(/\*\*|__|`/g, "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
  const latest = paragraphs.at(-1);
  if (!latest) return undefined;
  if (latest.length <= THOUGHT_CHARS) return latest;
  const tail = latest.slice(-THOUGHT_CHARS);
  const space = tail.indexOf(" ");
  return `…${space > 0 && space < 24 ? tail.slice(space + 1) : tail}`;
}

/**
 * The single live line for an active run. Concrete operations always win;
 * a trusted final channel reads as "Writing response" without exposing its
 * text in chat. Nothing here guesses from arbitrary titles or prose.
 */
export function describeLiveActivity(
  entries: readonly CompactWorkEntry[],
  options: { awaiting?: "approval" | "input" | null; activeTurnId?: string } = {},
): LiveActivityDescriptor {
  // Blocked runs never borrow progress language or playful phrases.
  if (options.awaiting === "approval") return { category: "approval", label: "Waiting for approval", playful: false };
  if (options.awaiting === "input") return { category: "approval", label: "Waiting for your answer", playful: false };
  const latest = latestCompactActivity(entries, { activeTurnId: options.activeTurnId });
  const activity = latest.activity;
  if (activity) {
    if (activity.kind === "compaction") return { category: "compaction", label: "Compacting context", playful: false };
    if (activity.kind === "agent" && !activity.workType) return { category: "agents", label: "Coordinating agents", playful: false };
    // A remote host's shortened thought carries its own newest text.
    if (activity.kind === "reasoning") return { category: "thinking", label: "Thinking", playful: !activity.detail, detail: liveThought(activity.thought ?? activity.detail) };
    return { category: latest.category, label: LIVE_VERBS[latest.category] ?? latest.label, playful: false, detail: liveDetail(activity) };
  }
  const last = entries.at(-1);
  if (last?.kind === "message" && last.value.role === "assistant" && last.value.streaming) {
    return last.value.phase === "final"
      ? { category: "writing", label: "Writing response", playful: false }
      : { category: "working", label: "Working", playful: false };
  }
  const started = entries.some((entry) => entry.kind !== "message" || entry.value.role === "assistant");
  return started
    ? { category: "working", label: "Working", playful: true }
    : { category: "thinking", label: "Thinking", playful: true };
}

/** Gentle thinking phrases, never shown instead of a concrete operation. */
export const ACTIVITY_STATUS_PHRASES = [
  "Greasing the gears",
  "Connecting the dots",
  "Untangling the threads",
  "Sharpening the pencils",
  "Mulling it over",
  "Polishing the plan",
] as const;

/**
 * Calm by default (2026-11-17): the live line names the real operation and
 * never rotates through light-hearted phrases. Kept switchable in one place.
 */
const PLAYFUL_PHRASES = false as boolean;

/** Generic waiting must last this long before a phrase may appear. */
export const ACTIVITY_PHRASE_DELAY_MS = 3_000;
export const ACTIVITY_PHRASE_INTERVAL_MS = 5_000;

function phraseIndex(seed: string, turn: number): number {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) hash = (hash * 31 + seed.charCodeAt(index)) | 0;
  return (Math.abs(hash) + turn) % ACTIVITY_STATUS_PHRASES.length;
}

/**
 * One timer for the one live status line. It restarts whenever the real
 * label changes. Show the normal status for three seconds, then rotate
 * directly between phrases every five seconds until real activity changes.
 */
function usePlayfulLabel(label: string, enabled: boolean, seed: string): string {
  const [phrase, setPhrase] = useState<string | null>(null);
  useEffect(() => {
    setPhrase(null);
    if (!enabled) return;
    let turn = 0;
    let timer = 0;
    const show = () => {
      setPhrase(ACTIVITY_STATUS_PHRASES[phraseIndex(seed, turn)]);
      turn += 1;
      timer = window.setTimeout(show, ACTIVITY_PHRASE_INTERVAL_MS);
    };
    timer = window.setTimeout(show, ACTIVITY_PHRASE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [label, enabled, seed]);
  return enabled && phrase ? phrase : label;
}

const SETTLED_ICONS: Record<Exclude<CompactWorkState, "running">, LucideIcon> = {
  completed: Check,
  failed: TriangleAlert,
  partial: CircleDot,
  interrupted: X,
  unknown: ListChecks,
};

export const SETTLED_ACTIVITY_LABELS: Record<Exclude<CompactWorkState, "running">, string> = {
  completed: "Work completed",
  failed: "Run failed",
  partial: "Partially completed",
  interrupted: "Work Stopped",
  unknown: "Activity",
};

/**
 * The provider went idle without confirming the turn ended. Truthful either
 * way: no running animation, and no claim that the work completed.
 */
export const UNCONFIRMED_ACTIVITY_LABEL = "Completion unconfirmed";

export interface ActivityStatusProps {
  state: CompactWorkState;
  /** Live: the semantic operation. Settled: optional override of the outcome label. */
  label?: string;
  /** Live only: the step in progress, shown after the verb in code type. */
  detail?: string;
  category?: ActivityStatusCategory;
  /** Quiet trailing context: step count while live, the work summary once settled. */
  summary?: string;
  playful?: boolean;
  /** Settled `unknown` run whose current turn has no terminal event yet. */
  unconfirmed?: boolean;
  /** Stable per run so the occasional phrase never jumps between rows. */
  seed?: string;
  searchMatches?: number;
  /** Identifies the logical run so focus can return after a row remounts. */
  runKey?: string;
  open?: boolean;
  /** Set when the pill expands an inline summary (this id) instead of opening the dialog. */
  controls?: string;
  onOpen: (opener: HTMLButtonElement) => void;
}

/**
 * A single, small, deliberately quiet line. A live run gets the one animated
 * dot-matrix mark (its label names the operation); waiting and settled rows
 * keep a static semantic icon so long histories never animate or tick.
 */
export const ActivityStatus = memo(function ActivityStatus({
  state, label, detail, category = "working", summary, playful = false, unconfirmed = false, seed = "", searchMatches = 0, runKey, open = false, controls, onOpen,
}: ActivityStatusProps) {
  const live = state === "running";
  const waiting = live && category === "approval";
  const pending = !live && unconfirmed;
  const semanticLabel = live ? label || "Working" : label || (pending ? UNCONFIRMED_ACTIVITY_LABEL : SETTLED_ACTIVITY_LABELS[state]);
  const shownLabel = usePlayfulLabel(semanticLabel, PLAYFUL_PHRASES && live && playful && !waiting, seed);
  const shownDetail = live && !waiting ? detail : undefined;
  // Thinking text is prose and changes with every delta: shown, not announced.
  const thought = category === "thinking";
  const announcedDetail = thought ? undefined : shownDetail;
  const Icon = waiting ? ShieldAlert : live ? null : pending ? CircleDashed : SETTLED_ICONS[state];
  const matchText = searchMatches > 0 ? `${searchMatches} match${searchMatches === 1 ? "" : "es"}` : "";
  const accessibleSummary = [summary, matchText].filter(Boolean).join(", ");
  return (
    <div
      className={`activity-status state-${state}${live ? " live" : " settled"}${controls ? " discloses" : ""}${waiting ? " waiting" : ""}${pending ? " unconfirmed" : ""}${searchMatches ? " search-hit" : ""}`}
      data-category={live ? category : undefined}
    >
      {/* Announce real operations only; decorative phrases stay visual. */}
      {live && <span className="sr-only" role="status">{semanticLabel}{announcedDetail ? ` ${announcedDetail}` : ""}</span>}
      <button
        type="button"
        className="activity-status-pill"
        aria-haspopup={controls ? undefined : "dialog"}
        aria-expanded={open}
        aria-controls={controls && open ? controls : undefined}
        aria-label={`${semanticLabel}${announcedDetail ? ` ${announcedDetail}` : ""}. ${controls ? open ? "Hide summary" : "Show summary" : "View activity"}${accessibleSummary ? `: ${accessibleSummary}` : ""}`}
        data-activity-run={runKey}
        onClick={(event) => {
          // WebKit does not focus buttons on pointer activation; the dialog
          // needs a consistent return target for pointer and keyboard users.
          event.currentTarget.focus({ preventScroll: true });
          onOpen(event.currentTarget);
        }}
      >
        <span className={`activity-status-mark${Icon ? "" : " working"}`} aria-hidden="true">
          {Icon ? <Icon size={11} strokeWidth={2.2} /> : <PixelWorkingMark />}
        </span>
        <span className="activity-status-text" aria-hidden="true">
          <span className={`activity-status-label${shownLabel !== semanticLabel ? " playful" : ""}`} key={shownLabel}>{shownLabel}</span>
          {shownDetail
            ? thought
              ? <span className="activity-status-detail thought">{shownDetail}</span>
              : <code className="activity-status-detail" title={shownDetail}>{shownDetail}</code>
            : live && !waiting && <span className="activity-status-ellipsis">…</span>}
        </span>
        {(summary || matchText) && (
          <span className="activity-status-meta" aria-hidden="true">
            {summary}
            {matchText && <b>{matchText}</b>}
          </span>
        )}
        <ChevronRight className="activity-status-chevron" size={12} aria-hidden="true" />
      </button>
    </div>
  );
});
