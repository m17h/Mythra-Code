// Mounts the first-run setup over the whole app while it's open (screens.md › First run). It's a
// chunk of its own: someone who finished it never loads it.
import { lazy, Suspense, useEffect, useLayoutEffect, useRef } from "react";
import { useFrame } from "../frame/state.tsx";
import { usePresence } from "../ui/presence.ts";
import { stopEntering } from "./enter.ts";
import styles from "./Onboarding.module.css";
import { type Rerun, useHoldingBack, useOnboarding } from "./progress.ts";

const load = () => import("./Onboarding.tsx").then((m) => ({ default: m.Onboarding }));
const Onboarding = lazy(load);

export function OnboardingHost() {
  const flow = useOnboarding();
  const hold = useHoldingBack();
  const { step } = flow;
  // Set as the setup is left for the app: where the app goes meanwhile (enter.ts). Closing it any other
  // way (a tour opened from Settings, another window finishing it) only fades.
  const into = useRef<Promise<unknown> | null>(null);
  const open = step !== null;
  if (open) into.current = null;
  // Long enough to stand in for a page that's still loading.
  const { mounted, state } = usePresence(open, into.current ? "dur-5" : "dur-layer-exit");
  const { sidebar } = useFrame().layout;
  useLayoutEffect(() => {
    if (open) stopEntering();
  }, [open]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the sidebar opens or closes
  useEffect(() => stopEntering, [sidebar]);
  // While it fades out it keeps showing what it closed on.
  const last = useRef<{ step: Rerun["step"]; kind: Rerun["kind"] | "first" } | null>(null);
  if (step) last.current = { step, kind: flow.rerun?.kind ?? "first" };

  // The scene can't be skipped, so it isn't played again to someone who left the first run after it
  // and comes back to it. Opening the setup again plays it anew.
  const seen = useRef(false);

  if (hold) return <div className={styles.hold} />;
  if (!mounted || !last.current) return null;
  return (
    <Suspense fallback={<div className={styles.hold} />}>
      <Onboarding flow={flow} state={state} {...last.current} seen={seen} into={into} />
    </Suspense>
  );
}
