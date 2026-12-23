// Mounts the first-run setup over the whole app while it's open (screens.md › First run). It's a
// chunk of its own: someone who finished it never loads it.
import { lazy, Suspense, useRef } from "react";
import { usePresence } from "../ui/presence.ts";
import styles from "./Onboarding.module.css";
import { type Rerun, useHoldingBack, useOnboarding } from "./progress.ts";

const load = () => import("./Onboarding.tsx").then((m) => ({ default: m.Onboarding }));
const Onboarding = lazy(load);

export function OnboardingHost() {
  const flow = useOnboarding();
  const hold = useHoldingBack();
  const { step } = flow;
  const { mounted, state } = usePresence(step !== null, "dur-layer-exit");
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
      <Onboarding flow={flow} state={state} {...last.current} seen={seen} />
    </Suspense>
  );
}
