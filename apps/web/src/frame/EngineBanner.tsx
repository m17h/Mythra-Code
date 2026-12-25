import type { ShellEngineWait } from "@mythra/protocol";
import { useState } from "react";
import { useConnection } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./EngineBanner.module.css";
import { stillGoing, stoppable, useEngineWait } from "./engineWait.ts";
import { StopLastWork } from "./StopLastWork.tsx";

/**
 * Engine away (primitives.md › Empty, loading and error states): one banner over the view and any
 * layer on it, and everything under it stays readable. It reads the connection phase the client
 * and the shell report and never guesses from timers; the first connect shows nothing until an attempt
 * has failed, or the shell says that it waits for the last session's engine.
 */
export function EngineBanner() {
  const { connection, reconnect } = useConnection();
  const reported = useEngineWait();
  const { phase, attempt } = connection;
  const [asking, setAsking] = useState(false);
  const wait = phase === "connecting" || phase === "reconnecting" ? reported : null;
  let text: string | null = null;
  let retry = true;
  if (wait) {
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
  const work = stoppable(wait);
  return (
    <>
      {text && (
        <div
          className={styles.banner}
          role="status"
          data-asked={(work && work.openRequests > 0) || undefined}
        >
          <Icon name="plug" size={14} />
          <span className={styles.text}>{text}</span>
          {work && (
            <Button
              size="sm"
              variant={work.openRequests > 0 ? "default" : "ghost"}
              onClick={() => setAsking(true)}
            >
              Stop them
            </Button>
          )}
          {retry && (
            <Button size="sm" variant="ghost" onClick={reconnect}>
              Retry now
            </Button>
          )}
        </div>
      )}
      {/* Beside the banner, so it plays its exit when that work ends by itself. */}
      <StopLastWork work={asking ? work : null} onClose={() => setAsking(false)} />
    </>
  );
}

function waitText(wait: ShellEngineWait): string {
  if (wait.state === "notAnswering") {
    return "The engine is running but doesn't answer, so a new one can't start. If it stays like this, restart the computer.";
  }
  if (wait.activeWork === 0) return "Finishing the last session's work…";
  if (wait.stopping) return "Stopping the last session's work… The app continues when that's done.";
  const working = stillGoing(wait.activeWork);
  const asks = wait.openRequests;
  if (asks > 0) {
    const what = asks === 1 ? "1 question or approval" : `${asks} questions or approvals`;
    return `${what} from the last session can't be answered here. ${working} still going, and the app waits for that.`;
  }
  return `Finishing the last session's work… ${working} still going. The app continues when that's done.`;
}
