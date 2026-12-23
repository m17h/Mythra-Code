// One program in Settings › Updates (Claude Code, Codex): its version against the newest one, and
// Update. Under it: how it was installed, the command that updates it by hand, and what the last
// update printed. Before an update that agents are in the way of, it says what happens to them.
import type { EntityOf } from "@mythra/client";
import { useState } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useCanCall } from "../data/commands.ts";
import { useClient, useProviders } from "../data/hooks.ts";
import { useMinute } from "../frame/clock.ts";
import { age } from "../frame/threads.ts";
import { useElapsed } from "../timeline/RunRow.tsx";
import { Button } from "../ui/Button.tsx";
import { CodeBlock } from "../ui/CodeBlock/CodeBlock.tsx";
import { Dialog } from "../ui/Dialog.tsx";
import { callFailure } from "./data.ts";
import foldStyles from "./Fold.module.css";
import { Fold, Line } from "./Fold.tsx";
import { StatusLine } from "./parts.tsx";
import { type Program, programState } from "./program-updates.ts";
import styles from "./Settings.module.css";

type ProviderId = Exclude<EntityOf<"provider">["id"], "unknown">;

export function ProgramRow({ program: p, checking }: { program: Program; checking: boolean }) {
  const client = useClient();
  const { providers } = useProviders();
  const allowed = useCanCall("updates.run");
  const [opened, setOpened] = useState<boolean>();
  const [asking, setAsking] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  /** The run there was when Update was pressed, until the engine reports the new one. */
  const [pressedAt, setPressedAt] = useState<string>();
  const now = useMinute();

  const { run } = p;
  const provider = p.provider as ProviderId;
  const state = programState(p, checking);
  const failed = state.tone === "bad";
  const byHand = p.newer && !p.runnable;
  const running = run?.state === "running";
  // Programs print nothing while they download, so the time says it's still going.
  const elapsed = useElapsed(running ? run.startedAt : undefined, undefined);
  const lastRun = run?.startedAt ?? "none";
  // From the press on, so the button never looks unpressed while the engine gets to it.
  const underWay = running || busy || pressedAt === lastRun;
  // What needs reading opens by itself, until the user closes it.
  const open = opened ?? (failed || byHand);

  /** Asks first when agents work on the program; the engine checks that again. */
  async function update(whileRunning: boolean) {
    if (underWay) return;
    setBusy(true);
    setError(undefined);
    try {
      if (!whileRunning) {
        const agents = await client.call("updates.agents", { provider });
        if (agents.running > 0) return setAsking(agents.running);
      }
      setAsking(0);
      setOpened(undefined);
      setPressedAt(lastRun);
      await client.call("updates.run", { provider, whileRunning });
    } catch (err) {
      setPressedAt(undefined);
      setError(callFailure(err));
    } finally {
      setBusy(false);
    }
  }

  const waits = p.agents === "block";
  const agents = asking === 1 ? "An agent is" : `${asking} agents are`;
  const checked = p.latestAt ? age(p.latestAt, now) : "";
  return (
    <>
      <Fold
        icon={<ProviderLogo provider={providers.get(provider)} size={16} />}
        title={p.name}
        state={
          <>
            <StatusLine ok={state.tone === "ok"} todo={state.tone === "todo"}>
              {state.word}
            </StatusLine>
            {state.detail && (
              <span className={foldStyles.detail} data-tip-overflow="">
                {elapsed ? `${elapsed} · ${state.detail}` : state.detail}
              </span>
            )}
          </>
        }
        end={
          (underWay || (p.newer && p.runnable)) && (
            <Button
              size="sm"
              variant={underWay ? "default" : "key"}
              busy={underWay}
              disabled={underWay || !allowed}
              onClick={() => void update(false)}
            >
              {underWay ? "Updating…" : failed ? "Try again" : "Update"}
            </Button>
          )
        }
        problem={
          error ?? (failed ? (run?.problem ?? undefined) : undefined) ?? p.problem ?? undefined
        }
        open={open}
        onToggle={setOpened}
      >
        {p.note && (byHand || !p.command) && <Line label="Good to know">{p.note}</Line>}
        {p.command && !running && (
          <Line label="Update it by hand" end={<CopyCommand command={p.command} />}>
            <span className={styles.mono}>{p.command}</span>
          </Line>
        )}
        {run?.log && (
          <Line label="What it printed">
            <div className={styles.log}>
              <CodeBlock code={run.log.trimEnd()} language="Output" defaultWrap />
            </div>
          </Line>
        )}
        <Line label="Newest version" tone="fact">
          {p.latest ?? "Not known yet"}
          {checked && (
            <span className={styles.muted}>
              {checked === "now" ? " · checked just now" : ` · checked ${checked} ago`}
            </span>
          )}
        </Line>
        {p.method && (
          <Line label="Installed with" tone="fact">
            {p.method}
          </Line>
        )}
        {p.path && (
          <Line label="Program" tone="fact">
            <span className={styles.mono}>{p.path}</span>
          </Line>
        )}
      </Fold>
      <Dialog
        alert
        open={asking > 0}
        onClose={() => setAsking(0)}
        title={waits ? `${p.name} is in use` : `Update ${p.name} while agents work?`}
        description={
          waits
            ? `${agents} working on it, and this update replaces its files. Let them finish or stop them, then update.`
            : `${agents} working on it. They finish on version ${p.installed}, and your threads use the new one from their next message.`
        }
        actions={
          <>
            <Button data-autofocus="" onClick={() => setAsking(0)}>
              {waits ? "Close" : "Not now"}
            </Button>
            {!waits && (
              <Button variant="key" onClick={() => void update(true)}>
                Update now
              </Button>
            )}
          </>
        }
      />
    </>
  );
}

function CopyCommand({ command }: { command: string }) {
  const [said, setSaid] = useState("Copy");
  const copy = () =>
    navigator.clipboard.writeText(command).then(
      () => setSaid("Copied"),
      () => setSaid("Couldn't copy"),
    );
  return (
    <Button size="sm" variant="ghost" onClick={() => void copy()}>
      {said}
    </Button>
  );
}
