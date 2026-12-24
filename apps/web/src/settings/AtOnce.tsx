// Settings › Sub-agents › At work at once (PLAN I6, decisions/0022): the most sub-agents one thread,
// and this computer, have at work at the same time. Any whole number, or no limit. The engine holds
// them to it; a number is saved when its field loses focus or on Enter.
import { DEFAULT_SUBAGENTS_AT_ONCE, type SubagentsAtOnce } from "@mythra/protocol";
import { useEffect, useId, useState } from "react";
import { Checkbox } from "../ui/Checkbox.tsx";
import s from "./AtOnce.module.css";
import { useEngineSettings, useSettingsWrite } from "./data.ts";
import { Group, Row } from "./parts.tsx";

const LIMITS: readonly { key: keyof SubagentsAtOnce; title: string; desc: string }[] = [
  {
    key: "perThread",
    title: "In one thread",
    desc: "More wait their turn and start by themselves when one finishes. A project can set a lower number.",
  },
  {
    key: "machine",
    title: "On this computer",
    desc: "Every thread's sub-agents together. Each one runs a program of its own, so many at once slow the computer down and use up your plan faster.",
  },
];

/** A whole number from 1 up, or null for anything else. */
const parse = (text: string): number | null => {
  const n = Number(text.trim());
  return /^\d+$/.test(text.trim()) && n >= 1 && Number.isSafeInteger(n) ? n : null;
};

function Limit({ of }: { of: (typeof LIMITS)[number] }) {
  const { key, title, desc } = of;
  const id = useId();
  const { settings } = useEngineSettings();
  const set = useSettingsWrite<number | null>(settings);
  const value = set.shown((settings?.subagentsAtOnce ?? DEFAULT_SUBAGENTS_AT_ONCE)[key]);
  const [draft, setDraft] = useState(value === null ? "" : String(value));
  const [invalid, setInvalid] = useState(false);
  useEffect(() => {
    setDraft(value === null ? "" : String(value));
    setInvalid(false);
  }, [value]);

  const write = (n: number | null) => {
    if (n !== value) void set.write(n, { subagentsAtOnce: { [key]: n } });
  };
  const save = () => {
    if (value === null) return;
    const n = parse(draft);
    setInvalid(n === null);
    if (n !== null) write(n);
  };
  const problem = invalid
    ? "Not saved: use a whole number, 1 or more, or choose No limit."
    : set.error && `Not saved: ${set.error}`;
  const about = (
    <>
      {desc}
      {problem && (
        <span id={id} className={s.problem} role="alert">
          {problem}
        </span>
      )}
    </>
  );
  return (
    <Row title={title} desc={about}>
      <input
        className={s.number}
        inputMode="numeric"
        spellCheck={false}
        aria-label={`Most sub-agents at work: ${title.toLowerCase()}`}
        aria-invalid={invalid || undefined}
        aria-describedby={problem ? id : undefined}
        value={draft}
        disabled={set.disabled || value === null}
        onChange={(e) => setDraft(e.currentTarget.value)}
        onBlur={save}
        onKeyDown={(e) => e.key === "Enter" && save()}
      />
      <Checkbox
        label="No limit"
        checked={value === null}
        disabled={set.disabled}
        onChange={(e) => write(e.currentTarget.checked ? null : DEFAULT_SUBAGENTS_AT_ONCE[key])}
      />
    </Row>
  );
}

export function AtOnce() {
  return (
    <Group title="At work at once">
      {LIMITS.map((l) => (
        <Limit key={l.key} of={l} />
      ))}
    </Group>
  );
}
