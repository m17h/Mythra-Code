// Under the new-thread composer: the user has uncommitted changes, which a thread's own copy won't have.
// Said before sending, never in the way: Enter still sends.
import type { CallResult } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { Note } from "../composer/parts.tsx";
import { useCommand } from "../data/commands.ts";
import { leftOutText } from "../project/gitSetup.ts";
import { Button } from "../ui/Button.tsx";
import styles from "./Notes.module.css";
import { plain } from "./plain.ts";
import type { Start } from "./useStart.ts";

type Committed = CallResult<"project.commitChanges">["result"];
const MESSAGE = "Save my changes";

export function UncommittedNote({
  projectId,
  start,
  go,
}: {
  projectId: ProjectId;
  start: Start;
  /** Start anyway: sends what's typed, or hands the field back when nothing is. */
  go: () => void;
}) {
  const commit = useCommand("project.commitChanges");
  const [asking, setAsking] = useState(false);
  const [text, setText] = useState(MESSAGE);
  const [done, setDone] = useState<{ branch: string; result: Committed }>();
  const { unseen, branch } = start;

  if (done) {
    const { files, leftOut, leftOutCount } = done.result;
    const left = leftOutText(leftOut, leftOutCount);
    return (
      <Note dismiss={() => setDone(undefined)}>
        Committed {files === 1 ? "1 file" : `${files} files`} to {done.branch}. The thread starts
        with them.{left && ` Not committed: ${left}.`}
      </Note>
    );
  }
  if (!unseen || !branch) return null;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const message = text.trim();
    if (!message) return;
    const sent = await commit.run({ projectId, branch, message });
    if (!sent) return start.refresh();
    setDone({ branch, result: sent.result });
    setAsking(false);
    // What it left out stays uncommitted, and has been said.
    start.startAnyway();
    start.refresh();
  };
  if (asking) {
    return (
      <form className={styles.form} onSubmit={submit} aria-label="Commit your changes">
        <input
          // biome-ignore lint/a11y/noAutofocus: it opens from the button just pressed
          autoFocus
          className={styles.input}
          aria-label="Commit message"
          value={text}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.stopPropagation();
            setAsking(false);
          }}
        />
        <Button size="sm" type="submit" busy={commit.pending} disabled={!text.trim()}>
          Commit to {branch}
        </Button>
        <Button size="sm" variant="ghost" onClick={() => setAsking(false)}>
          Cancel
        </Button>
        {commit.error && (
          <p className={styles.problem} role="alert">
            {plain(commit.error)}
          </p>
        )}
      </form>
    );
  }
  const { count, files } = unseen;
  const more = count > files.length ? `\n…and ${count - files.length} more` : "";
  return (
    <Note
      actions={
        <>
          <Button size="sm" onClick={() => setAsking(true)}>
            Commit them first
          </Button>
          <Button
            size="sm"
            variant="ghost"
            onClick={() => {
              start.startAnyway();
              go();
            }}
          >
            Start anyway
          </Button>
        </>
      }
    >
      You have{" "}
      <span className={styles.files} title={files.join("\n") + more}>
        {count === 1 ? "1 uncommitted change" : `${count} uncommitted changes`}
      </span>
      . The agent starts from the last commit on {branch} and won't see{" "}
      {count === 1 ? "it" : "them"}.
    </Note>
  );
}
