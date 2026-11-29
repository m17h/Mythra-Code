import "./SubagentPolicyEditor.css";
import { Check, Minus, Plus, ShieldCheck } from "lucide-react";
import { Switch } from "./SettingsBits";
import { MAX_SUBAGENT_CONCURRENCY } from "../lib/childAgents";
import type { ProjectSubagentSettings } from "../types";

/**
 * One scope's sub-agent defaults: whether the model may delegate and how many
 * sub-agents may run at once. There is no roster: the user names the
 * sub-agents they want in a message, or the agent chooses, from every
 * signed-in provider.
 */
export function SubagentPolicyEditor({ policy, disabled, onChange }: {
  policy: ProjectSubagentSettings;
  disabled: boolean;
  onChange: (next: ProjectSubagentSettings) => void;
}) {
  const simultaneousCeiling = MAX_SUBAGENT_CONCURRENCY;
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

        <div className={`policy-row ${policy.enabled ? "" : "muted"}`}>
          <span>
            <strong>Max running at once</strong>
            <small>Across every provider. Name providers or models in your message, or let the agent choose.</small>
          </span>
          <div className="number-stepper" aria-label="Maximum concurrent sub-agents">
            <button
              type="button"
              aria-label="Fewer concurrent sub-agents"
              disabled={!policy.enabled || policy.maxConcurrent <= 1}
              onClick={() => onChange({ ...policy, maxConcurrent: Math.max(1, policy.maxConcurrent - 1) })}
            ><Minus size={13} /></button>
            <strong>{policy.maxConcurrent}</strong>
            <button
              type="button"
              aria-label="More concurrent sub-agents"
              disabled={!policy.enabled || policy.maxConcurrent >= simultaneousCeiling}
              onClick={() => onChange({ ...policy, maxConcurrent: Math.min(simultaneousCeiling, policy.maxConcurrent + 1) })}
            ><Plus size={13} /></button>
          </div>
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
