// An agent's questions, inside the request card (Requests.tsx). One at a time: its options as rows
// that say which number picks them, then a field for anything else. Nothing is sent until the last
// one is answered. What's picked and typed is kept while the thread is off screen.
import type { RequestAnswer } from "@mythra/protocol";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import type { Questions } from "./data/requests.ts";
import styles from "./Questions.module.css";
import card from "./Requests.module.css";
import { Kbd } from "./ui/Button.tsx";
import { Icon } from "./ui/Icon.tsx";

interface Given {
  optionIds: string[];
  text: string;
}
interface Draft {
  at: number;
  given: Given[];
}

const NOTHING: Given = { optionIds: [], text: "" };
/** Answers not sent yet, by request: they outlive the card, which goes when its thread does. */
const drafts = new Map<string, Draft>();
const givenTo = (d: Draft, i: number): Given => d.given[i] ?? NOTHING;

function answerOf(questions: Questions, d: Draft): RequestAnswer {
  return {
    kind: "question",
    answers: questions.map((q, i) => {
      const { optionIds, text } = givenTo(d, i);
      return { questionId: q.id, optionIds, ...(text.trim() ? { text: text.trim() } : {}) };
    }),
  };
}

/** Picks or lets go of an option. One that stands alone replaces the others, and the typed answer. */
function toggled(q: Questions[number], g: Given, id: string): Given {
  if (!q.multiSelect) return { optionIds: [id], text: "" };
  const on = g.optionIds.includes(id);
  const picked = on ? g.optionIds.filter((x) => x !== id) : [...g.optionIds, id];
  // In the order they were offered, whatever order they were picked in.
  return { ...g, optionIds: (q.options ?? []).map((o) => o.id).filter((x) => picked.includes(x)) };
}

export function QuestionFields({
  requestId,
  questions,
  send,
  skip,
}: {
  requestId: string;
  questions: Questions;
  /** Sends every answer; true once the engine took them. */
  send: (answer: RequestAnswer) => Promise<boolean>;
  skip: () => void;
}) {
  const [missing, setMissing] = useState(false);
  const [draft, setDraft] = useState<Draft>(() => drafts.get(requestId) ?? { at: 0, given: [] });
  const fields = useRef<HTMLFieldSetElement>(null);
  const moved = useRef(false);
  const at = Math.min(draft.at, questions.length - 1);
  const q = questions[at];
  // The question the user moved to takes the focus the one before it had.
  useLayoutEffect(() => {
    if (!moved.current) return;
    moved.current = false;
    const all = [...(fields.current?.querySelectorAll<HTMLElement>("input, textarea") ?? [])];
    (all.find((el) => el.matches(":checked")) ?? all[0])?.focus();
  });
  if (!q) return null;
  const given = givenTo(draft, at);
  const last = at === questions.length - 1;
  const name = `${requestId}-${q.id}`;

  const keep = (d: Draft) => {
    drafts.set(requestId, d);
    setDraft(d);
    setMissing(false);
  };
  const go = (to: number) => {
    moved.current = true;
    keep({ ...draft, at: to });
  };
  const give = (g: Given) => {
    const all = questions.map((_, i) => givenTo(draft, i));
    all[at] = g;
    keep({ at, given: all });
  };
  const next = async () => {
    if (!given.optionIds.length && !given.text.trim()) return setMissing(true);
    if (!last) return go(at + 1);
    if (await send(answerOf(questions, draft))) drafts.delete(requestId);
  };
  const typed = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
    e.preventDefault();
    if (!e.repeat) void next();
  };

  return (
    <form
      className={styles.form}
      onSubmit={(e) => {
        e.preventDefault();
        void next();
      }}
    >
      {/* Keyed: the next question's fields are its own. */}
      <fieldset key={q.id} ref={fields} className={styles.question}>
        <legend className={styles.legend}>
          {(q.header || questions.length > 1) && (
            <span className={styles.over}>
              {q.header && <span>{q.header}</span>}
              {questions.length > 1 && (
                <span className={styles.count}>
                  {at + 1} of {questions.length}
                </span>
              )}
            </span>
          )}
          <span className={styles.text}>{q.text}</span>
          {q.multiSelect && <span className={styles.hint}>Pick any that apply.</span>}
        </legend>
        {!!q.options?.length && (
          <div className={styles.options}>
            {q.options.map((o, i) => {
              const on = given.optionIds.includes(o.id);
              return (
                <label key={o.id} className={styles.option} data-on={on || undefined}>
                  <input
                    className={styles.input}
                    type={q.multiSelect ? "checkbox" : "radio"}
                    name={name}
                    checked={on}
                    data-pick={i + 1}
                    onChange={() => give(toggled(q, given, o.id))}
                  />
                  {i < 9 && <Kbd keys={String(i + 1)} className={styles.number} />}
                  <span className={styles.words}>
                    <span>{o.label}</span>
                    {o.description && <span className={styles.note}>{o.description}</span>}
                  </span>
                  <span className={styles.tick}>{on && <Icon name="check" size={14} />}</span>
                </label>
              );
            })}
          </div>
        )}
        {q.allowText && (
          <textarea
            className={card.text}
            aria-label={q.options?.length ? `Another answer: ${q.text}` : q.text}
            rows={q.options?.length ? 1 : 3}
            placeholder={q.options?.length ? "Something else…" : "Your answer"}
            spellCheck
            value={given.text}
            onKeyDown={typed}
            onChange={(e) => {
              const text = e.target.value;
              // Typing another answer lets go of the one option it replaces.
              give({ text, optionIds: q.multiSelect || !text.trim() ? given.optionIds : [] });
            }}
          />
        )}
      </fieldset>
      {missing && (
        <p role="alert" className={card.error}>
          {!q.allowText
            ? "Pick an answer first."
            : q.options?.length
              ? "Pick an answer or type one first."
              : "Type an answer first."}
        </p>
      )}
      <div className={card.actions}>
        <button
          type="submit"
          className={`${card.button} ${card.key}`}
          data-kbd="Ctrl+Enter"
          data-tip={last ? "Send" : "Next question"}
        >
          {last ? (questions.length > 1 ? "Send answers" : "Send answer") : "Next"}
        </button>
        {at > 0 && (
          <button type="button" className={card.button} onClick={() => go(at - 1)}>
            Back
          </button>
        )}
        <button
          type="button"
          className={`${card.button} ${card.ghost}`}
          data-tip="The agent goes on with its best guess"
          data-kbd="Ctrl+Backspace"
          onClick={skip}
        >
          Skip
        </button>
      </div>
    </form>
  );
}
