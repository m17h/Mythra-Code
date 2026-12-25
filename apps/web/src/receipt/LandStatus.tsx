// What Land did, on the Receipt: the engine's state as one line (glyph, word, plain words), the
// pull request one click away, the conflicting paths, and the retention inventory: what cleanup
// removed and what it kept, with why; and the plan item it was sent from. Only what `Thread.land` and
// the task say; the timeline has the notices.
import type { EntityOf } from "@mythra/client";
import type { ProjectId, ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { GitFix } from "../git/GitFix.tsx";
import { RemoveLock } from "../git/RemoveLock.tsx";
import { SignInHere } from "../github/SignInHere.tsx";
import { PlanTickRow } from "../plan/PlanTickRow.tsx";
import { message } from "../project/data.ts";
import { TrustHere } from "../project/TrustHere.tsx";
import { Button } from "../ui/Button.tsx";
import { CopyText } from "../ui/CopyText.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./Land.module.css";
import { inventoryLines, type Land, landLine, openStill } from "./land.ts";
import { PushLanded } from "./PushLanded.tsx";
import rc from "./Receipt.module.css";

type Thread = EntityOf<"thread">;

export function LandStatus({ thread }: { thread: Thread }) {
  const land = thread.land;
  const [notOpened, setNotOpened] = useState<string | null>(null);
  if (!land) return null;
  const url = land.pr?.url;
  const still = openStill(land);
  const line = landLine(land);
  const inv = inventoryLines(land);
  const how = land.mode === "pr" ? "Pull request" : `Merge into ${land.target}`;
  return (
    <section className={rc.sec} aria-labelledby="rc-land">
      <h2 className={rc.secHead} id="rc-land">
        Land <span className={rc.meta}>{how}</span>
      </h2>
      <div className={rc.rows}>
        <div
          className={
            land.lock || land.signIn || land.trust ? `${styles.line} ${styles.tall}` : styles.line
          }
        >
          <StateGlyph kind={line.glyph} label={line.word} />
          <span className={styles.lineText} role="status">
            {line.text}
            {still && ` ${still}`}
            {land.lock && <RemoveLock threadId={thread.id} lock={land.lock} />}
            {land.signIn && (
              <span className={styles.lineAction}>
                <SignInHere />
              </span>
            )}
            {land.trust && (
              <span className={styles.lineAction}>
                <TrustHere projectId={thread.projectId as ProjectId} />
              </span>
            )}
          </span>
          {url && <OpenPullRequest url={url} failed={setNotOpened} />}
        </div>
        {url && notOpened && (
          <div className={`${styles.line} ${styles.tall}`}>
            <StateGlyph kind="failed" label="Not opened" />
            <span className={styles.lineText} role="alert">
              Not opened in your browser: {notOpened.replace(/\.$/, "")}. Here's the link to copy:
              <code className={styles.address}>{url}</code>
            </span>
            <CopyText text={url} label="Copy link" />
          </div>
        )}
        {land.state === "conflict" && (land.conflicts?.length ?? 0) > 0 && (
          <List title="Both change" items={land.conflicts ?? []} mono />
        )}
        {land.setAside
          ?.filter((e) => e.state !== "away")
          .map((e) => (
            <SetAside key={e.stash} threadId={thread.id} entry={e} />
          ))}
        {land.state === "landed" && land.mode === "merge" && (
          <PushLanded projectId={thread.projectId} target={land.target} />
        )}
        <PlanTickRow thread={thread} />
        {inv.removed.length > 0 && <List title="Removed" items={inv.removed} />}
        {inv.kept.length > 0 && <List title="Kept" items={inv.kept} />}
      </div>
    </section>
  );
}

/** The user's own changes that couldn't go back after the merge: where they are, and the way back. */
function SetAside({
  threadId,
  entry,
}: {
  threadId: string;
  entry: NonNullable<Land["setAside"]>[number];
}) {
  const client = useClient();
  const allowed = useCanCall("land.putBack");
  const kept = entry.state === "kept";
  return (
    <div className={`${styles.line} ${styles.tall}`}>
      <StateGlyph kind="needs" label={kept ? "Set aside" : "Needs a look"} />
      <span className={styles.lineText} role="status">
        {kept
          ? `Your changes to ${entry.files.join(", ")} are set aside, not lost. They're in the Git stash "${entry.name}". ${entry.why ?? ""}`
          : entry.why}
        {kept && (
          <GitFix
            label="Put them back"
            tip="Where both changed the same lines, the file gets both versions, marked, for you to choose from. The stash then stays too."
            allowed={allowed}
            call={async () => {
              const args = { threadId: threadId as ThreadId, stash: entry.stash };
              await client.call("land.putBack", args);
            }}
          />
        )}
      </span>
    </div>
  );
}

/** Opens it in the browser. `failed` gets why it couldn't, and null once another try begins. */
function OpenPullRequest({ url, failed }: { url: string; failed: (why: string | null) => void }) {
  const client = useClient();
  const canOpen = useCanCall("host.openUrl");
  const open = () => {
    failed(null);
    client.call("host.openUrl", { url }).catch((err: unknown) => failed(message(err)));
  };
  return (
    <Button size="sm" variant="ghost" disabled={!canOpen} onClick={open}>
      Open pull request
      <Icon name="arrow-right" size={14} />
    </Button>
  );
}

function List({ title, items, mono }: { title: string; items: readonly string[]; mono?: boolean }) {
  return (
    <div className={styles.list}>
      <span className={styles.listTitle}>{title}</span>
      <ul className={mono ? styles.mono : undefined}>
        {items.map((t) => (
          <li key={t}>{t}</li>
        ))}
      </ul>
    </div>
  );
}
