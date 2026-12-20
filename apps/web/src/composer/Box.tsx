// The composer's box: attached images, the auto-growing field, and the row of controls. It owns the
// field's keys (keyboard.md › Composer) and the ways images come in: paste, drop and the + button.
import { type KeyboardEvent, type ReactNode, type RefObject, useRef, useState } from "react";
import styles from "./Composer.module.css";
import { AttachButton } from "./parts.tsx";
import { filesIn } from "./uploads.ts";

export interface BoxKeys {
  /** Enter: send, or queue while the agent works. */
  enter: () => void;
  /** Ctrl+Enter: with text, steer now; empty, allow the request in front of you. */
  ctrlEnter: (hasText: boolean) => void;
  /** Esc. Return true when it was handled (a sub-agent's first Esc leaves the field). */
  escape?: (() => boolean) | undefined;
}

export function Box({
  fieldRef,
  value,
  onChange,
  placeholder,
  label,
  keys,
  away,
  attachWhy,
  addFiles,
  thumbs,
  recording,
  children,
}: {
  fieldRef?: RefObject<HTMLTextAreaElement | null> | undefined;
  value: string;
  onChange: (text: string) => void;
  placeholder: string;
  label: string;
  keys: BoxKeys;
  /** The engine is away: typing still works and is kept, sending waits. */
  away: boolean;
  /** Why images can't be attached, or undefined when they can. */
  attachWhy: string | undefined;
  addFiles: (files: File[]) => void;
  thumbs: ReactNode;
  /** The microphone is on (dictation): the box says so with a red edge. */
  recording?: boolean | undefined;
  /** The controls after +: chips, spacer, mic, stop, send. */
  children: ReactNode;
}) {
  const input = useRef<HTMLInputElement>(null);
  const [dropping, setDropping] = useState(false);

  function onKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.altKey) {
      event.preventDefault();
      // A held key never answers two requests (keyboard.md): ignore key repeat.
      if (!event.repeat) keys.ctrlEnter(value.trim().length > 0);
      return;
    }
    if (event.key === "Enter" && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      if (!event.repeat) keys.enter();
      return;
    }
    if (event.key === "Escape" && keys.escape?.()) {
      event.preventDefault();
      event.stopPropagation();
    }
  }

  function take(files: File[]) {
    if (!files.length) return false;
    addFiles(files);
    return true;
  }

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a drop target; images also come in by paste and the + button
    <div
      className={styles.box}
      data-away={away || undefined}
      data-drop={dropping || undefined}
      data-recording={recording || undefined}
      onDragOver={(event) => {
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = attachWhy ? "none" : "copy";
        setDropping(!attachWhy);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setDropping(false);
      }}
      onDrop={(event) => {
        setDropping(false);
        if (!event.dataTransfer.types.includes("Files")) return;
        event.preventDefault();
        take(filesIn(event.dataTransfer.files));
      }}
    >
      {thumbs}
      <textarea
        ref={fieldRef}
        className={styles.field}
        rows={1}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={onKeyDown}
        onPaste={(event) => {
          if (take(filesIn(event.clipboardData.files))) event.preventDefault();
        }}
      />
      <div className={styles.row}>
        <AttachButton why={attachWhy} pick={() => input.current?.click()} />
        <input
          ref={input}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          multiple
          hidden
          tabIndex={-1}
          onChange={(event) => {
            take(filesIn(event.target.files));
            event.target.value = "";
          }}
        />
        {children}
      </div>
    </div>
  );
}
