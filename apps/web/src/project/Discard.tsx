// Unsaved edits to an instruction file are never dropped without asking: not by Cancel, not by showing
// another file, and not by leaving the page (every step, section and close is a navigation).
import { useBlocker } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { Button } from "../ui/Button.tsx";
import { Dialog } from "../ui/Dialog.tsx";

export function DiscardDialog({
  open,
  label,
  onKeep,
  onDiscard,
}: {
  open: boolean;
  label: string;
  onKeep: () => void;
  onDiscard: () => void;
}) {
  return (
    <Dialog
      open={open}
      onClose={onKeep}
      alert
      title="Discard your edits?"
      description={`Your changes to ${label} aren't saved. The file stays as it is on disk.`}
      actions={
        <>
          <Button data-autofocus="" onClick={onKeep}>
            Keep editing
          </Button>
          <Button negative onClick={onDiscard}>
            Discard
          </Button>
        </>
      }
    />
  );
}

/** Holds a navigation while there are unsaved edits, until the user says to stay or leave. */
export function useUnsavedGuard(dirty: boolean) {
  const b = useBlocker({
    shouldBlockFn: () => true,
    disabled: !dirty,
    enableBeforeUnload: false,
    withResolver: true,
  });
  return {
    blocked: b.status === "blocked",
    stay: () => b.reset?.(),
    leave: () => b.proceed?.(),
  };
}

/** Which file is shown, asking first when the one on screen has unsaved edits. */
export function useFileSwitch(labelOf: (path: string) => string) {
  const [path, setPath] = useState<string>();
  const [wanted, setWanted] = useState<string>();
  const dirty = useRef(false);
  return {
    path,
    show: (next: string, current: string | undefined) => {
      if (next === current) return;
      if (dirty.current) setWanted(next);
      else setPath(next);
    },
    onDirty: (d: boolean) => {
      dirty.current = d;
    },
    dialog: (current: string | undefined) => (
      <DiscardDialog
        open={wanted !== undefined}
        label={current ? labelOf(current) : "this file"}
        onKeep={() => setWanted(undefined)}
        onDiscard={() => {
          setPath(wanted);
          setWanted(undefined);
        }}
      />
    ),
  };
}
