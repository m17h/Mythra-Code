// Where the user is in the first-run setup (screens.md › First run). The engine keeps it
// (`settings.onboarding`) and starts it only for a new data folder, so an upgrade never shows it. A
// move shows at once and is saved behind it. Going through it again from Settings or Ctrl+K is this
// window's own business: it starts at the beginning and saves nothing.
import {
  CallError,
  type EntityOf,
  type MythraClient,
  selectConnection,
  selectSettings,
} from "@mythra/client";
import { ONBOARDING_STEPS, type OnboardingState, type OnboardingStep } from "@mythra/protocol";
import { useMemo, useSyncExternalStore } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { lastLocation } from "../routes/last.ts";
import { useEngineSettings } from "../settings/data.ts";

/** `setup`: every step, as on the first run. `tour`: only how the app works. */
export type Rerun = { kind: "setup" | "tour"; step: OnboardingStep };

interface Local {
  /** The user's last move in this window, ahead of the engine until it's saved. */
  moved: OnboardingState | null;
  rerun: Rerun | null;
}

let local: Local = { moved: null, rerun: null };
const listeners = new Set<() => void>();
function set(next: Partial<Local>) {
  local = { ...local, ...next };
  for (const l of listeners) l();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
const useLocal = () => useSyncExternalStore(subscribe, () => local);

export const openTour = () => set({ rerun: { kind: "tour", step: "tour" } });
export const openSetupAgain = () => set({ rerun: { kind: "setup", step: "welcome" } });

type Saved = EntityOf<"settings">["onboarding"];

/** What the engine saved, as this build knows it; anything else (a newer engine's step) is none. */
function known(saved: Saved): OnboardingState | null {
  if (!saved) return null;
  const { state, step } = saved;
  if (state !== "active" && state !== "later" && state !== "finished") return null;
  const at = ONBOARDING_STEPS.find((s) => s === step);
  return { state, step: at ?? "welcome" };
}

/** Finished anywhere is finished here. Before that, this window's own last move is the newest. */
export function current(saved: Saved, moved: OnboardingState | null): OnboardingState | null {
  const engine = known(saved);
  return !engine || engine.state === "finished" ? engine : (moved ?? engine);
}

/** One save at a time; moves made meanwhile go out together as the next one. */
const queue: { next: OnboardingState | null; busy: boolean } = { next: null, busy: false };

async function save(client: MythraClient) {
  if (queue.busy) return;
  queue.busy = true;
  let rev: number | undefined;
  while (queue.next) {
    const onboarding = queue.next;
    queue.next = null;
    try {
      const opts = rev === undefined ? {} : { expectRev: rev };
      rev = undefined;
      await client.call("settings.update", { patch: { onboarding } }, opts);
    } catch (err) {
      // Another setting was saved in between, so this one wasn't: it goes out on that revision.
      const now = (err as { details?: { current?: unknown } } | null)?.details?.current;
      if (err instanceof CallError && err.code === "REVISION_CONFLICT" && typeof now === "number") {
        queue.next ??= onboarding;
        rev = now;
      }
      // Anything else: this window goes on, and the next move saves where it is.
    }
  }
  queue.busy = false;
}

export function useOnboarding() {
  const client = useClient();
  const { settings } = useEngineSettings();
  const { moved, rerun } = useLocal();
  const at = current(settings?.onboarding, moved);
  const move = (next: OnboardingState) => {
    set({ moved: next });
    queue.next = next;
    void save(client);
  };
  return {
    /** The first run as it stands: null when this user never had one. */
    at,
    rerun,
    /** The step on screen, or null while nothing of this is open. */
    step: rerun?.step ?? (at?.state === "active" ? at.step : null),
    go: (step: OnboardingStep) =>
      rerun ? set({ rerun: { ...rerun, step } }) : move({ state: "active", step }),
    /** Closes it. The first run can be gone back to. */
    leave: () => (rerun ? set({ rerun: null }) : at && move({ state: "later", step: at.step })),
    finish: () => (rerun ? set({ rerun: null }) : at && move({ state: "finished", step: "tour" })),
    resume: () => at && move({ state: "active", step: at.step }),
  };
}

/** Whether it's open, for what must hold still behind it. */
export function useOnboardingOpen(): boolean {
  const { moved, rerun } = useLocal();
  const saved = useSelector(selectSettings)?.onboarding;
  return rerun !== null || current(saved, moved)?.state === "active";
}

/**
 * This window has never been on a thread and the engine hasn't said yet whether it's a first run:
 * the app holds its page back, so New thread doesn't flash before the welcome. A first connection
 * that fails ends the wait, for the engine banner to say so.
 */
export function useHoldingBack(): boolean {
  const fresh = useMemo(() => lastLocation() === null, []);
  const settings = useSelector(selectSettings);
  const { phase, attempt } = useSelector(selectConnection);
  const failed = phase !== "ready" && (phase !== "connecting" || attempt > 0);
  return fresh && !settings && !failed;
}
