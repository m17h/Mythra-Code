// Settings › General › Updates (Morgan's rule for every app, decisions/0015): this build's version, a
// "Check for updates" button, and the newer version once there is one. The shell checks, asks and
// updates (updater.rs); this shows what it says. A build without an update feed has no such group:
// dev builds, betas and the browser.
import { SHELL_COMMANDS, ShellUpdates } from "@mythra/protocol";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Group, Problem, Row } from "./parts.tsx";

const ask = async (command: string) => ShellUpdates.nullable().parse(await invoke(command));

/** What the last press of "Check for updates" led to. */
type Check = { state: "none" | "busy" | "done" } | { state: "failed"; why: string };

export function UpdatesGroup() {
  const [updates, setUpdates] = useState<ShellUpdates | null>(null);
  const [check, setCheck] = useState<Check>({ state: "none" });
  useEffect(() => {
    if (isTauri()) void ask(SHELL_COMMANDS.updates).then(setUpdates);
  }, []);
  if (!updates) return null;
  const { current, available } = updates;

  async function checkNow() {
    if (check.state === "busy") return;
    setCheck({ state: "busy" });
    try {
      setUpdates(await ask(SHELL_COMMANDS.checkForUpdates));
      setCheck({ state: "done" });
    } catch (e) {
      setCheck({ state: "failed", why: String(e) });
    }
  }

  let says = "Mythra checks when it opens and every six hours. You choose when to update.";
  if (available) says = `Version ${available} is available.`;
  else if (check.state === "done") says = "You have the latest version.";
  return (
    <Group title="Updates">
      <Row
        title={`Mythra Code ${current}`}
        desc={
          <>
            <span role="status">{says}</span>
            <Problem>{check.state === "failed" && check.why}</Problem>
          </>
        }
      >
        {available ? (
          <Button variant="key" onClick={() => void invoke(SHELL_COMMANDS.update)}>
            Update to {available}…
          </Button>
        ) : (
          <Button busy={check.state === "busy"} onClick={() => void checkNow()}>
            Check for updates
          </Button>
        )}
      </Row>
    </Group>
  );
}
