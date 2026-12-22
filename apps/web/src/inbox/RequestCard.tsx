import type { EntityOf } from "@mythra/client";
import type { RequestAnswer } from "@mythra/protocol";
import { useEffect } from "react";
import { allowOnceAnswer, useRequest } from "../data/requests.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Inbox.module.css";

type Request = EntityOf<"request">;

interface KeyAnswer {
  label: string;
  run: () => void;
}

/**
 * How the selected row is answered from the keyboard and from Ctrl+K (keyboard.md › Inbox):
 * Ctrl+Enter allows once, Ctrl+Backspace denies.
 */
export interface CardKeys {
  /** The request, or the thread whose results are held. */
  id: string;
  /** What is answered, in the card's own words. */
  about: string;
  allow?: KeyAnswer | undefined;
  deny?: KeyAnswer | undefined;
}

/**
 * The request card, expanded in place in the Inbox (screens.md › Inbox): why, the exact command
 * and where it runs, and the answers. Only the answers the engine offered are shown, never one
 * guessed from a label (data/requests.ts). Opening the thread never answers anything.
 */
export function RequestBody({
  request,
  live,
  bindKeys,
  openThread,
}: {
  request: Request;
  live: boolean;
  bindKeys: (keys: CardKeys | null) => void;
  openThread: () => void;
}) {
  const { prompt, choices, disabled, error } = useRequest(request, live);
  const kindOf = (id: string) => request.options.find((o) => o.id === id)?.kind;
  const once = allowOnceAnswer(request);
  const deny = choices.find((c) => c.label === "Deny" || kindOf(c.id) === "deny");

  const about = aboutOf(prompt);

  useEffect(() => {
    if (disabled) return bindKeys(null);
    const allow = once && choices.find((c) => sameAnswer(c.id, once));
    bindKeys({
      id: request.id,
      about,
      allow: allow && { label: "Allow once", run: allow.choose },
      deny: deny && { label: "Deny", run: deny.choose },
    });
    return () => bindKeys(null);
  }, [bindKeys, request.id, about, choices, deny, disabled, once]);

  const label = (id: string, fallback: string) => {
    const kind = kindOf(id);
    if (kind === "allow") return "Allow once";
    if (kind === "allowSession") return "Allow for this thread";
    return fallback;
  };

  return (
    <div className={styles.card}>
      {prompt?.kind === "approval" && (
        <>
          {prompt.detail && <p className={styles.why}>{prompt.detail}</p>}
          {prompt.command && (
            <div className={styles.cmd}>
              <span className={styles.prompt}>$</span>
              <code>{prompt.command}</code>
              {prompt.cwd && <span className={styles.cwd}>in {lastSegment(prompt.cwd)}</span>}
            </div>
          )}
          {prompt.paths && prompt.paths.length > 0 && (
            <div className={styles.paths}>
              {prompt.paths.map((p) => (
                <code key={p}>{p}</code>
              ))}
            </div>
          )}
        </>
      )}
      {prompt?.kind === "question" &&
        prompt.questions.map((q) => (
          <p key={q.id} className={styles.why}>
            {q.text}
          </p>
        ))}
      {prompt?.kind === "runControl" && prompt.command && (
        <div className={styles.cmd}>
          <span className={styles.prompt}>$</span>
          <code>{prompt.command}</code>
        </div>
      )}
      {prompt?.kind === "childLaunch" && <p className={styles.why}>{prompt.taskPreview}</p>}
      {!prompt && (
        <p className={styles.why} role="alert">
          This version of Mythra can't read this request. Open the thread to see it.
        </p>
      )}
      <div className={styles.answers}>
        {prompt?.kind === "question" ? (
          <Button variant="key" onClick={openThread}>
            Answer in the thread
          </Button>
        ) : (
          choices.map((c, i) => {
            const isDeny = c === deny;
            const kbd =
              once && sameAnswer(c.id, once) ? "Ctrl+Enter" : isDeny ? "Ctrl+Backspace" : null;
            return (
              <Button
                key={c.id}
                variant={i === 0 && !isDeny ? "key" : isDeny ? "ghost" : "default"}
                disabled={disabled}
                {...(kbd ? { kbd } : {})}
                onClick={() => void c.choose()}
              >
                {isDeny ? "Deny" : label(c.id, c.label)}
              </Button>
            );
          })
        )}
        <Button variant="ghost" className={styles.openThread} onClick={openThread}>
          Open thread
          <Icon name="arrow-right" size={14} />
        </Button>
      </div>
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** What's asked: the command, else why or for which files. */
function aboutOf(prompt: ReturnType<typeof useRequest>["prompt"]): string {
  if (prompt?.kind === "approval") {
    return prompt.command ?? prompt.detail ?? prompt.paths?.join(", ") ?? "";
  }
  if (prompt?.kind === "runControl") return prompt.command ?? "";
  return prompt?.kind === "childLaunch" ? prompt.taskPreview : "";
}

/** A choice's id is its option id for approvals and its label otherwise (data/requests.ts). */
function sameAnswer(choiceId: string, answer: RequestAnswer): boolean {
  if (answer.kind === "approval") return choiceId === answer.optionId;
  if (answer.kind === "childLaunch" || answer.kind === "runControl") {
    return answer.approve ? choiceId === "Approve" : choiceId === "Deny";
  }
  return false;
}

function lastSegment(path: string): string {
  const parts = path.split(/[\\/]/).filter(Boolean);
  return parts.at(-1) ?? path;
}
