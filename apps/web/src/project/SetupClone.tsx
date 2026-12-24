// "Clone a repository" in Add project (`project.clone`): an address or `owner/name`, or one picked from
// the signed-in account's repositories; the folder it goes in; and, while it runs, how far Git is (the
// `github` topic) with a way to stop it.
import type { EntityOf } from "@mythra/client";
import { cloneSource } from "@mythra/protocol";
import { useState } from "react";
import { useCanCall } from "../data/commands.ts";
import { useClient } from "../data/hooks.ts";
import { useOnce } from "../data/once.ts";
import { signInNote, useGitHub } from "../github/GitHubSignIn.tsx";
import styles from "../github/github.module.css";
import { SignInHere } from "../github/SignInHere.tsx";
import { Button } from "../ui/Button.tsx";
import { TextField } from "../ui/Field.tsx";
import { useEngineQuery } from "./data.ts";
import { Problem, Row, Rows } from "./parts.tsx";

type Progress = NonNullable<EntityOf<"githubStatus">["clone"]>;

export function useClone(shown: boolean) {
  const client = useClient();
  const github = useGitHub(shown);
  const allowed = useCanCall("project.clone");
  const [source, setSource] = useState("");
  /** What the user typed; null while the folder's name follows the repository's. */
  const [typed, setTyped] = useState<string | null>(null);
  const once = useOnce();
  const [stopping, setStopping] = useState(false);
  const from = cloneSource(source);
  const name = (typed ?? from?.name ?? "").trim();
  const run = async (parent: string) => {
    if (!from || !name || !allowed) return undefined;
    setStopping(false);
    const done = await once.run(() =>
      client.call("project.clone", { parent, source: source.trim(), name }),
    );
    return done?.result;
  };
  const cancel = () => {
    setStopping(true);
    void client.call("github.cancelClone", {}).catch(() => setStopping(false));
  };
  return {
    github,
    source,
    setSource,
    known: from !== null,
    name,
    setName: setTyped,
    follows: typed === null,
    running: once.busy,
    /** Stopping it is no failure to report. */
    error: stopping ? null : once.error,
    run,
    cancel,
    stopping,
  };
}

export type Clone = ReturnType<typeof useClone>;

/** What to clone. */
export function CloneSourceFields({ clone }: { clone: Clone }) {
  const { github, source } = clone;
  const signedIn = github.status?.state === "signedIn";
  const odd = source.trim() !== "" && !clone.known;
  return (
    <>
      <TextField
        label="Repository"
        placeholder="owner/name, or its address"
        value={source}
        autoComplete="off"
        onChange={(e) => clone.setSource(e.target.value)}
        hint={
          signedIn
            ? odd
              ? "Showing your repositories that match."
              : "Pick one of yours below, or paste any repository's address."
            : "Such as acme/web, or https://github.com/acme/web."
        }
      />
      {signedIn ? (
        <Mine clone={clone} />
      ) : (
        github.served && (
          <Rows>
            <Row
              title="Your repositories"
              desc={
                github.status?.state === "waiting" || !github.status?.available
                  ? signInNote(github.status)
                  : "Sign in to pick one from a list, and to clone private ones."
              }
            >
              <SignInHere />
            </Row>
          </Rows>
        )
      )}
    </>
  );
}

const SHOWN = 50;

function Mine({ clone }: { clone: Clone }) {
  const { data, error, refresh } = useEngineQuery("github.repositories", {});
  if (error) return <Problem text={error} retry={refresh} />;
  if (!data) {
    return (
      <p className={styles.note} role="status">
        Looking up your repositories…
      </p>
    );
  }
  const typed = clone.source.trim().toLowerCase();
  const picked = data.repositories.some((r) => r.name.toLowerCase() === typed);
  // One that was picked leaves the list as it was, to pick another.
  const match = picked
    ? data.repositories
    : data.repositories.filter((r) => r.name.toLowerCase().includes(typed));
  // An address: nothing here can match it, so the list isn't in the way.
  if (match.length === 0 && clone.known) return null;
  const rest = match.length - SHOWN;
  return (
    // biome-ignore lint/a11y/useSemanticElements: the list of choices for the field above, not a form section
    <div className={styles.repos} role="group" aria-label="Your repositories">
      {match.slice(0, SHOWN).map((r) => (
        <button
          key={r.name}
          type="button"
          className={styles.repo}
          aria-pressed={r.name.toLowerCase() === typed}
          onClick={() => clone.setSource(r.name)}
        >
          <span className={styles.repoName}>{r.name}</span>
          <span className={styles.repoDesc}>{r.description}</span>
          {r.private && <span className={styles.repoTag}>Private</span>}
        </button>
      ))}
      {match.length === 0 && (
        <p className={styles.note}>
          None of your repositories match. To clone another one, type owner/name or paste its
          address.
        </p>
      )}
      {(rest > 0 || data.more) && match.length > 0 && (
        <p className={styles.note}>
          {rest > 0 ? `${rest} more match. ` : ""}Type part of a name to find it, or the full
          owner/name.
        </p>
      )}
    </div>
  );
}

const STEPS: Record<Progress["step"], string> = {
  connecting: "Connecting…",
  downloading: "Downloading",
  unpacking: "Unpacking",
  files: "Writing the files",
  unknown: "Cloning",
  largeFiles: "Downloading large files (Git LFS)…",
};

/** In place of the fields while it runs. */
export function CloneProgress({ clone }: { clone: Clone }) {
  const now = clone.github.status?.clone;
  const percent = now?.percent ?? null;
  const text = clone.stopping ? "Stopping…" : STEPS[now?.step ?? "connecting"];
  return (
    <div className={styles.progress}>
      <div className={styles.progressLine}>
        <span>Cloning {clone.source.trim()}</span>
        <Button size="sm" disabled={clone.stopping} onClick={clone.cancel}>
          Cancel
        </Button>
      </div>
      <div className={styles.bar} aria-hidden="true">
        <span style={{ width: `${percent ?? 0}%` }} />
      </div>
      <p className={styles.step} role="status">
        {text}
        {!clone.stopping && percent !== null && ` ${percent}%`}
      </p>
    </div>
  );
}
