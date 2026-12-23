// Settings › Updates: Mythra Code itself (Morgan's rule for every app, decisions/0015) and the
// programs its providers run on, each with its version and, once there's a newer one, a button that
// installs it. The shell checks and updates the app (updater.rs); the engine does the programs
// (ProgramRow.tsx). A build without an update feed says so: dev builds, betas and the browser.
import { SHELL_COMMANDS, ShellUpdates } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { useConnection } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Folds } from "./Fold.tsx";
import { ProgramRow } from "./ProgramRow.tsx";
import { Group, Problem, Row, SectionHead } from "./parts.tsx";
import { useProgramUpdates } from "./program-updates.ts";

const ask = async (command: string) => ShellUpdates.nullable().parse(await invoke(command));

/** What the last press of "Check for updates" led to. */
type Check = { state: "none" | "busy" | "done" } | { state: "failed"; why: string };

/** The app's own row; `check` asks the shell now, for the button that checks everything. */
function useAppUpdates() {
  const [updates, setUpdates] = useState<ShellUpdates | null>(null);
  const [check, setCheck] = useState<Check>({ state: "none" });
  useEffect(() => {
    if (isTauri()) void ask(SHELL_COMMANDS.updates).then(setUpdates);
  }, []);
  async function run() {
    if (!updates || check.state === "busy") return;
    setCheck({ state: "busy" });
    try {
      setUpdates(await ask(SHELL_COMMANDS.checkForUpdates));
      setCheck({ state: "done" });
    } catch (e) {
      setCheck({ state: "failed", why: String(e) });
    }
  }
  return { updates, check, run };
}

export function Updates() {
  const app = useAppUpdates();
  const programs = useProgramUpdates();
  const { engine } = useConnection();
  const { updates, check } = app;
  const available = updates?.available;
  const checking = check.state === "busy" || programs.checking;

  let says = "This build doesn't update itself.";
  if (available) says = `Version ${available} is available.`;
  else if (check.state === "done") says = "You have the latest version.";
  else if (updates) {
    says = "Mythra checks when it opens and every six hours. You choose when to update.";
  }
  const version = updates?.current ?? engine?.version;
  return (
    <Folds>
      <SectionHead
        title="Updates"
        sub="New versions of Mythra Code and of the programs your agents run on."
        end={
          (updates || programs.served) && (
            <Button
              variant="ghost"
              icon="restart"
              busy={checking}
              disabled={checking || (!updates && !programs.allowed)}
              onClick={() => {
                void app.run();
                programs.check();
              }}
            >
              {checking ? "Checking…" : "Check for updates"}
            </Button>
          )
        }
      />
      <Problem>{programs.error}</Problem>
      <Group>
        <Row
          title={version ? `Mythra Code ${version}` : "Mythra Code"}
          desc={
            <>
              <span role="status">{says}</span>
              <Problem>{check.state === "failed" && check.why}</Problem>
            </>
          }
        >
          {available && (
            <Button variant="key" onClick={() => void invoke(SHELL_COMMANDS.update)}>
              Update to {available}…
            </Button>
          )}
        </Row>
      </Group>
      {programs.served && (
        <Group title="What your agents run on">
          {programs.list.map((p) => (
            <ProgramRow key={p.provider} program={p} checking={programs.checking} />
          ))}
          {!programs.list.length && <Row title="Looking for the programs…" />}
        </Group>
      )}
    </Folds>
  );
}
