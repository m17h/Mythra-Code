// Where the user is in the first-run setup (screens.md › First run). The engine keeps it
// (`settings.onboarding`) and starts it once for everyone, new here or upgrading. A move shows at
// once and is saved behind it. Going through it again from Settings or Ctrl+K is this
// window's own business: it starts at the beginning and saves nothing.
import { CallError, type EntityOf, type MythraClient, selectSettings } from "@mythra/client";
import { ONBOARDING_STEPS, type OnboardingState, type OnboardingStep } from "@mythra/protocol";
import { useEffect, useMemo } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { newValue, useValue } from "../data/value.ts";
import { useEngineSettings } from "../settings/data.ts";

/** `setup`: every step, as on the first run. `tour`: only how the app works. */
export type Rerun = { kind: "setup" | "tour"; step: OnboardingStep };

type Move = Pick<OnboardingState, "state" | "step">;

interface Local {
  /** The user's last move in this window, ahead of the engine until it's saved. */
  moved: Move | null;
  rerun: Rerun | null;
}

const local = newValue<Local>({ moved: null, rerun: null });
const set = (next: Partial<Local>) => local.set({ ...local.get(), ...next });
const useLocal = () => useValue(local);

export const openTour = () => set({ rerun: { kind: "tour", step: "tour" } });
export const openSetupAgain = () => set({ rerun: { kind: "setup", step: "welcome" } });

type Saved = EntityOf<"settings">["onboarding"];

/** What the engine saved, as this build knows it; anything else (a newer engine's step) is none. */
function known(saved: Saved): OnboardingState | null {
  if (!saved) return null;
  const { state, step } = saved;
  if (state !== "active" && state !== "later" && state !== "finished") return null;
  const at = ONBOARDING_STEPS.find((s) => s === step);
  return { state, step: at ?? "welcome", returning: saved.returning === true };
}

/** Finished anywhere is finished here. Before that, this window's own last move is the newest. */
function current(saved: Saved, moved: Move | null): OnboardingState | null {
  const engine = known(saved);
  return !engine || engine.state === "finished" ? engine : { ...engine, ...moved };
}

/** One save at a time; moves made meanwhile go out together as the next one. */
const queue: { next: Move | null; busy: boolean } = { next: null, busy: false };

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
  const move = (next: Move) => {
    set({ moved: next });
    queue.next = next;
    void save(client);
  };
  return {
    /** The first run as it stands: null until the engine says, or when it doesn't have one. */
    at,
    rerun,
    /** The user went to it in this window. Otherwise the engine opened it, as the app starts. */
    asked: rerun !== null || moved !== null,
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

/** Set once this window has seen the setup left or finished. */
const SEEN_KEY = "mythra.setup-seen.v1";

function wasSeen(): boolean {
  try {
    return localStorage.getItem(SEEN_KEY) !== null;
  } catch {
    return false;
  }
}

function keepSeen(seen: boolean) {
  try {
    if (seen) localStorage.setItem(SEEN_KEY, "1");
    else localStorage.removeItem(SEEN_KEY);
  } catch {
    // Storage blocked: the app waits for the engine's answer at each start.
  }
}

/**
 * The setup may be about to open and the engine hasn't said yet: nothing of the app shows, so it doesn't
 * flash before the welcome. Only until the setup has been left or finished here. A first connection that
 * fails doesn't end it, since the next one may still bring the welcome: the engine banner lies over it.
 */
export function useHoldingBack(): boolean {
  const fresh = useMemo(() => !wasSeen(), []);
  const settings = useSelector(selectSettings);
  return fresh && !settings;
}

/** Remembers for the next start whether the setup was left or finished. */
export function useKeepSeen() {
  const { moved } = useLocal();
  const settings = useSelector(selectSettings);
  const open = settings ? current(settings.onboarding, moved)?.state === "active" : undefined;
  useEffect(() => {
    if (open !== undefined) keepSeen(!open);
  }, [open]);
}

/** Whether it covers the app, or may be about to, for what must hold still behind it. */
export function useSetupCovers(): boolean {
  const { moved, rerun } = useLocal();
  const saved = useSelector(selectSettings)?.onboarding;
  const hold = useHoldingBack();
  return hold || rerun !== null || current(saved, moved)?.state === "active";
}
