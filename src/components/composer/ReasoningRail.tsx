import { useState, type CSSProperties } from "react";
import { Gauge, Zap } from "lucide-react";
import { EffortSlider, effortFlairStyle } from "../effortFlair";
import { effortIndexIn, type EffortStop, type ReasoningEffort } from "./models";

/**
 * The composer's reasoning control (03 P1 #3): the gauge, the effort rail,
 * then the level name, on one 28px line. There is no "Reasoning" word: the
 * slider's accessible name says it, and the rail gets the room. Every provider uses this one block,
 * so every `data-effort-slider` style applies to all of them.
 *
 * The markup keeps the classes the slider styles target (`.reasoning-control`,
 * `.reasoning-heading` with its leading svg and `strong`, `.reasoning-rail`,
 * `.reasoning-ticks`, `.effort-max`); `.compact` lays them out in a row, with
 * the rail inside a row-tall `.reasoning-hit` press target. The
 * rail never disappears: a model with one level shows a disabled rail and
 * "Fixed", so the bar keeps its shape when you switch models.
 */
export function ReasoningRail({
  stops,
  effort,
  onEffort,
  disabled,
  fixedReason = "This model has one reasoning level",
  label = "Reasoning effort",
  fast,
}: {
  stops: EffortStop[];
  effort: ReasoningEffort;
  onEffort: (effort: ReasoningEffort) => void;
  disabled?: boolean;
  fixedReason?: string;
  label?: string;
  /** OpenAI's priority tier, a chip drawn before the rail (CSS order). */
  fast?: { on: boolean; onToggle: (on: boolean) => void };
}) {
  const fixed = stops.length <= 1;
  const index = effortIndexIn(stops, effort);
  const current = stops[index] ?? { value: effort, label: "Default" };
  const count = Math.max(1, stops.length);
  const levelText = fixed ? "Fixed" : current.label;
  const atMax = !fixed && index === count - 1;
  // Hovering a stop previews its name in the level slot (06 B.4 #48); the
  // slot is as wide as the longest name, so neither shifts the bar.
  const [preview, setPreview] = useState<number | null>(null);
  const previewLabel = !fixed && preview !== null && preview !== index ? stops[preview]?.label : undefined;
  const sizes = fixed ? ["Fixed"] : stops.map((stop) => stop.label);
  return (
    <div
      className={`reasoning-control compact${atMax ? " effort-max" : ""}${fixed ? " fixed" : ""}`}
      style={{ "--reasoning-fill": `${count > 1 ? (index / (count - 1)) * 100 : 100}%`, ...effortFlairStyle(index, count) } as CSSProperties}
      title={fixed ? fixedReason : undefined}
    >
      <div className="reasoning-heading">
        <Gauge size={14} aria-hidden="true" />
        {/* Keyed by level so each change replays the slider style's pop-in. */}
        <strong key={levelText} className={previewLabel ? "is-preview" : undefined} aria-hidden="true">
          <span className="reasoning-level-text">{previewLabel ?? levelText}</span>
          {sizes.map((size) => <span key={size} className="reasoning-level-size">{size}</span>)}
        </strong>
        {fast && (
          <button
            type="button"
            className={`fast-tier${fast.on ? " on" : ""}`}
            aria-pressed={fast.on}
            aria-label="Fast: use OpenAI's priority service tier"
            title="Use OpenAI's priority service tier"
            onClick={() => fast.onToggle(!fast.on)}
          >
            <Zap size={12} aria-hidden="true" /><span className="fast-tier-word">Fast</span>
          </button>
        )}
      </div>
      <EffortSlider
        index={index}
        count={count}
        effortValues={stops.map((entry) => entry.value)}
        ariaLabel={label}
        valueText={fixed ? `Fixed. ${fixedReason}` : current.label}
        disabled={disabled || fixed}
        onIndex={(next) => { const stop = stops[next]; if (stop) onEffort(stop.value); }}
        onPreview={fixed ? undefined : setPreview}
      />
    </div>
  );
}
