import "./SubagentPolicyEditor.css";
import { Check, Minus, Plus, ShieldCheck } from "lucide-react";
import { Switch } from "./SettingsBits";
import { MAX_SUBAGENT_CONCURRENCY } from "../lib/childAgents";
import type { ProjectSubagentSettings } from "../types";

/** The 1–24 "Max running at once" stepper Settings shows for a scope. */
export function SubagentLimitStepper({ value, label, onChange }: {
  value: number;
  /** Names the scope, such as "app default" or a project name. */
  label: string;
  onChange: (next: number) => void;
}) {
  return (
    <div className="number-stepper" role="group" aria-label={`Maximum sub-agents running at once, ${label}`}>
      {/* `data-settings-focus`: a Settings search lands on these, not on the
          row's info button, which opens its popover on focus. */}
      <button
        type="button"
        aria-label="Fewer sub-agents at once"
        data-settings-focus
        disabled={value <= 1}
        onClick={() => onChange(Math.max(1, value - 1))}
      ><Minus size={13} /></button>
      <strong aria-live="polite" aria-atomic="true">{value}<span className="sr-only"> at once</span></strong>
      <button
        type="button"
        aria-label="More sub-agents at once"
        data-settings-focus
        disabled={value >= MAX_SUBAGENT_CONCURRENCY}
        onClick={() => onChange(Math.min(MAX_SUBAGENT_CONCURRENCY, value + 1))}
      ><Plus size={13} /></button>
    </div>
  );
}

/**
 * One scope's sub-agent defaults: whether the model may delegate and how many
 * sub-agents may run at once. There is no roster: the user names the
 * sub-agents they want in a message, or the agent chooses, from every
 * signed-in provider.
 */
export function SubagentPolicyEditor({ policy, disabled, scopeLabel, onChange }: {
  policy: ProjectSubagentSettings;
  disabled: boolean;
  scopeLabel: string;
  onChange: (next: ProjectSubagentSettings) => void;
}) {
  return (
    <div className={`subagent-policy-editor ${disabled ? "disabled" : ""}`} inert={disabled ? true : undefined}>
      <div className="policy-card">
        <div className={`policy-row ${policy.enabled ? "on" : ""}`}>
          <span>
            <strong>Sub-agents</strong>
            <small>{policy.enabled
              ? "The model may split a turn across parallel sub-agents."
              : "Sub-agents are off for this setup."}</small>
          </span>
          <Switch checked={policy.enabled} label="Allow sub-agent spawning" onChange={() => onChange({ ...policy, enabled: !policy.enabled })} />
        </div>

        {/* Editable with the switch off too: the switch only affects older
            threads, while the limit applies to every thread using this setup. */}
        <div className="policy-row">
          <span>
            <strong>Max running at once</strong>
            <small>Across every provider. Name providers or models in your message, or let the agent choose.</small>
          </span>
          <SubagentLimitStepper value={policy.maxConcurrent} label={scopeLabel}
            onChange={(maxConcurrent) => onChange({ ...policy, maxConcurrent })} />
        </div>
      </div>

      <ul className="policy-guarantees" aria-label="Sub-agent boundaries">
        <li><ShieldCheck size={13} aria-hidden="true" /> Inherits your permission mode</li>
        <li><Check size={13} aria-hidden="true" /> Runs in the thread’s own folder</li>
        <li><Check size={13} aria-hidden="true" /> Sub-agents cannot delegate further</li>
        <li><Check size={13} aria-hidden="true" /> Uses only signed-in providers</li>
      </ul>
    </div>
  );
}
