// The Receipt's reproduction checks (product.md §2.7, M4.4): commands that fail while a problem is
// there, run on the task's starting files and on this attempt's, each in a throwaway copy with the
// scripts as they were approved. Adding one approves its command and scripts; every press sends one
// command, and the results are the engine's.
import type { EntityOf } from "@mythra/client";
import type { CheckId, CheckRunId, ProjectId, ThreadId } from "@mythra/protocol";
import { type FormEvent, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { isLive } from "../done-when/model.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { Icon } from "../ui/Icon.tsx";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { isStale } from "./evidence.ts";
import { useOutput } from "./output.tsx";
import { Paths } from "./Paths.tsx";
import rc from "./Receipt.module.css";
import styles from "./Repro.module.css";
import { type ReproCheck, touched, verdict } from "./repro.ts";
import { checkFacts, checkGlyph, checkWord } from "./words.ts";

type Thread = EntityOf<"thread">;
type CheckRun = EntityOf<"checkRun">;

const OLD_FILES = "Runs on this Receipt's files, not on later changes";

export function Reproduction({
  thread,
  checks,
  setup,
}: {
  thread: Thread;
  checks: readonly ReproCheck[];
  /** The project's "Before each worktree" command, which prepares each copy too. */
  setup: string | null | undefined;
}) {
  const [adding, setAdding] = useState(false);
  return (
    <section className={rc.sec} aria-labelledby="rc-repro">
      <h2 className={`${rc.secHead} ${styles.head}`} id="rc-repro">
        Reproduction
        {!adding && (
          <Button size="sm" variant="ghost" className={styles.add} onClick={() => setAdding(true)}>
            Add a check
          </Button>
        )}
      </h2>
      {checks.length > 0 && (
        <div className={rc.rows}>
          {checks.map((c) => (
            <Check key={c.checkId} check={c} thread={thread} />
          ))}
        </div>
      )}
      {adding && <AddCheck thread={thread} plain={!setup} close={() => setAdding(false)} />}
      {checks.length === 0 && !adding && (
        <p className={rc.quiet}>
          Add a command that fails while the problem is there. Mythra runs it on the files this task
          started with and on this attempt's.
        </p>
      )}
      {checks.length > 0 && (
        <p className={rc.note}>
          Each run gets its own copy of the files
          {setup ? (
            <>
              , prepared with <code className={styles.code}>{setup}</code>,
            </>
          ) : (
            ""
          )}{" "}
          and the scripts you approved, whatever the attempt did to them. The copy is deleted after.
        </p>
      )}
    </section>
  );
}

function Check({ check, thread }: { check: ReproCheck; thread: Thread }) {
  const { def, base, own } = check;
  const run = useCommand("checks.run");
  const save = useCommand("checks.save");
  const cancel = useCommand("checks.cancel");
  const remove = useCommand("checks.remove");
  const threadId = thread.id as ThreadId;
  const checkIds = [check.checkId as CheckId];
  const command = def?.command ?? own?.command ?? base?.command ?? "";
  const said = verdict(base, own);
  const live = [base, own].filter((r): r is CheckRun => isLive(r));
  const error = run.error ?? save.error ?? cancel.error ?? remove.error;

  const stop = async () => {
    for (const r of live) await cancel.run({ checkRunId: r.id as CheckRunId });
  };
  // The attempt's version of the scripts, approved by this press, then run on both.
  const adopt = async () => {
    if (!def) return;
    const { name, cwd, timeoutSec, inputs } = def;
    const draft = {
      name,
      command: def.command,
      kind: "reproduction" as const,
      ...(cwd ? { cwd } : {}),
      ...(timeoutSec ? { timeoutSec } : {}),
      ...(inputs ? { inputs } : {}),
    };
    const saved = await save.run({
      projectId: def.projectId as ProjectId,
      checkId: def.id as CheckId,
      draft,
      threadId,
      scripts: "attempt",
    });
    if (saved) await run.run({ threadId, checkIds });
  };

  return (
    <div className={rc.check}>
      <div className={rc.checkLine}>
        <StateGlyph kind={said.glyph} label="" />
        <span className={rc.checkName}>{def?.name ?? command}</span>
        <code className={rc.checkCmd} title={command}>
          {def && def.name !== command ? command : ""}
        </code>
        {live.length > 0 ? (
          <Button size="sm" variant="ghost" disabled={cancel.disabled} onClick={() => void stop()}>
            Stop
          </Button>
        ) : (
          def && (
            <Button
              size="sm"
              variant="ghost"
              busy={run.pending}
              disabled={run.disabled || save.pending || def.state !== "approved"}
              {...(own && isStale(own) ? { tip: OLD_FILES } : {})}
              onClick={() => void run.run({ threadId, checkIds })}
            >
              {own ? "Run again" : "Run"}
            </Button>
          )
        )}
        {def && (
          <Menu
            label={`More for ${def.name}`}
            align="end"
            trigger={(p) => (
              <IconButton {...p} size="sm" icon="more" label={`More for ${def.name}`} tip="More" />
            )}
          >
            <MenuItem
              icon="x"
              disabled={remove.disabled || live.length > 0}
              reason="Stop it first"
              onSelect={() => void remove.run({ checkId: def.id as CheckId })}
            >
              Remove check
            </MenuItem>
          </Menu>
        )}
      </div>
      <p className={styles.verdict} role="status">
        {said.text}
      </p>
      {base && <Side key={base.id} where="Starting files" run={base} />}
      {own && <Side key={own.id} where={`Attempt ${thread.label}`} run={own} />}
      {(own ? touched(own, said.glyph === "passed") : []).map((t) => (
        <div key={t.text} className={styles.reason}>
          <span className={styles.flag}>
            <Icon name="flag" size={14} />
            {t.text}
          </span>
          <Paths paths={t.paths} />
          {t.scripts && def && live.length === 0 && (
            <Button
              size="sm"
              busy={save.pending}
              disabled={save.disabled || run.pending}
              tip="Approves this attempt's version of the script, then runs it on both"
              onClick={() => void adopt()}
            >
              Use attempt {thread.label}'s version
            </Button>
          )}
        </div>
      ))}
      {error && (
        <p className={rc.error} role="alert">
          {error}
        </p>
      )}
    </div>
  );
}

/** One of the two runs: where, how it ended, and its output. */
function Side({ where, run }: { where: string; run: CheckRun }) {
  const output = useOutput(run);
  return (
    <>
      <div className={styles.side} data-ghost={isStale(run) || undefined}>
        <span className={styles.where}>{where}</span>
        <StateGlyph kind={checkGlyph(run.status)} label="" />
        <span className={rc.checkResult} data-status={checkGlyph(run.status)}>
          {checkWord(run.status)}
        </span>
        <span className={styles.facts}>{checkFacts(run)}</span>
        {output.button}
      </div>
      {output.panel}
    </>
  );
}

function AddCheck({
  thread,
  plain,
  close,
}: {
  thread: Thread;
  /** Nothing prepares the copies, so a check that needs installed packages fails on both. */
  plain: boolean;
  close: () => void;
}) {
  const save = useCommand("checks.save");
  const run = useCommand("checks.run");
  const [command, setCommand] = useState("");
  const [name, setName] = useState("");
  const threadId = thread.id as ThreadId;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const line = command.trim();
    if (!line) return;
    const saved = await save.run({
      projectId: thread.projectId as ProjectId,
      draft: { command: line, name: name.trim() || line, kind: "reproduction" },
      threadId,
    });
    if (!saved) return;
    // Saved and approved: it's listed from here on, and says so itself if it can't run now.
    close();
    await run.run({ threadId, checkIds: [saved.result.checkId] });
  };
  return (
    <form className={styles.form} onSubmit={submit}>
      <TextField
        autoFocus
        label="Command"
        placeholder="node --test test/upload.test.ts"
        hint="It should fail while the problem is there and exit 0 once it's gone."
        value={command}
        spellCheck={false}
        autoComplete="off"
        onChange={(e) => setCommand(e.target.value)}
      />
      <TextField
        label="Name (optional)"
        placeholder="The upload keeps its name"
        spellCheck
        value={name}
        autoComplete="off"
        onChange={(e) => setName(e.target.value)}
      />
      <p className={rc.note}>
        This approves the command and the scripts it runs, as they were when the task started. If an
        attempt edits them, your approved version still runs and the edit is flagged.
      </p>
      {plain && (
        <p className={rc.note}>
          Each copy starts with no packages installed. If the check needs them, first set what
          prepares new worktrees in the project's Checks & Run.
        </p>
      )}
      {save.error && (
        <p className={rc.error} role="alert">
          {save.error}
        </p>
      )}
      <span className={styles.formActions}>
        <Button
          size="sm"
          variant="key"
          type="submit"
          busy={save.pending}
          disabled={save.disabled || !command.trim()}
        >
          Approve and run
        </Button>
        <Button size="sm" variant="ghost" onClick={close}>
          Cancel
        </Button>
      </span>
    </form>
  );
}
