import type { ShellEngineWait } from "@mythra/protocol";
import { useConnection } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./EngineBanner.module.css";
import { useEngineWait } from "./engineWait.ts";

/**
 * Engine away (primitives.md › Empty, loading and error states): one banner over the view and any
 * layer on it, and everything under it stays readable. It reads the connection phase the client
 * and the shell report and never guesses from timers; the first connect shows nothing until an attempt
 * has failed, or the shell says that it waits for the last session's engine.
 */
export function EngineBanner() {
  const { connection, reconnect } = useConnection();
  const wait = useEngineWait();
  const { phase, attempt } = connection;
  let text: string | null = null;
  let retry = true;
  if (wait && (phase === "connecting" || phase === "reconnecting")) {
    text = waitText(wait);
    // The app goes on by itself, the moment the shell sees that engine end.
    retry = wait.state === "notAnswering";
  } else if (phase === "reconnecting" || (phase === "connecting" && attempt > 0)) {
    text = "Lost the engine. Reconnecting… Nothing you type is lost.";
  } else if (phase === "versionMismatch") {
    text = "This window and the engine speak different versions. Update this device.";
    retry = false;
  } else if (phase === "unauthorized") {
    text = "The engine refused this window's sign-in.";
  } else if (phase === "closed") {
    text = "Disconnected from the engine.";
  }
  if (!text) return null;
  return (
    <div className={styles.banner} role="status">
      <Icon name="plug" size={14} />
      <span className={styles.text}>{text}</span>
      {retry && (
        <Button size="sm" variant="ghost" onClick={reconnect}>
          Retry now
        </Button>
      )}
    </div>
  );
}

function waitText(wait: ShellEngineWait): string {
  if (wait.state === "notAnswering") {
    return "The engine is running but doesn't answer, so a new one can't start. If it stays like this, restart the computer.";
  }
  const n = wait.activeWork;
  if (n === 0) return "Finishing the last session's work…";
  const working = n === 1 ? "1 agent or command is" : `${n} agents or commands are`;
  return `Finishing the last session's work… ${working} still going. The app continues when that's done.`;
}
