// "Merge pull request" on an attempt whose pull request is open (decisions/0010): what GitHub says about
// it now (`land.pullRequest`), the ways the repository allows with GitHub's own default first, and one
// `land.mergePullRequest` for exactly the commit shown, once the user confirms here. The Land then goes on
// as if it had been merged on GitHub's page.
import type { CallResult, EntityOf } from "@mythra/client";
import type { MergeMethod, ThreadId } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useOnce } from "../data/once.ts";
import { SignInHere } from "../github/SignInHere.tsx";
import { useEngineQuery } from "../project/data.ts";
import { useCapability } from "../thread-about/data.ts";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import styles from "./Land.module.css";
import { Choice, Notice } from "./LandChoice.tsx";
import rc from "./Receipt.module.css";

type Thread = EntityOf<"thread">;
type Info = CallResult<"land.pullRequest">;

/** GitHub's own names for them. */
const WAYS: Record<MergeMethod, { title: string; hint: (base: string) => string; go: string }> = {
  merge: {
    title: "Create a merge commit",
    hint: (base) => `Every commit goes into ${base}, with a commit that joins them.`,
    go: "Merge pull request",
  },
  squash: {
    title: "Squash and merge",
    hint: (base) => `All its commits become one commit on ${base}.`,
    go: "Squash and merge",
  },
  rebase: {
    title: "Rebase and merge",
    hint: (base) => `Its commits go on top of ${base} one by one, without a merge commit.`,
    go: "Rebase and merge",
  },
};

/** The ways this build knows, in the engine's order. */
const known = (methods: Info["methods"]) => methods.filter((m): m is MergeMethod => m in WAYS);

export function MergePullRequest({ thread }: { thread: Thread }) {
  const served = useCapability("remotes");
  const allowed = useCanCall("land.mergePullRequest");
  const [open, setOpen] = useState(false);
  const { land } = thread;
  const number = land?.pr?.number;
  if (!served || land?.state !== "prOpen" || number === undefined) return null;
  const merging = land.pr?.merge?.state === "intent";
  return (
    <>
      <Button
        variant="key"
        busy={merging}
        disabled={!allowed || merging}
        onClick={() => setOpen(true)}
      >
        {merging ? "Merging" : "Merge pull request"}
      </Button>
      <Dialog
        open={open}
        onClose={() => setOpen(false)}
        title={`Merge pull request #${number}?`}
        description={`This merges it into ${land.pr?.base} on GitHub, for everyone. Then your ${land.target} here gets it too, and the attempt's copy is cleaned up.`}
      >
        {open && <Body thread={thread} close={() => setOpen(false)} />}
      </Dialog>
    </>
  );
}

function Body({ thread, close }: { thread: Thread; close: () => void }) {
  const client = useClient();
  const threadId = thread.id as ThreadId;
  const { data, error, loading, refresh } = useEngineQuery("land.pullRequest", { threadId });
  const [chosen, setChosen] = useState<MergeMethod | null>(null);
  const once = useOnce();
  const ways = known(data?.methods ?? []);
  const method = chosen ?? ways[0] ?? null;
  const blocked = data ? data.blocked : (error ?? "Asking GitHub…");
  const merge = async (info: Info, way: MergeMethod) => {
    const args = { threadId, method: way, head: info.head };
    const done = await once.run(() =>
      client.call("land.mergePullRequest", args, { expectRev: thread.rev }),
    );
    if (done) close();
    else refresh();
  };
  return (
    <div className={styles.body}>
      {!data ? (
        error ? (
          <Notice title="Mythra couldn't ask GitHub about it" body={error}>
            <Button size="sm" busy={loading} onClick={refresh}>
              Try again
            </Button>
            <SignInHere onSignedIn={refresh} />
          </Notice>
        ) : (
          <p className={styles.quiet} role="status">
            Asking GitHub about the pull request…
          </p>
        )
      ) : (
        <>
          <p className={styles.route}>
            <span className={styles.prTitle}>{data.title}</span>
            <span className={styles.facts}>
              {data.repo} #{data.number}
            </span>
          </p>
          {ways.length > 0 && !data.blocked && (
            <fieldset className={styles.choices}>
              <legend className={styles.label}>How it's merged</legend>
              {ways.map((m) => (
                <Choice
                  key={m}
                  name="merge-method"
                  checked={m === method}
                  available
                  title={WAYS[m].title}
                  hint={WAYS[m].hint(data.base)}
                  onPick={() => setChosen(m)}
                />
              ))}
            </fieldset>
          )}
          {data.warning && !data.blocked && (
            <Notice title="Look at its checks first" body={data.warning} />
          )}
          {data.blocked && (
            <Notice title="It can't be merged now" body={data.blocked}>
              <Button size="sm" busy={loading} onClick={refresh}>
                Look again
              </Button>
            </Notice>
          )}
        </>
      )}
      {once.error && (
        <p className={rc.error} role="alert">
          {once.error}
        </p>
      )}
      <div className={styles.actions}>
        <Button data-autofocus="" onClick={close}>
          Cancel
        </Button>
        <Button
          variant="key"
          busy={once.busy}
          disabled={!data || !method || Boolean(blocked) || once.busy}
          {...(blocked ? { tip: blocked } : {})}
          onClick={() => data && method && void merge(data, method)}
        >
          {method ? WAYS[method].go : "Merge pull request"}
        </Button>
      </div>
    </div>
  );
}
