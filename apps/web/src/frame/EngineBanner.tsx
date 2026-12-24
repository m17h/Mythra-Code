import { useConnection } from "../data/hooks.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import styles from "./EngineBanner.module.css";

/**
 * Engine away (primitives.md › Empty, loading and error states): one banner over the view and any
 * layer on it, and everything under it stays readable. It reads the connection phase the client
 * reports and never guesses from timers; the first connect shows nothing until an attempt has failed.
 */
export function EngineBanner() {
  const { connection, reconnect } = useConnection();
  const { phase, attempt } = connection;
  let text: string | null = null;
  let retry = true;
  if (phase === "reconnecting" || (phase === "connecting" && attempt > 0)) {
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
