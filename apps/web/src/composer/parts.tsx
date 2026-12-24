// The composer's presentational parts, shared by a thread's composer and the new-thread composer.
import type { EntityOf } from "@mythra/client";
import type { BlobRef } from "@mythra/protocol";
import type { ReactNode } from "react";
import { Icon } from "../ui/Icon.tsx";
import styles from "./Composer.module.css";
import { type Upload, usePreview } from "./uploads.ts";

const MOD = typeof navigator !== "undefined" && /Mac/.test(navigator.platform) ? "⌘" : "Ctrl";

/** A tooltip with keycaps, on hover after --tip-delay and on keyboard focus. */
export function Tip({
  label,
  keys,
  align,
  children,
}: {
  label: string;
  keys?: string | undefined;
  align?: "end" | undefined;
  children: ReactNode;
}) {
  return (
    <span className={styles.tipWrap}>
      {children}
      <span className={styles.tip} data-align={align} aria-hidden="true">
        {label}
        {keys && (
          <span className={styles.keys}>
            {keys.split("+").map((k) => (
              <kbd key={k}>{k === "Ctrl" ? MOD : k}</kbd>
            ))}
          </span>
        )}
      </span>
    </span>
  );
}

export function QueueRow({
  entry,
  busy,
  sendNow,
  remove,
}: {
  entry: EntityOf<"queueEntry">;
  busy: boolean;
  /** Why Send now can't be used, or undefined when it can. */
  sendNow: { why?: string | undefined; run: () => void };
  remove: () => void;
}) {
  const held = entry.state === "held";
  const text = String((entry.input as { text?: unknown }).text ?? "");
  const passages = entry.input.feedback?.length ?? 0;
  const why = held ? heldReason(entry) : undefined;
  return (
    <div className={styles.queue} title={why} data-composer-notice="">
      <span className={styles.queueIcon}>
        <Icon name={held ? "clock" : "queue"} size={14} />
      </span>
      <span className={styles.queueLabel}>{held ? "Held" : "Queued"}</span>
      <span className={styles.queueText}>{text || "Images"}</span>
      {passages > 0 && (
        <span className={styles.queueLabel}>
          {passages === 1 ? "1 passage" : `${passages} passages`}
        </span>
      )}
      <Tip
        label={
          sendNow.why ??
          (held ? "Send it with this thread's settings now" : "Send it into the running turn now")
        }
      >
        <button
          type="button"
          className={styles.ghost}
          aria-disabled={busy || !!sendNow.why || undefined}
          aria-busy={busy || undefined}
          onClick={() => !busy && !sendNow.why && sendNow.run()}
        >
          Send now
        </button>
      </Tip>
      <Tip label="Remove from the queue" align="end">
        <button
          type="button"
          className={`${styles.ib} ${styles.sm}`}
          aria-label="Remove from the queue"
          aria-disabled={busy || undefined}
          onClick={() => !busy && remove()}
        >
          <Icon name="x" size={14} />
        </button>
      </Tip>
    </div>
  );
}

function heldReason(entry: EntityOf<"queueEntry">) {
  switch (entry.hold?.reason) {
    case "contextChanged":
      return "Held: the thread's settings changed since you queued it";
    case "priorTurnNotCompleted":
      return "Held: the turn before it didn't finish";
    case "spendingLimit":
      return "Held: a spending limit was reached";
    case "engineRestart":
      return "Held: Mythra restarted before it was sent";
    case "deliveryUnknown":
      return "Held: the agent may have it already";
    default:
      return "Held";
  }
}

export function Thumbs({
  attached,
  uploads,
  detach,
  dismiss,
}: {
  attached: readonly BlobRef[];
  uploads: readonly Upload[];
  detach: (digest: string) => void;
  dismiss: (key: string) => void;
}) {
  if (!attached.length && !uploads.length) return null;
  return (
    <ul className={styles.thumbs} aria-label="Attached images" data-composer-notice="box">
      {attached.map((blob) => (
        <Attached key={blob.digest} blob={blob} remove={() => detach(blob.digest)} />
      ))}
      {uploads.map((u) => (
        <li
          key={u.key}
          className={styles.thumb}
          data-state={u.error ? "failed" : "uploading"}
          title={u.error ? `Couldn't attach ${u.name}: ${u.error}` : `Attaching ${u.name}…`}
        >
          <img src={u.url} alt={u.name} />
          {!u.error && (
            <span className={styles.thumbBadge} aria-busy="true">
              <span className={styles.spin}>
                <Icon name="arc" size={14} />
              </span>
            </span>
          )}
          {u.error && (
            <button
              type="button"
              className={styles.thumbX}
              aria-label={`Dismiss ${u.name}`}
              onClick={() => dismiss(u.key)}
            >
              <Icon name="x" size={12} />
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

function Attached({ blob, remove }: { blob: BlobRef; remove: () => void }) {
  const url = usePreview(blob);
  const name = blob.name || "image";
  return (
    <li className={styles.thumb} title={name}>
      {url ? <img src={url} alt={name} /> : <Icon name="image" />}
      <button
        type="button"
        className={styles.thumbX}
        aria-label={`Remove ${name}`}
        onClick={remove}
      >
        <Icon name="x" size={12} />
      </button>
    </li>
  );
}

export function SendButton({
  queues,
  steerHint,
  disabled,
  reason,
  onSend,
}: {
  queues: boolean;
  steerHint: boolean;
  disabled: boolean;
  reason?: string | undefined;
  onSend: () => void;
}) {
  const label = queues ? "Queue message" : "Send";
  const tip = reason ?? (queues ? (steerHint ? "Queue · Ctrl+Enter steers now" : "Queue") : "Send");
  return (
    <Tip label={tip} keys={reason ? undefined : "Enter"} align="end">
      <button
        type="button"
        className={styles.send}
        aria-label={label}
        aria-disabled={disabled || undefined}
        onClick={() => !disabled && onSend()}
      >
        <Icon name="send" />
      </button>
    </Tip>
  );
}

export function StopButton({ busy, onStop }: { busy: boolean; onStop: () => void }) {
  return (
    <Tip label={busy ? "Stopping…" : "Stop"} keys={busy ? undefined : "Ctrl+."} align="end">
      <button
        type="button"
        className={styles.stop}
        aria-label={busy ? "Stopping" : "Stop"}
        aria-busy={busy || undefined}
        onClick={() => !busy && onStop()}
      >
        {busy ? (
          <span className={styles.spin}>
            <Icon name="arc" size={12} />
          </span>
        ) : (
          <Icon name="stop" size={12} />
        )}
      </button>
    </Tip>
  );
}

export function AttachButton({ why, pick }: { why?: string | undefined; pick: () => void }) {
  return (
    <Tip label={why ?? "Attach images"}>
      <button
        type="button"
        className={styles.ib}
        aria-label="Attach images"
        aria-disabled={!!why || undefined}
        onClick={() => !why && pick()}
      >
        <Icon name="plus" />
      </button>
    </Tip>
  );
}

/** The first image that couldn't be attached, said in words with a way to dismiss it. */
export function UploadFailed({
  uploads,
  dismiss,
}: {
  uploads: readonly Upload[];
  dismiss: (key: string) => void;
}) {
  const failed = uploads.find((u) => u.error);
  if (!failed) return null;
  return (
    <Note tone="error" dismiss={() => dismiss(failed.key)}>
      Couldn't attach {failed.name}: {failed.error}
    </Note>
  );
}

/**
 * The notes under the box, each a direct child. The composer glides when one comes or goes
 * (frame/composerGlide.ts), so this stays on the page while it's empty.
 */
export function Notices({ children }: { children: ReactNode }) {
  return (
    <div className={styles.notes} data-composer-notices="">
      {children}
    </div>
  );
}

export function Note({
  tone,
  children,
  actions,
  dismiss,
}: {
  tone?: "error" | undefined;
  children: ReactNode;
  /** Buttons after the words. */
  actions?: ReactNode;
  dismiss?: (() => void) | undefined;
}) {
  return (
    <div className={styles.note} data-tone={tone} role={tone === "error" ? "alert" : "status"}>
      <span className={styles.noteText}>{children}</span>
      {actions}
      {dismiss && (
        <button
          type="button"
          className={`${styles.ib} ${styles.sm}`}
          aria-label="Dismiss"
          onClick={dismiss}
        >
          <Icon name="x" size={12} />
        </button>
      )}
    </div>
  );
}
