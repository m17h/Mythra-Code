// The Land button on a kept attempt's Receipt (decisions/0010): one key button and a dialog with
// the two ways to land, each shown unavailable with the engine's reason when it can't run (not
// signed in to GitHub, no GitHub remote, no branch checked out). Beside it: Merge pull request and Check
// pull request while one is open, and Hand to the agent after a conflict.
import type { EntityOf } from "@mythra/client";
import type { ProjectId } from "@mythra/protocol";
import { useState } from "react";
import { remoteWords, useProjectRemote } from "../github/remote.ts";
import { SignInHere } from "../github/SignInHere.tsx";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Checkbox } from "../ui/Checkbox.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./Land.module.css";
import { Choice, Notice } from "./LandChoice.tsx";
import {
  firstChoice,
  type LandMine,
  type LandMode,
  type LandPreview,
  landButton,
  needsLook,
  ownMessage,
  planTickLine,
  startBlocked,
  startLabel,
} from "./land.ts";
import { MergePullRequest } from "./MergePullRequest.tsx";
import { OwnChanges } from "./OwnChanges.tsx";
import rc from "./Receipt.module.css";
import { useLand } from "./useLand.ts";

type Thread = EntityOf<"thread">;

export function LandActions({
  thread,
  done,
}: {
  thread: Thread;
  /** After the conflict went to the agent: what to say. */
  done: (text: string) => void;
}) {
  const h = useLand(thread);
  const supported = useCapability("land");
  const [open, setOpen] = useState(false);
  const button = landButton({
    thread,
    supported,
    canCall: h.canStart,
    starting: h.busy === "start",
  });
  const land = thread.land;
  const conflict = land?.state === "conflict" && land.source === thread.keptCommit;
  const look = supported && needsLook(land);

  const show = () => {
    h.clearError();
    setOpen(true);
    void h.load();
  };
  const hand = async () => {
    if (await h.handToAgent()) done("Sent the conflict to the agent");
  };

  return (
    <>
      {conflict && (
        <Button
          variant="key"
          busy={h.busy === "hand"}
          disabled={!h.canSend || h.busy !== null || Boolean(thread.activeTurnId)}
          onClick={() => void hand()}
        >
          Hand to the agent
        </Button>
      )}
      {button.phase !== "hidden" && (
        <Button
          // After a conflict, handing it to the agent is the way on; Land stays for later.
          variant={conflict ? "default" : "key"}
          busy={button.phase === "running"}
          disabled={button.phase !== "available"}
          {...(button.phase === "blocked" ? { tip: button.reason } : {})}
          onClick={show}
        >
          {button.phase === "running" ? "Landing" : "Land"}
        </Button>
      )}
      <MergePullRequest thread={thread} />
      {look && (
        <Button
          busy={h.busy === "refresh"}
          disabled={!h.canLook || h.busy !== null}
          onClick={() => void h.refresh()}
        >
          {land?.pr?.state === "open" ? "Check pull request" : "Look again"}
        </Button>
      )}
      {h.error && !open && (
        <span className={rc.reasonNeg} role="status">
          {h.error}
        </span>
      )}
      <LandDialog thread={thread} h={h} open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The two ways to land, the checks that run first, and what would stop it. */
export function LandDialog({
  thread,
  h,
  open,
  onClose,
}: {
  thread: Thread;
  h: ReturnType<typeof useLand>;
  open: boolean;
  onClose: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={`Land attempt ${thread.label || ""}`.trim()}
      description="The project's checks run first, on exactly what would land. A conflict or a failed check stops it, with nothing landed."
    >
      {open && <Body projectId={thread.projectId} h={h} close={onClose} />}
    </Dialog>
  );
}

function Body({
  projectId,
  h,
  close,
}: {
  projectId: string;
  h: ReturnType<typeof useLand>;
  close: () => void;
}) {
  const [chosen, setChosen] = useState<LandMode | null>(null);
  const [tick, setTick] = useState(true);
  const [as, setAs] = useState<LandMine["as"]>("setAside");
  const [typed, setTyped] = useState<string | null>(null);
  const p = h.preview;
  const mode = chosen ?? (p ? firstChoice(p) : null);
  const own = mode === "merge" ? p?.mine : undefined;
  const inTheWay = own !== undefined && own.files.length > 0;
  const message = typed ?? ownMessage(own?.files ?? []);
  const mine: LandMine = as === "commit" ? { as, message: message.trim() } : { as };
  const noMessage = inTheWay && as === "commit" && message.trim() === "";
  const blocked = p
    ? (startBlocked(p, mode) ?? (noMessage ? "Write a commit message first" : null))
    : (h.loadError ?? "Looking at the attempt…");
  const plan = p?.planTick ? planTickLine(p.planTick, mode) : null;
  const go = async () => {
    if (!mode) return;
    const started = await h.start(
      mode,
      plan?.offered === true && tick,
      inTheWay ? mine : undefined,
    );
    if (started) close();
  };

  return (
    <div className={styles.body}>
      {!p ? (
        h.loadError ? (
          <Notice title="Mythra couldn't look at this attempt" body={h.loadError}>
            <Button size="sm" busy={h.loading} onClick={() => void h.load()}>
              Try again
            </Button>
          </Notice>
        ) : (
          <p className={styles.quiet} role="status">
            Looking at the attempt and your branch…
          </p>
        )
      ) : (
        <>
          <Route p={p} projectId={projectId} />
          <fieldset className={styles.choices}>
            <legend className={styles.label}>How it lands</legend>
            <Choice
              name="land-mode"
              checked={mode === "merge"}
              available={p.merge.available}
              title="Merge into my branch"
              hint={
                p.merge.available
                  ? `Merges ${p.branch} into ${p.target}, on this computer. Nothing is pushed.`
                  : (p.merge.reason ?? "Not available now")
              }
              onPick={() => setChosen("merge")}
            />
            <Choice
              name="land-mode"
              checked={mode === "pr"}
              available={p.pr.available}
              title="Push and open a pull request"
              hint={
                p.pr.available
                  ? `Pushes ${p.branch} to ${p.pr.remote} and opens a pull request into ${p.pr.base} on ${p.pr.repo}${p.pr.via === "gh" ? ", with the GitHub CLI" : ""}.`
                  : (p.pr.reason ?? "Not available now")
              }
              onPick={() => setChosen("pr")}
            />
          </fieldset>
          {p.pr.signIn && <SignInHere onSignedIn={() => void h.load()} />}
          {own && (
            <OwnChanges
              own={own}
              target={p.target ?? "your branch"}
              as={as}
              onPick={setAs}
              message={message}
              onMessage={setTyped}
            />
          )}
          <p className={styles.checks}>
            {p.checks.length > 0
              ? `Runs first: ${p.checks.join(", ")}.`
              : "This project has no approved checks, so nothing runs first."}
          </p>
          {plan &&
            (plan.offered ? (
              <Checkbox
                checked={tick}
                onChange={(e) => setTick(e.target.checked)}
                label={plan.text}
              />
            ) : (
              <p className={styles.checks}>{plan.text}</p>
            ))}
          {p.conflicts.length > 0 && (
            <Notice
              title={`${p.target} and this attempt both change ${p.conflicts.length === 1 ? "a file" : `${p.conflicts.length} files`}`}
              body="Merging would stop on a conflict with nothing changed. Land it once the agent has resolved it."
            >
              <code className={styles.paths}>{p.conflicts.slice(0, 6).join("  ")}</code>
            </Notice>
          )}
          {p.blocked && (
            <Notice title="Land can't start now" body={p.blocked}>
              {p.dirty.length > 3 && <code className={styles.paths}>{p.dirty.join("\n")}</code>}
              <Button size="sm" busy={h.loading} onClick={() => void h.load()}>
                Look again
              </Button>
            </Notice>
          )}
        </>
      )}
      {h.error && (
        <p className={rc.error} role="alert">
          {h.error}
        </p>
      )}
      <div className={styles.actions}>
        <Button onClick={close}>Cancel</Button>
        <Button
          variant="key"
          busy={h.busy === "start"}
          disabled={!p || Boolean(blocked) || h.loading || h.busy !== null || !h.canStart}
          {...(blocked ? { tip: blocked } : {})}
          onClick={() => void go()}
        >
          {startLabel(mode, p)}
        </Button>
      </div>
    </div>
  );
}

/** Where it goes: the branch, the target, and how far apart they are; and the target and its remote. */
function Route({ p, projectId }: { p: LandPreview; projectId: string }) {
  const remote = useProjectRemote(projectId as ProjectId).data;
  const s = p.patchStat;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;
  return (
    <p className={styles.route}>
      <code>{p.branch}</code>
      <span aria-hidden="true">→</span>
      <span className={styles.srOnly}>into</span>
      <code>{p.target ?? "no branch"}</code>
      <span className={styles.facts}>
        {plural(s.files, "file")}, <span className={rc.pos}>+{s.insertions}</span>{" "}
        <span className={rc.neg}>−{s.deletions}</span>
        {p.behind > 0 && ` · ${p.target} has ${plural(p.behind, "commit")} it doesn't`}
      </span>
      {remote?.remote && remote.branch === p.target && (
        <span className={styles.remote} role="status">
          {remoteWords(remote)}
        </span>
      )}
    </p>
  );
}
