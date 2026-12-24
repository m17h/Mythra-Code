// Settings › Sub-agents (M3.24, decision 0008 §3; round 3.2 n-settings-subagents): "How and when to
// use other models as sub-agents", added to every delegating agent's instructions. Empty by default.
// Saved to `settings.subagentGuidance` when the box loses focus or after a pause in typing, with the
// settings revision the client holds; a refusal keeps the text and says why.
import { useEffect, useId, useReducer, useRef } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders } from "../data/hooks.ts";
import { count } from "../locale.ts";
import { Tag } from "../ui/Badge.tsx";
import { Button } from "../ui/Button.tsx";
import { AtOnce } from "./AtOnce.tsx";
import { callFailure, useEngineSettings } from "./data.ts";
import {
  canSave,
  GUIDANCE_MAX,
  guidanceReducer,
  initialGuidance,
  isDirty,
  overLimit,
} from "./guidance.ts";
import { Group, InfoGlyph, Row, SectionHead } from "./parts.tsx";
import s from "./Subagents.module.css";

/** How long typing has to pause before the text is saved. */
const SAVE_AFTER_MS = 800;

function ModelsHint() {
  const { providers } = useProviders();
  const ready = [...providers.values()].filter((p) => p.status === "ready");
  const models = useModels(ready.map((p) => p.id));
  const names = ready.flatMap((p) => (models.get(p.id) ?? []).map((m) => ({ p, m })));
  if (!names.length) return null;
  return (
    <div className={s.models}>
      <span className={s.modelsLabel}>Models you can name</span>
      {names.map(({ p, m }) => (
        <span key={`${p.id}:${m.id}`} className={s.model}>
          <ProviderLogo provider={p} size={12} />
          {m.label}
        </span>
      ))}
    </div>
  );
}

function Guidance() {
  const id = useId();
  const client = useClient();
  const allowed = useCanCall("settings.update");
  const { settings } = useEngineSettings();
  const engineValue = settings?.subagentGuidance ?? "";
  const [state, dispatch] = useReducer(guidanceReducer, engineValue, initialGuidance);
  const latest = useRef(state);
  latest.current = state;

  useEffect(() => dispatch({ type: "engine", value: engineValue }), [engineValue]);

  const save = useRef(async () => {});
  save.current = async () => {
    const now = latest.current;
    if (!allowed || !canSave(now)) return;
    const text = now.draft;
    dispatch({ type: "saveStart" });
    try {
      await client.call("settings.update", { patch: { subagentGuidance: text } });
      dispatch({ type: "saveOk", text });
    } catch (err) {
      dispatch({ type: "saveFailed", error: callFailure(err) });
    }
  };

  // A pause in typing saves. A failed save waits for a new edit or "Try again".
  useEffect(() => {
    if (state.status !== "idle" || !isDirty(state)) return;
    const timer = window.setTimeout(() => void save.current(), SAVE_AFTER_MS);
    return () => window.clearTimeout(timer);
  }, [state]);

  // Leaving the section with unsaved text saves it.
  useEffect(() => () => void save.current(), []);

  const over = overLimit(state.draft);
  const note = `${id}-note`;
  return (
    <div className={s.field}>
      <label htmlFor={id} className={s.label}>
        How and when to use other models as sub-agents
      </label>
      <textarea
        id={id}
        className={s.area}
        rows={5}
        spellCheck
        placeholder="Use GPT for code review. Use Haiku for quick searches."
        value={state.draft}
        disabled={!settings || !allowed}
        aria-invalid={over > 0 || undefined}
        aria-describedby={note}
        onChange={(e) => dispatch({ type: "edit", text: e.currentTarget.value })}
        onBlur={() => {
          if (latest.current.status !== "failed") void save.current();
        }}
      />
      <div id={note} className={s.foot}>
        <p className={s.note}>
          <InfoGlyph />
          <span>What you say in a chat overrides this.</span>
        </p>
        <span className={over ? s.countOver : s.count} aria-live="polite">
          {state.status === "saving" ? "Saving… · " : ""}
          {count(state.draft.length)} / {count(GUIDANCE_MAX)}
        </span>
      </div>
      {over > 0 && (
        <p className={s.problem} role="alert">
          {count(over)} {over === 1 ? "character" : "characters"} over the limit. Shorten it to
          save.
        </p>
      )}
      {state.status === "failed" && (
        <p className={s.problem} role="alert">
          Not saved: {state.error} Your text is still here.
          <Button size="sm" variant="ghost" onClick={() => void save.current()}>
            Try again
          </Button>
        </p>
      )}
      <ModelsHint />
    </div>
  );
}

export function Subagents() {
  return (
    <>
      <SectionHead
        title="Sub-agents"
        sub="An agent can start sub-agents to split up its work. Sub-agents work for that agent: they ask it, not you, and they can't start sub-agents of their own."
      />
      <div className={s.group}>
        <Guidance />
      </div>
      <AtOnce />
      <Group>
        <Row
          title="Access"
          desc="The same as the agent that starts them, never more. Their requests go to that agent."
        >
          <Tag>Same as the thread</Tag>
        </Row>
      </Group>
    </>
  );
}
