// About this thread (screens.md, round 3.1 ia.md §1 row 3): one click on the title. What the thread
// is for and what it set: the original request, the plan item it does, how much of its Done when is
// met (Show takes you to the lines), its follow-ups (Open, Cancel), the threads it's linked to, and
// its own actions: Rename, Hand off, Try another approach, Archive.
import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useNavigate } from "@tanstack/react-router";
import { type FormEvent, useState } from "react";
import { useCanTryAnother } from "../attempts/data.ts";
import { openTryAnother } from "../attempts/open.ts";
import { useCanCall, useCommand } from "../data/commands.ts";
import { bumpThreads } from "../frame/clock.ts";
import { handoffBlocked } from "../handoff/HandoffHost.tsx";
import { openHandoff } from "../handoff/open.ts";
import { threadPath } from "../routes/nav.ts";
import { Button } from "../ui/Button.tsx";
import { useToast } from "../ui/Toast.tsx";
import styles from "./about.module.css";
import { DoneWhen } from "./DoneWhen.tsx";
import { useCapability, useTask } from "./data.ts";
import { FollowUps } from "./FollowUps.tsx";
import { PlanItem } from "./PlanItem.tsx";
import { Related } from "./Related.tsx";
import { SeesSlot } from "./SeesSlot.tsx";
import { clock } from "./words.ts";

type Thread = EntityOf<"thread">;

export function AboutThread({ thread, close }: { thread: Thread; close: () => void }) {
  const navigate = useNavigate();
  const task = useTask(thread.taskId);
  const openThread = (id: string) => {
    close();
    void navigate(threadPath(thread.projectId, id));
  };
  return (
    <>
      <div className={styles.head}>
        <span>About this thread</span>
        <span className={styles.meta}>started {clock(thread.createdAt)}</span>
      </div>
      <Title thread={thread} />
      {task && <Request text={task.request.text} />}
      {task?.planItem && (
        <PlanItem item={task.planItem} projectId={thread.projectId} close={close} />
      )}
      <DoneWhen threadId={thread.id} close={close} />
      <FollowUps threadId={thread.id} projectId={thread.projectId} openThread={openThread} />
      <Related thread={thread} openThread={openThread} />
      <SeesSlot threadId={thread.id} />
      <Actions thread={thread} close={close} />
    </>
  );
}

function Title({ thread }: { thread: Thread }) {
  const rename = useCommand("thread.update");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const next = title.trim();
    if (!next || next === thread.title) return setEditing(false);
    if (await rename.run({ threadId: thread.id as ThreadId, title: next })) {
      setEditing(false);
      bumpThreads();
    }
  };
  if (!editing) {
    return (
      <div className={styles.row}>
        <div className={styles.main}>
          <div className={styles.t}>{thread.title}</div>
          <div className={styles.d}>
            Attempt {thread.label}
            {thread.state === "handedOff" ? " · handed off, read-only" : ""}
            {thread.state === "archived" ? " · archived" : ""}
          </div>
        </div>
        <div className={styles.acts}>
          <Button
            variant="ghost"
            size="sm"
            icon="pencil"
            disabled={rename.disabled}
            onClick={() => {
              setTitle(thread.title);
              setEditing(true);
            }}
          >
            Rename
          </Button>
        </div>
      </div>
    );
  }
  return (
    <>
      <form className={styles.edit} onSubmit={submit}>
        <input
          // biome-ignore lint/a11y/noAutofocus: the field is what Rename asked for
          autoFocus
          className={styles.input}
          aria-label="Thread title"
          spellCheck
          value={title}
          onFocus={(e) => e.currentTarget.select()}
          onChange={(e) => setTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.preventDefault();
              setEditing(false);
            }
          }}
        />
        <Button size="sm" type="submit" busy={rename.pending} disabled={!title.trim()}>
          Save
        </Button>
      </form>
      {rename.error && <p className={styles.err}>{rename.error}</p>}
    </>
  );
}

/** The original request: four lines, then Show all. */
function Request({ text }: { text: string }) {
  const [all, setAll] = useState(false);
  const long = text.length > 280 || text.split("\n").length > 4;
  return (
    <section className={styles.sec} aria-label="Request">
      <div className={styles.secHead}>
        <span>Request</span>
      </div>
      <p className={styles.request} data-clamped={long && !all ? "" : undefined}>
        {text}
      </p>
      {long && (
        <Button variant="ghost" size="sm" className={styles.more} onClick={() => setAll(!all)}>
          {all ? "Show less" : "Show all"}
        </Button>
      )}
    </section>
  );
}

function Actions({ thread, close }: { thread: Thread; close: () => void }) {
  const archive = useCommand("thread.archive");
  const handoffOn = useCapability("handoff");
  const canSend = useCanCall("handoff.start");
  const navigate = useNavigate();
  const toast = useToast();
  const blocked = handoffBlocked(thread);
  const another = useCanTryAnother(thread);
  const archived = thread.state === "archived";

  const setArchived = async (value: boolean) => {
    if (!(await archive.run({ threadId: thread.id as ThreadId, archived: value }))) return;
    bumpThreads();
    if (!value) return;
    close();
    toast({
      text: `Archived “${thread.title}”`,
      action: { label: "Undo", run: () => void setArchived(false) },
    });
    void navigate({ to: "/new" });
  };

  return (
    <>
      <div className={styles.foot}>
        {handoffOn && thread.lineage.kind !== "child" && (
          <Button
            size="sm"
            disabled={!!blocked || !canSend}
            tip={blocked ?? "Continue this task on another model"}
            onClick={() => {
              close();
              openHandoff(thread.id);
            }}
          >
            Hand off…
          </Button>
        )}
        {another.offered && (
          <Button
            size="sm"
            disabled={another.disabled}
            tip="Start again from the same files, on any model"
            onClick={() => {
              close();
              openTryAnother(thread.id);
            }}
          >
            Try another approach…
          </Button>
        )}
        <span className={styles.footEnd}>
          <Button
            variant="ghost"
            size="sm"
            icon="archive"
            busy={archive.pending}
            disabled={archive.disabled}
            onClick={() => void setArchived(!archived)}
          >
            {archived ? "Unarchive" : "Archive"}
          </Button>
        </span>
      </div>
      {archive.error && <p className={styles.err}>{archive.error}</p>}
    </>
  );
}
