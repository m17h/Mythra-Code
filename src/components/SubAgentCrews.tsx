import { useEffect, useId, useMemo, useRef, useState, type FormEvent, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { AlertTriangle, Check, ChevronDown, Copy, CreditCard, Minus, Plus, RotateCcw, Star, Trash2, UsersRound, X } from "lucide-react";
import { ProviderLogo } from "./BrandLogos";
import { AppSelectMenu, type AppSelectOption } from "./AppSelectMenu";
import { rovingChoiceKeyDown } from "./SettingsBits";
import { useMenuKeyboard } from "../hooks/useMenuKeyboard";
import { defaultChildAgentModel, defaultChildAgentModelIssue, modelOptionsFor, type ChildAgentModelCatalogs } from "./subAgentModelOptions";
import {
  CHILD_AGENT_PROVIDERS,
  CHILD_AGENT_REASONING_EFFORTS,
  MAX_CHILD_AGENT_PRESETS,
  apiKeyBilledProvider,
  childAgentModel,
  crewConcurrency,
  crewMember,
  isReasoningEffort,
  providerDisplayName,
  providerSignInIssue,
  isValidChildAgentId,
  normalizeChildAgentId,
  uniqueChildAgentId,
  type ChildAgentReadiness,
} from "../lib/childAgents";
import { favoriteModels, type ModelFavorites } from "../lib/modelFavorites";
import { isRelayProvider } from "../lib/providerIds";
import type { ChildAgentPreset, ChildAgentTarget, Provider, SubagentCrewEdit } from "../types";
import "./SubAgentCrews.css";

/**
 * Crews the user builds for Mythra Code sub-agents ("My crews" mode).
 *
 * A crew is a named list of members, each a fixed provider and model with its
 * own reasoning rule, plus how many may run at once. A conversation picks one
 * crew with a single click and may change its members for itself only; the
 * parent agent can then use only those members. Saved crews are the
 * `childAgentPresets` setting, so presets from earlier versions appear here.
 */

/** Most members one crew holds; each member is one worker slot. */
export const MAX_CREW_MEMBERS = 12;

const EFFORT_LABELS: Record<string, string> = {
  low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Maximum", ultra: "Ultra",
};

/**
 * Reasoning as one short choice: the parent's level, the agent picks a level
 * per task up to a ceiling ("Up to High"), or a fixed level ("Always High").
 */
const REASONING_CHOICES: AppSelectOption[] = [
  { value: "inherit", label: "Same as parent" },
  ...CHILD_AGENT_REASONING_EFFORTS.map((effort) => ({
    value: `agent:${effort}`,
    label: `Up to ${EFFORT_LABELS[effort]}`,
    keywords: "agent decides chooses ceiling",
  })),
  ...CHILD_AGENT_REASONING_EFFORTS.map((effort) => ({
    value: `fixed:${effort}`,
    label: `Always ${EFFORT_LABELS[effort]}`,
    keywords: "fixed",
  })),
];

function reasoningValue(member: ChildAgentTarget): string {
  if (member.reasoningMode === "fixed") return `fixed:${member.reasoningEffort}`;
  if (member.reasoningMode === "agent") return `agent:${member.reasoningMaxEffort}`;
  return "inherit";
}

function withReasoning(member: ChildAgentTarget, value: string): ChildAgentTarget {
  const [mode, effort] = value.split(":");
  if (mode === "fixed" && isReasoningEffort(effort)) return { ...member, reasoningMode: "fixed", reasoningEffort: effort };
  if (mode === "agent" && isReasoningEffort(effort)) return { ...member, reasoningMode: "agent", reasoningMaxEffort: effort };
  return { ...member, reasoningMode: "inherit" };
}

/** A new member on `provider`, with a unique ID and the provider's default model. */
export function newCrewMember(provider: Provider, existing: ChildAgentTarget[], catalogs: ChildAgentModelCatalogs | undefined): ChildAgentTarget | null {
  const model = defaultChildAgentModel(provider, catalogs);
  if (model === undefined) return null;
  const name = providerDisplayName(provider);
  const sameProvider = existing.filter((member) => member.provider === provider).length;
  return {
    id: uniqueChildAgentId(provider, existing),
    provider,
    model,
    label: sameProvider ? `${name} ${sameProvider + 1}` : name,
    description: "",
    enabled: true,
    reasoningMode: "agent",
    reasoningEffort: "medium",
    reasoningMaxEffort: "high",
  };
}

/** Members a new crew starts with: one per subscription provider that is ready. */
export function starterCrewMembers(readiness: ChildAgentReadiness, catalogs: ChildAgentModelCatalogs | undefined): ChildAgentTarget[] {
  const members: ChildAgentTarget[] = [];
  for (const provider of ["claude", "openai", "cursor"] as const) {
    if (providerSignInIssue(provider, readiness) || defaultChildAgentModelIssue(provider, catalogs)) continue;
    const member = newCrewMember(provider, members, catalogs);
    if (member) members.push(member);
  }
  return members;
}

/**
 * An opaque ID for a new crew ("crew-" and 10 random base-36 characters).
 * Threads remember their crew by ID, so it must never come from the editable
 * name: a deleted "Crew 1" and a new "Crew 1" are different crews.
 */
function newCrewId(existing: readonly ChildAgentPreset[]): string {
  const alphabet = "0123456789abcdefghijklmnopqrstuvwxyz";
  for (;;) {
    const bytes = new Uint8Array(10);
    if (globalThis.crypto?.getRandomValues) globalThis.crypto.getRandomValues(bytes);
    else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
    const id = `crew-${Array.from(bytes, (byte) => alphabet[byte % 36]).join("")}`;
    if (isValidChildAgentId(id) && normalizeChildAgentId(id) === id && !existing.some((crew) => crew.id === id)) return id;
  }
}

/** A crew ready to save, with a new opaque ID and a limit that fits its members. */
export function makeCrew(name: string, members: ChildAgentTarget[], maxConcurrent: number, existing: readonly ChildAgentPreset[]): ChildAgentPreset {
  const targets = members.map(crewMember);
  const trimmed = name.trim().slice(0, 60) || "Crew";
  return {
    id: newCrewId(existing),
    name: trimmed,
    policy: { enabled: true, maxConcurrent: crewConcurrency(maxConcurrent, targets), childAgents: { enabled: targets.length > 0, targets } },
  };
}

/** "Crew 2", "Crew 3", ... the first name not taken. */
export function nextCrewName(existing: readonly ChildAgentPreset[]): string {
  for (let index = existing.length + 1; ; index += 1) {
    const name = `Crew ${index}`;
    if (!existing.some((crew) => crew.name === name)) return name;
  }
}

/**
 * A name field that keeps exactly what the user types while it has focus.
 * Settings saves (and trims) as you go; without this, a saved value flowing
 * back mid-typing would eat the space in "Code Review". Every keystroke is
 * still committed; the trimmed value (or `fallback` when empty) on blur.
 */
function NameInput({ value, onCommit, fallback, ...rest }: Omit<InputHTMLAttributes<HTMLInputElement>, "value" | "onChange" | "onBlur" | "onFocus"> & {
  value: string;
  onCommit: (value: string) => void;
  fallback: string;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <input
      {...rest}
      value={draft ?? value}
      onFocus={() => setDraft(value)}
      onChange={(event) => { setDraft(event.target.value); onCommit(event.target.value); }}
      onBlur={(event) => {
        const finished = event.target.value.trim() || fallback;
        setDraft(null);
        if (finished !== value) onCommit(finished);
      }}
    />
  );
}

interface MemberListProps {
  members: ChildAgentTarget[];
  onChange: (members: ChildAgentTarget[]) => void;
  readiness: ChildAgentReadiness;
  modelCatalogs?: ChildAgentModelCatalogs;
  modelFavorites?: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
  disabled?: boolean;
  /** Member names can be edited (Settings); the composer keeps them read-only. */
  renameable?: boolean;
  onUnavailable?: (message: string) => void;
}

/** The editable member rows of one crew, with an Add menu. */
export function CrewMemberList(props: MemberListProps) {
  const { members, onChange, readiness, disabled } = props;
  const update = (id: string, patch: Partial<ChildAgentTarget>) => onChange(members.map((member) => member.id === id ? { ...member, ...patch } : member));
  return (
    <div className="crew-members">
      {members.length ? (
        <ul className="crew-member-list" aria-label="Crew members">
          {members.map((member) => {
            const signIn = providerSignInIssue(member.provider, readiness);
            const apiBilled = apiKeyBilledProvider(member.provider, readiness);
            const model = childAgentModel(member);
            const modelOptions = modelOptionsFor(member.provider, props.modelCatalogs, model);
            return (
              <li key={member.id} className={`crew-member ${signIn ? "unavailable" : ""}`}>
                <span className={`crew-member-mark ${member.provider}`} aria-hidden="true">
                  <ProviderLogo provider={member.provider} size={13} />
                </span>
                <span className="crew-member-name">
                  {props.renameable && !disabled ? (
                    <NameInput
                      aria-label={`Name of ${member.label || member.id}`}
                      value={member.label}
                      maxLength={80}
                      fallback={providerDisplayName(member.provider)}
                      onCommit={(label) => update(member.id, { label })}
                    />
                  ) : <strong title={member.label || member.id}>{member.label || member.id}</strong>}
                  {(signIn || apiBilled || isRelayProvider(member.provider)) && (
                    <span className="crew-member-flags">
                      {signIn && <span className="crew-flag warn" title={signIn}><AlertTriangle size={10} aria-hidden="true" /> Not signed in</span>}
                      {apiBilled && <span className="crew-flag cost" title="This provider bills your API key. The first time the agent uses it in a thread, Mythra Code asks you to allow it."><CreditCard size={10} aria-hidden="true" /> API key · asks first</span>}
                      {member.provider === "openai_custom" && <span className="crew-flag cost" title="OpenAI Experimental bills its API key per token. The first time the agent uses it in a thread, Mythra Code asks you to allow it."><CreditCard size={10} aria-hidden="true" /> API key · asks first</span>}
                      {member.provider === "openrouter" && <span className="crew-flag cost" title="OpenRouter bills your OpenRouter key per token. The first time the agent uses it in a thread, Mythra Code asks you to allow it, unless the model is one of OpenRouter's free models (ending in :free)."><CreditCard size={10} aria-hidden="true" /> Per token · asks first</span>}
                    </span>
                  )}
                </span>
                <span className="crew-member-model">
                  {disabled ? (
                    <ReadOnlyChoice label={`Model for ${member.label || member.id}`} value={modelOptions.find((option) => option.value === model)?.label ?? (model || "Default model")} />
                  ) : <AppSelectMenu
                    portal
                    ariaLabel={`Model for ${member.label || member.id}`}
                    value={model}
                    options={modelOptions}
                    searchable={modelOptions.length > 8}
                    favorites={favoriteModels(props.modelFavorites ?? {}, member.provider)}
                    {...(props.onToggleModelFavorite ? { onToggleFavorite: (value: string) => props.onToggleModelFavorite?.(member.provider, value) } : {})}
                    placeholder={member.provider === "openrouter" ? "Choose an OpenRouter model" : member.provider === "lmstudio" ? "Choose an LM Studio model" : "Choose a model"}
                    emptyMessage={member.provider === "openai_custom" ? "No models yet. Add one by ID in Settings → Models & accounts." : "No models are listed for this provider. Refresh models in Settings."}
                    onChange={(value) => update(member.id, { model: value })}
                  />}
                </span>
                <span className="crew-member-reasoning">
                  {disabled ? (
                    <ReadOnlyChoice label={`Reasoning for ${member.label || member.id}`} value={REASONING_CHOICES.find((option) => option.value === reasoningValue(member))?.label ?? "Same as parent"} />
                  ) : <AppSelectMenu
                    portal
                    ariaLabel={`Reasoning for ${member.label || member.id}`}
                    value={reasoningValue(member)}
                    options={member.provider === "openai_custom" ? REASONING_CHOICES.filter((option) => !option.value.endsWith(":ultra")) : REASONING_CHOICES}
                    onChange={(value) => onChange(members.map((entry) => entry.id === member.id ? withReasoning(entry, value) : entry))}
                  />}
                </span>
                {!disabled && (
                  <button type="button" className="icon-button tiny subtle crew-member-remove" aria-label={`Remove ${member.label || member.id}`} title="Remove"
                    onClick={() => onChange(members.filter((entry) => entry.id !== member.id))}>
                    <X size={12} />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      ) : <p className="crew-empty">No members yet. Add the providers and models this crew may use.</p>}
      {!disabled && members.length < MAX_CREW_MEMBERS && (
        <AddMemberMenu
          readiness={readiness}
          modelCatalogs={props.modelCatalogs}
          onAdd={(provider) => {
            const member = newCrewMember(provider, members, props.modelCatalogs);
            if (!member) {
              props.onUnavailable?.(defaultChildAgentModelIssue(provider, props.modelCatalogs) ?? "Load this provider's models first.");
              return;
            }
            onChange([...members, member]);
          }}
          onUnavailable={props.onUnavailable}
        />
      )}
    </div>
  );
}

/** A locked member's model or reasoning: shown, not offered as a menu. */
function ReadOnlyChoice({ label, value }: { label: string; value: string }) {
  return (
    <span className="crew-readonly" aria-label={`${label}: ${value}`} title={value}>
      <span aria-hidden="true">{value}</span>
    </span>
  );
}

function AddMemberMenu({ readiness, modelCatalogs, onAdd, onUnavailable }: {
  readiness: ChildAgentReadiness;
  modelCatalogs?: ChildAgentModelCatalogs;
  onAdd: (provider: Provider) => void;
  onUnavailable?: (message: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const menuId = useId();
  const rootRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const menuRef = useRef<HTMLUListElement | null>(null);
  // The shared menu contract: focus the first item on open, ↑/↓/Home/End,
  // type-ahead, and Escape closes only this menu and returns to the button.
  const keys = useMenuKeyboard({ open, setOpen, menuRef, triggerRef, initial: "first" });
  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => { if (!rootRef.current?.contains(event.target as Node)) setOpen(false); };
    document.addEventListener("pointerdown", onPointer, true);
    // Inside a scrolling popover or pane the menu opens downward; bring it
    // into view rather than leaving it below the fold.
    const frame = requestAnimationFrame(() => menuRef.current?.scrollIntoView?.({ block: "nearest" }));
    return () => {
      document.removeEventListener("pointerdown", onPointer, true);
      cancelAnimationFrame(frame);
    };
  }, [open]);
  return (
    <div className="crew-add" ref={rootRef} data-sa-nested-open={open || undefined}>
      <button ref={triggerRef} type="button" className="crew-add-button" aria-haspopup="menu" aria-expanded={open} aria-controls={open ? menuId : undefined}
        onPointerDown={keys.onTriggerPointerDown} onKeyDown={keys.onTriggerKeyDown} onClick={() => setOpen((value) => !value)}>
        <Plus size={12} aria-hidden="true" /> Add member <ChevronDown size={11} aria-hidden="true" />
      </button>
      {open && (
        <ul ref={menuRef} className="crew-add-menu" id={menuId} role="menu" aria-label="Add a member" onKeyDown={keys.onMenuKeyDown}>
          {CHILD_AGENT_PROVIDERS.map((provider) => {
            const issue = providerSignInIssue(provider, readiness) || defaultChildAgentModelIssue(provider, modelCatalogs) || "";
            const apiBilled = apiKeyBilledProvider(provider, readiness);
            return (
              <li key={provider} role="none">
                <button type="button" role="menuitem" tabIndex={-1} aria-disabled={Boolean(issue) || undefined} className={issue ? "unavailable" : ""}
                  onClick={() => {
                    if (issue) { onUnavailable?.(issue); return; }
                    keys.select(() => onAdd(provider));
                  }}>
                  <ProviderLogo provider={provider} size={12} />
                  <span>
                    <strong>{providerDisplayName(provider)}</strong>
                    <small>{issue || (apiBilled ? "Your API key · asks before starting"
                      : provider === "openrouter" ? "Per token · asks first unless :free"
                        : provider === "openai_custom" ? "Your API key · asks before starting"
                        : provider === "lmstudio" ? "Local model on this computer"
                          : "Your subscription")}</small>
                  </span>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function ConcurrencyStepper({ value, max, disabled, onChange, label = "Max running at once" }: {
  value: number;
  max: number;
  disabled?: boolean;
  onChange: (value: number) => void;
  label?: string;
}) {
  const ceiling = Math.max(1, max);
  return (
    <div className="number-stepper crew-stepper" role="group" aria-label={label} title={`1 to ${ceiling}: at most one per member`}>
      <button type="button" aria-label="Fewer at once" disabled={disabled || value <= 1} onClick={() => onChange(Math.max(1, value - 1))}><Minus size={12} /></button>
      <strong aria-live="polite">{value}</strong>
      <button type="button" aria-label="More at once" disabled={disabled || value >= ceiling} onClick={() => onChange(Math.min(ceiling, value + 1))}><Plus size={12} /></button>
    </div>
  );
}

/** The "Automatic | My crews" choice, shared by the composer and Settings. */
export function CrewModeChoice({ mode, disabled, onChange, compact }: {
  mode: "automatic" | "crews";
  disabled?: boolean;
  onChange: (mode: "automatic" | "crews") => void;
  compact?: boolean;
}) {
  const name = useId();
  return (
    <fieldset className={`crew-mode ${compact ? "compact" : ""}`} disabled={disabled}>
      <legend className="sr-only">How sub-agents are chosen</legend>
      <label className={`crew-mode-option ${mode === "automatic" ? "selected" : ""}`}>
        <input type="radio" name={name} value="automatic" checked={mode === "automatic"} onChange={() => onChange("automatic")} />
        <span className="crew-mode-copy">
          <strong>Automatic</strong>
          <small>{compact ? "Agent picks per task" : "The agent picks from your ready providers"}</small>
        </span>
      </label>
      <label className={`crew-mode-option ${mode === "crews" ? "selected" : ""}`}>
        <input type="radio" name={name} value="crews" checked={mode === "crews"} onChange={() => onChange("crews")} />
        <span className="crew-mode-copy">
          <strong>My crews</strong>
          <small>{compact ? "Only the crew you pick" : "Only the members of the crew you pick"}</small>
        </span>
      </label>
    </fieldset>
  );
}

/**
 * Arrow keys only move focus while the thread has unsaved crew changes, so
 * browsing the chips never discards them; Enter or Space picks a crew.
 */
function focusOnlyChoiceKeyDown(event: KeyboardEvent<HTMLElement>): void {
  const { key } = event;
  if (!["ArrowRight", "ArrowDown", "ArrowLeft", "ArrowUp", "Home", "End"].includes(key)) return;
  const items = [...event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]')].filter((item) => !item.hasAttribute("disabled"));
  const index = items.indexOf(document.activeElement as HTMLElement);
  if (index < 0 || !items.length) return;
  event.preventDefault();
  const next = key === "Home" ? 0 : key === "End" ? items.length - 1
    : (index + (key === "ArrowRight" || key === "ArrowDown" ? 1 : -1) + items.length) % items.length;
  items[next]!.focus();
}

export interface ComposerCrewPickerProps {
  crews: ChildAgentPreset[];
  /** The crew this conversation uses (its own choice or the default). */
  selectedCrew: ChildAgentPreset | undefined;
  /** What the next message captures: the edit, or the saved crew. */
  members: ChildAgentTarget[];
  maxConcurrent: number;
  /** This conversation changed the crew for itself. */
  edited: boolean;
  /**
   * The conversation's change belongs to a crew that was deleted. It is shown
   * as an unsaved crew: it can be saved as a new crew or reset, never saved
   * into another crew.
   */
  orphaned?: boolean;
  editable: boolean;
  lockReason?: string;
  readiness: ChildAgentReadiness;
  modelCatalogs?: ChildAgentModelCatalogs;
  modelFavorites?: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
  onSelectCrew: (crewId: string) => void;
  /** Null clears the conversation's own changes. */
  onEdit: (edit: SubagentCrewEdit | null) => void;
  /** Write the conversation's changes into its saved crew. */
  onSaveToCrew: (crewId: string, edit: SubagentCrewEdit) => void;
  /** True once saved; false keeps the name form open with its text. */
  onSaveAsCrew: (name: string, edit: SubagentCrewEdit) => boolean;
  onCreateCrew: () => void;
  onManageCrews: () => void;
  onUnavailable?: (message: string) => void;
}

/**
 * The composer's crew picker: one click switches this conversation's crew,
 * member changes apply to this conversation only, and either can be saved.
 */
export function ComposerCrewPicker(props: ComposerCrewPickerProps) {
  const { crews, members, maxConcurrent, edited, editable } = props;
  // A change whose crew is gone (or that has no crew at all) is its own,
  // unsaved crew; it must not read as a change to the default crew.
  const unsaved = edited && (Boolean(props.orphaned) || !props.selectedCrew);
  const selectedCrew = unsaved ? undefined : props.selectedCrew;
  const [naming, setNaming] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => { if (naming !== null) nameRef.current?.focus(); }, [naming]);
  useEffect(() => { if (!edited) setNaming(null); }, [edited]);
  const edit = (next: Partial<SubagentCrewEdit>) => {
    const targets = next.targets ?? members;
    props.onEdit({ targets, maxConcurrent: crewConcurrency(next.maxConcurrent ?? maxConcurrent, targets) });
  };
  const ready = members.filter((member) => member.enabled && !providerSignInIssue(member.provider, props.readiness)).length;
  const currentEdit: SubagentCrewEdit = { targets: members, maxConcurrent };
  const chipsLabel = useId();
  const saveAsRef = useRef<HTMLButtonElement | null>(null);
  const cancelNaming = () => {
    setNaming(null);
    requestAnimationFrame(() => saveAsRef.current?.focus());
  };
  const roomForCrew = crews.length < MAX_CHILD_AGENT_PRESETS;

  // Only an empty page when there is truly nothing: an unsaved change still
  // decides what the agent may spawn, so it stays visible and editable.
  if (!crews.length && !edited) {
    return (
      <div className="crew-picker empty">
        <span className="crew-picker-empty-mark" aria-hidden="true"><UsersRound size={15} /></span>
        <span className="crew-picker-empty-copy">
          <strong>No crews yet</strong>
          <small>A crew is the set of providers and models the agent may hand work to.</small>
        </span>
        <button type="button" className="primary-button crew-create" disabled={!editable} onClick={props.onCreateCrew}>
          <Plus size={12} aria-hidden="true" /> Create a crew
        </button>
      </div>
    );
  }

  // Roving focus: only the checked chip (or the first) is in the Tab order;
  // arrows, Home and End move between chips and pick one.
  const focusableId = unsaved ? "" : (selectedCrew?.id ?? crews[0]?.id);
  const saveAsNew = (event: FormEvent) => {
    event.preventDefault();
    const name = naming?.trim();
    if (!name || !editable) return;
    if (props.onSaveAsCrew(name, currentEdit)) setNaming(null);
  };

  return (
    <div className="crew-picker">
      <div className="crew-chips-head">
        <h3 className="sa-section-heading" id={chipsLabel}>Crew</h3>
        <button type="button" className="crew-link" onClick={props.onManageCrews}>Manage crews</button>
      </div>
      <div className="crew-chips" role="radiogroup" aria-labelledby={chipsLabel} onKeyDown={edited ? focusOnlyChoiceKeyDown : rovingChoiceKeyDown}>
        {unsaved && (
          <button type="button" role="radio" aria-checked="true" className="crew-chip selected unsaved" tabIndex={0}
            disabled={!editable} title={editable ? "This thread's own crew. It isn't saved." : props.lockReason}>
            <Check size={11} aria-hidden="true" />
            <span>Unsaved crew</span>
            <small>{members.length}</small>
          </button>
        )}
        {crews.map((crew) => {
          const selected = crew.id === selectedCrew?.id;
          const count = crew.policy.childAgents.targets.length;
          return (
            <button
              key={crew.id}
              type="button"
              role="radio"
              aria-checked={selected}
              tabIndex={crew.id === focusableId ? 0 : -1}
              className={`crew-chip ${selected ? "selected" : ""}`}
              disabled={!editable}
              title={editable ? `${count} member${count === 1 ? "" : "s"} · ${crew.policy.maxConcurrent} at once` : props.lockReason}
              onClick={() => { if (!selected || edited) props.onSelectCrew(crew.id); }}
            >
              {selected && <Check size={11} aria-hidden="true" />}
              <span>{crew.name}</span>
              <small>{count}</small>
            </button>
          );
        })}
        {roomForCrew && (
          <button type="button" className="crew-chip add" disabled={!editable} aria-label="Create a crew" title="Create a crew" onClick={props.onCreateCrew}>
            <Plus size={12} aria-hidden="true" />
          </button>
        )}
      </div>

      <CrewMemberList
        members={members}
        onChange={(targets) => edit({ targets })}
        readiness={props.readiness}
        modelCatalogs={props.modelCatalogs}
        modelFavorites={props.modelFavorites}
        onToggleModelFavorite={props.onToggleModelFavorite}
        disabled={!editable}
        onUnavailable={props.onUnavailable}
      />

      <div className="crew-limit">
        <span>
          <strong>Max running at once</strong>
          <small>{ready === members.length ? "At most one per member." : `${ready} of ${members.length} members are ready.`}</small>
        </span>
        <ConcurrencyStepper value={maxConcurrent} max={members.length} disabled={!editable} onChange={(value) => edit({ maxConcurrent: value })} />
      </div>

      {edited && (
        <div className="crew-edited" role="status">
          <p>
            {unsaved ? (
              <>
                <strong>Unsaved crew for this thread.</strong>
                <span>{props.orphaned ? "The crew it came from was deleted. " : ""}Your next message uses these members.</span>
              </>
            ) : (
              <>
                <strong>Changed for this thread only.</strong>
                <span>Your next message uses these members.</span>
              </>
            )}
          </p>
          {naming === null ? (
            <div className="crew-edited-actions">
              {selectedCrew && <button type="button" className="secondary-button" disabled={!editable} onClick={() => props.onSaveToCrew(selectedCrew.id, currentEdit)}>
                Save to &ldquo;{selectedCrew.name}&rdquo;
              </button>}
              {roomForCrew && (
                <button ref={saveAsRef} type="button" className="secondary-button" disabled={!editable} onClick={() => setNaming(nextCrewName(crews))}>
                  <Copy size={11} aria-hidden="true" /> Save as new crew
                </button>
              )}
              <button type="button" className="crew-link" disabled={!editable} onClick={() => props.onEdit(null)}
                title={unsaved ? (crews.length ? "Go back to your default crew" : "Discard this thread's crew") : `Go back to “${selectedCrew?.name ?? "the saved crew"}”`}>
                <RotateCcw size={11} aria-hidden="true" /> Reset
              </button>
            </div>
          ) : (
            // Escape anywhere in the form (input, Save or Cancel) cancels naming
            // only; the popover stays open.
            <form className="crew-name-form" data-sa-escape-owner="" onSubmit={saveAsNew}
              onKeyDown={(event) => { if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); cancelNaming(); } }}>
              <input ref={nameRef} aria-label="New crew name" maxLength={60} value={naming} disabled={!editable} onChange={(event) => setNaming(event.target.value)} />
              <button type="submit" className="primary-button" disabled={!naming.trim() || !editable}>Save</button>
              <button type="button" className="crew-link" onClick={cancelNaming}>Cancel</button>
            </form>
          )}
        </div>
      )}
    </div>
  );
}

export interface CrewSettingsEditorProps {
  crews: ChildAgentPreset[];
  defaultCrewId?: string;
  readiness: ChildAgentReadiness;
  modelCatalogs?: ChildAgentModelCatalogs;
  modelFavorites?: ModelFavorites;
  onToggleModelFavorite?: (provider: Provider, model: string) => void;
  onChange: (crews: ChildAgentPreset[], defaultCrewId: string | undefined) => void;
  onUnavailable?: (message: string) => void;
}

/** Settings → Sub-agents → Crews: create, rename, edit, duplicate and delete crews. */
export function CrewSettingsEditor(props: CrewSettingsEditorProps) {
  const { crews, readiness } = props;
  const defaultId = crews.some((crew) => crew.id === props.defaultCrewId) ? props.defaultCrewId : crews[0]?.id;
  const [openId, setOpenId] = useState<string | null>(null);
  const write = (next: ChildAgentPreset[], nextDefault = defaultId) => {
    props.onChange(next, next.some((crew) => crew.id === nextDefault) ? nextDefault : next[0]?.id);
  };
  const updateCrew = (id: string, patch: (crew: ChildAgentPreset) => ChildAgentPreset) => write(crews.map((crew) => crew.id === id ? patch(crew) : crew));
  const create = (members: ChildAgentTarget[]) => {
    const crew = makeCrew(nextCrewName(crews), members, Math.max(1, members.length), crews);
    write([...crews, crew]);
    setOpenId(crew.id);
  };
  const starter = useMemo(() => starterCrewMembers(readiness, props.modelCatalogs), [props.modelCatalogs, readiness]);

  return (
    <div className="crew-settings">
      {crews.length ? (
        <ul className="crew-cards">
          {crews.map((crew) => {
            const open = openId === crew.id;
            const targets = crew.policy.childAgents.targets;
            const isDefault = crew.id === defaultId;
            return (
              <li key={crew.id} className={`crew-card ${open ? "open" : ""}`}>
                <div className="crew-card-head">
                  <button type="button" className="crew-card-toggle" aria-expanded={open} onClick={() => setOpenId(open ? null : crew.id)}>
                    <ChevronDown size={13} aria-hidden="true" className="crew-card-chevron" />
                    <span className="crew-card-avatars" aria-hidden="true">
                      {targets.slice(0, 4).map((member) => (
                        <span key={member.id} className={`crew-member-mark ${member.provider}`}><ProviderLogo provider={member.provider} size={11} /></span>
                      ))}
                    </span>
                    <span className="crew-card-copy">
                      <strong>{crew.name}</strong>
                      <small>{targets.length ? targets.map((member) => member.label || member.id).join(", ") : "No members"} · {crew.policy.maxConcurrent} at once</small>
                    </span>
                  </button>
                  {isDefault
                    ? <span className="crew-default-badge" title="New threads start with this crew"><Star size={10} aria-hidden="true" /> Default</span>
                    : <button type="button" className="crew-link" onClick={() => write(crews, crew.id)}>Make default</button>}
                </div>
                {open && (
                  <div className="crew-card-body">
                    <label className="crew-card-name">
                      <span>Name</span>
                      <NameInput value={crew.name} maxLength={60} aria-label="Crew name" fallback="Crew"
                        onCommit={(name) => updateCrew(crew.id, (current) => ({ ...current, name }))} />
                    </label>
                    <CrewMemberList
                      members={targets}
                      renameable
                      onChange={(members) => updateCrew(crew.id, (current) => ({
                        ...current,
                        policy: {
                          ...current.policy,
                          maxConcurrent: crewConcurrency(current.policy.maxConcurrent, members),
                          childAgents: { enabled: members.length > 0, targets: members.map(crewMember) },
                        },
                      }))}
                      readiness={readiness}
                      modelCatalogs={props.modelCatalogs}
                      modelFavorites={props.modelFavorites}
                      onToggleModelFavorite={props.onToggleModelFavorite}
                      onUnavailable={props.onUnavailable}
                    />
                    <div className="crew-limit">
                      <span>
                        <strong>Max running at once</strong>
                        <small>At most one per member.</small>
                      </span>
                      <ConcurrencyStepper value={crew.policy.maxConcurrent} max={targets.length}
                        onChange={(value) => updateCrew(crew.id, (current) => ({ ...current, policy: { ...current.policy, maxConcurrent: crewConcurrency(value, current.policy.childAgents.targets) } }))} />
                    </div>
                    <div className="crew-card-actions">
                      {crews.length < MAX_CHILD_AGENT_PRESETS && (
                        <button type="button" className="secondary-button" onClick={() => {
                          const copy = makeCrew(`${crew.name} copy`, targets, crew.policy.maxConcurrent, crews);
                          write([...crews, copy]);
                          setOpenId(copy.id);
                        }}><Copy size={11} aria-hidden="true" /> Duplicate</button>
                      )}
                      <button type="button" className="secondary-button danger" onClick={() => {
                        write(crews.filter((entry) => entry.id !== crew.id));
                        setOpenId(null);
                      }}><Trash2 size={11} aria-hidden="true" /> Delete crew</button>
                    </div>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      ) : <p className="crew-empty">No crews yet. A crew is a named set of providers and models the agent may hand work to.</p>}
      {crews.length < MAX_CHILD_AGENT_PRESETS && (
        <div className="crew-new">
          <button type="button" className="secondary-button" onClick={() => create(starter)}>
            <Plus size={12} aria-hidden="true" /> New crew
          </button>
          <small>{starter.length
            ? `Starts with ${starter.map((member) => member.label).join(", ")}. Change members after.`
            : "Starts empty. Sign in to a provider to add members."}</small>
        </div>
      )}
    </div>
  );
}
