import type { CallResult } from "@mythra/client";
import type { CleanupTarget, ProjectId, ThreadId } from "@mythra/protocol";
import { useEffect, useMemo, useState } from "react";
import { useCommand } from "../../data/commands.ts";
import { useClient } from "../../data/hooks.ts";
import { Button } from "../../ui/Button.tsx";
import { Checkbox } from "../../ui/Checkbox.tsx";
import { Dialog } from "../../ui/Dialog.tsx";
import { Spinner } from "../../ui/Icon.tsx";
import styles from "./cleanup.module.css";
import type { Picked } from "./selection.tsx";
import { countText, listText, type Removal, removedText } from "./text.ts";

type Preview = CallResult<"cleanup.preview">;
type Item = Preview["threads"][number];

const WHY: Record<string, string> = {
  waiting: "Needs you",
  running: "Working",
  checks: "Checks running",
  run: "Run or terminal open",
  setup: "Setting up",
  quarantined: "Waiting after a restart",
  busy: "Busy with Git",
};

const lossText = (t: Item) =>
  t.loses?.kind === "files"
    ? `${t.loses.count === 1 ? "1 file" : `${t.loses.count} files`} in its folder`
    : `${t.loses?.count === 1 ? "1 changed file" : `${t.loses?.count ?? 0} changed files`}`;

/** What goes, what stays and why, and the targets to send, from the preview. */
function plan(p: Preview, keep: boolean) {
  const all = [...p.projects.flatMap((x) => x.threads), ...p.threads];
  const blocked = all.filter((t) => t.blocked);
  const losing = all.filter((t) => !t.blocked && t.loses);
  const going = all.filter((t) => !t.blocked && !(keep && t.loses));
  const goes = new Set(going.map((t) => t.id as string));
  const projects = p.projects.filter((x) => x.threads.every((t) => goes.has(t.id)));
  const staying = p.projects.filter((x) => !projects.includes(x));
  const targets: CleanupTarget[] = [
    ...going.map((t) => ({
      type: "thread" as const,
      id: t.id,
      rev: t.rev,
      ...(t.loses ? { discard: true } : {}),
    })),
    ...projects.map((x) => ({ type: "project" as const, id: x.id, rev: x.rev })),
  ];
  return { blocked, losing, going, projects, staying, targets };
}

/**
 * The confirm step of bulk cleanup (decisions/0010): what goes, what stays because work is still
 * going on in it, and what would be lost that wasn't kept (with the choice to keep those). The
 * user's folders always stay. After removing, anything that stayed is listed here with why.
 */
export function RemoveDialog({
  open,
  picked,
  onClose,
  onDone,
}: {
  open: boolean;
  picked: Picked;
  onClose: () => void;
  onDone: (r: Removal, removed: ReadonlySet<string>) => void;
}) {
  const client = useClient();
  const remove = useCommand("cleanup.remove");
  const [preview, setPreview] = useState<Preview | null>(null);
  const [failed, setFailed] = useState<string>();
  const [keep, setKeep] = useState(false);
  const [result, setResult] = useState<{ r: Removal; removed: Set<string> } | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: read once each time it opens
  useEffect(() => {
    if (!open) return;
    setPreview(null);
    setFailed(undefined);
    setKeep(false);
    setResult(null);
    let live = true;
    client
      .call("cleanup.preview", {
        projects: [...picked.projects] as ProjectId[],
        threads: [...picked.threads] as ThreadId[],
      })
      .then(
        (p) => live && setPreview(p),
        (err: unknown) => live && setFailed(String(err instanceof Error ? err.message : err)),
      );
    return () => {
      live = false;
    };
  }, [open]);

  const p = useMemo(() => (preview ? plan(preview, keep) : null), [preview, keep]);
  const names = useMemo(() => {
    const m = new Map<string, string>();
    for (const x of preview?.projects ?? []) {
      m.set(x.id, x.name);
      for (const t of x.threads) m.set(t.id, t.title);
    }
    for (const t of preview?.threads ?? []) m.set(t.id, t.title);
    return m;
  }, [preview]);

  const n = p ? p.going.length + p.projects.length : 0;
  const run = async () => {
    if (!p || n === 0) return;
    const done = await remove.run({ targets: p.targets });
    if (!done) return;
    const stayed = new Set(done.result.notRemoved.map((x) => x.id as string));
    const removed = new Set(p.targets.map((t) => t.id as string).filter((id) => !stayed.has(id)));
    if (done.result.notRemoved.length === 0) onDone(done.result, removed);
    else setResult({ r: done.result, removed });
  };

  if (result) {
    return (
      <Dialog
        open={open}
        onClose={() => onDone(result.r, result.removed)}
        alert
        title="Some items stayed"
        description={`Removed ${removedText(result.r)}. These stay in Mythra:`}
        actions={
          <Button variant="key" data-autofocus="" onClick={() => onDone(result.r, result.removed)}>
            Done
          </Button>
        }
      >
        <ul className={styles.items}>
          {result.r.notRemoved.map((x) => (
            <li key={x.id}>
              <span className={styles.name}>{names.get(x.id) ?? x.id}</span>
              <span className={styles.why}>{x.reason}</span>
            </li>
          ))}
        </ul>
      </Dialog>
    );
  }

  const what = p
    ? countText([
        [p.projects.length, "project"],
        [p.going.length, "thread"],
      ])
    : "";
  return (
    <Dialog
      open={open}
      onClose={onClose}
      alert
      title="Remove from Mythra?"
      description="Your project folders and files stay where they are. Mythra deletes only the worktrees and chat folders it made."
      actions={
        <>
          <Button data-autofocus="" onClick={onClose}>
            Cancel
          </Button>
          <Button
            variant="key"
            negative
            busy={remove.pending}
            disabled={!p || n === 0 || remove.disabled}
            onClick={() => void run()}
          >
            {n === 0 ? "Remove" : `Remove ${n}`}
          </Button>
        </>
      }
    >
      {!p && !failed && (
        <p className={styles.loading}>
          <Spinner /> Checking what's in them…
        </p>
      )}
      {failed && (
        <p className={styles.error} role="alert">
          Couldn't check the selection · {failed}
        </p>
      )}
      {p && (
        <div className={styles.sections}>
          <p className={styles.lead}>
            {n === 0 ? "Nothing here can be removed yet." : `${what} go.`}
          </p>
          {p.blocked.length > 0 && (
            <section>
              <h3 className={styles.heading}>These stay for now</h3>
              <ul className={styles.items}>
                {p.blocked.map((t) => (
                  <li key={t.id}>
                    <span className={styles.name}>{t.title}</span>
                    <span className={styles.why}>{WHY[t.blocked ?? ""] ?? "Busy"}</span>
                  </li>
                ))}
              </ul>
              <p className={styles.note}>Once they've stopped, you can remove them.</p>
            </section>
          )}
          {p.losing.length > 0 && (
            <section>
              <h3 className={styles.heading}>Changes nobody kept</h3>
              <ul className={styles.items}>
                {p.losing.map((t) => (
                  <li key={t.id}>
                    <span className={styles.name}>{t.title}</span>
                    <span className={styles.why}>{lossText(t)}</span>
                  </li>
                ))}
              </ul>
              <p className={styles.note}>
                {!keep
                  ? "Removing deletes these changes with their worktrees and folders."
                  : p.losing.length === 1
                    ? "This thread stays, with its changes."
                    : "These threads stay, with their changes."}
              </p>
              <Checkbox
                checked={keep}
                onChange={(e) => setKeep(e.target.checked)}
                label={p.losing.length === 1 ? "Keep this thread" : "Keep these threads"}
              />
            </section>
          )}
          {p.staying.length > 0 && (
            <p className={styles.note}>
              {p.staying.length === 1
                ? `${p.staying[0]?.name} stays while a thread in it stays.`
                : `${listText(p.staying.map((x) => x.name))} stay while threads in them stay.`}
            </p>
          )}
          {remove.error && (
            <p className={styles.error} role="alert">
              Couldn't remove · {remove.error}
            </p>
          )}
        </div>
      )}
    </Dialog>
  );
}
