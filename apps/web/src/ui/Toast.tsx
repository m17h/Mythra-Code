import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
} from "react";
import { Button, IconButton } from "./Button.tsx";
import { usePresence } from "./presence.ts";
import styles from "./Toast.module.css";

/**
 * A toast only confirms an action you just took whose result isn't otherwise visible ("Archived ·
 * Undo"). Never engine state, never what needs you, never an error that needs action
 * (primitives.md › Toasts). One at a time: a new toast replaces the old. Stays 4 s, paused while
 * hovered or focused; Esc dismisses it while focused. Polite status.
 */
export interface ToastInput {
  text: string;
  action?: { label: string; run: () => void };
}

interface Shown extends ToastInput {
  id: number;
}

const STAY_MS = 4000;
const ToastContext = createContext<(t: ToastInput) => void>(() => {});
const ShownContext = createContext<{ shown: Shown | null; dismiss: () => void }>({
  shown: null,
  dismiss: () => {},
});

export function ToastProvider({ children }: { children: ReactNode }) {
  const [shown, setShown] = useState<Shown | null>(null);
  const next = useRef(0);
  const show = useCallback((t: ToastInput) => setShown({ ...t, id: ++next.current }), []);
  const dismiss = useCallback(() => setShown(null), []);
  return (
    <ToastContext value={show}>
      <ShownContext value={{ shown, dismiss }}>{children}</ShownContext>
    </ToastContext>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

/** Where toasts appear: the frame puts this in the main area's bottom-right corner. */
export function ToastRegion() {
  const { shown, dismiss } = useContext(ShownContext);
  const [last, setLast] = useState<Shown | null>(shown);
  if (shown && shown !== last) setLast(shown);
  const { mounted, state } = usePresence(shown !== null);
  const paused = useRef(false);
  const timer = useRef(0);

  const arm = useCallback(() => {
    window.clearTimeout(timer.current);
    if (!paused.current) timer.current = window.setTimeout(dismiss, STAY_MS);
  }, [dismiss]);

  useEffect(() => {
    // A toast dismissed under the pointer never hears it leave, so its pause would hold the next one.
    paused.current = false;
    if (shown) arm();
    return () => window.clearTimeout(timer.current);
  }, [shown, arm]);

  const hold = (on: boolean) => {
    paused.current = on;
    if (on) window.clearTimeout(timer.current);
    else arm();
  };

  return (
    <div className={styles.region} role="status" aria-live="polite">
      {mounted && last && (
        // biome-ignore lint/a11y/noStaticElementInteractions: pausing on hover is not an interaction
        <div
          key={last.id}
          className={styles.toast}
          data-state={state}
          onPointerEnter={() => hold(true)}
          onPointerLeave={() => hold(false)}
          onFocus={() => hold(true)}
          onBlur={() => hold(false)}
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              dismiss();
            }
          }}
        >
          <span className={styles.text}>{last.text}</span>
          {last.action && (
            <Button
              variant="ghost"
              size="sm"
              onClick={() => {
                last.action?.run();
                dismiss();
              }}
            >
              {last.action.label}
            </Button>
          )}
          <IconButton icon="x" label="Dismiss" size="sm" onClick={dismiss} />
        </div>
      )}
    </div>
  );
}
