import { subscribeEngineClock } from "./clock";
import { tauriEngineHost } from "./host";
import { automationFolderChanged } from "../schedules";
import { normalizedProjectPath } from "../paths";
import type { AppSettings, Project, ScheduleRunSettings } from "../../types";
import type { ThreadWorktreeRecord } from "../worktrees";

/** These read committed engine state, never the visible project's overrides. */
export interface AutomationRegistry {
  getProjects: () => readonly Project[];
  getSettings: () => AppSettings;
  getChatWorkspace?: () => Project | null;
  subscribe?: (listener: () => void) => () => void;
  getThreadProjectPath?: (threadId: string) => string | undefined;
  getThreadWorktree?: (threadId: string) => ThreadWorktreeRecord | undefined;
}

export function sameAutomationPath(path: string | undefined, expected: string): boolean {
  return Boolean(path?.trim() && expected.trim()
    && normalizedProjectPath(path) === normalizedProjectPath(expected));
}

/** Invalid older snapshots must not fall through to the runtime's provider
 * or permission defaults. A blank model still means the provider default. */
export function validAutomationRun(run: ScheduleRunSettings): boolean {
  return Boolean(run && ["openai", "openai_custom", "openrouter", "lmstudio", "claude", "cursor"].includes(run.provider)
    && typeof run.model === "string" && ["read-only", "ask", "full"].includes(run.permission));
}

interface PlanTarget { id: string; enabled: boolean; projectId: string | null; savedProjectPath?: string }

/** Also track removal between ticks, including plans predating saved paths.
 * Saving a different folder or disabling the plan releases the session pin. */
export function createAutomationTargets() {
  const pins = new Map<string, { projectId: string | null; path: string; savedProjectPath?: string; revoked: boolean }>();
  let previous: readonly unknown[] = [];
  function observe(plans: readonly PlanTarget[], projects: readonly Project[], chat?: Project | null) {
    if (previous[0] === plans && previous[1] === projects && previous[2] === chat) return;
    previous = [plans, projects, chat];
    const enabled = new Set<string>();
    const paths = new Map(projects.map((project) => [project.id, project.path]));
    for (const plan of plans) {
      if (!plan.enabled) continue;
      enabled.add(plan.id);
      const path = plan.projectId === null ? chat?.path : paths.get(plan.projectId);
      const pin = pins.get(plan.id);
      if (!pin || pin.projectId !== plan.projectId || pin.savedProjectPath !== plan.savedProjectPath) {
        if (path) pins.set(plan.id, { projectId: plan.projectId, path, savedProjectPath: plan.savedProjectPath, revoked: false });
        else pins.delete(plan.id);
      } else if (!sameAutomationPath(path, pin.path)) {
        pin.revoked = true;
      }
    }
    for (const id of pins.keys()) if (!enabled.has(id)) pins.delete(id);
  }
  function changed(plan: PlanTarget, project: Project) {
    const pin = pins.get(plan.id);
    return !project.path?.trim() || automationFolderChanged(plan.savedProjectPath, project.path) || Boolean(pin && pin.projectId === plan.projectId
      && (pin.revoked || !sameAutomationPath(project.path, pin.path)));
  }
  return { observe, changed };
}

interface AutomationOptions<Inputs> {
  registry?: AutomationRegistry;
  tick: () => void;
  /** Readiness can change between native ticks, particularly during sign-in. */
  readyKey: (inputs: Inputs) => readonly unknown[];
  onChange?: (inputs: Inputs | undefined) => void;
}

/** One service per renderer, with a replaceable attachment to its current
 * ports. Remounts preserve active runs. Only a committed attachment may start
 * new work, and cleanup for a previous attachment cannot stop a replacement. */
export function createAutomationDriver<Inputs extends object>(options: AutomationOptions<Inputs>) {
  let latest: Inputs | undefined;
  let readiness: readonly unknown[] = [];
  let detach: (() => void) | undefined;
  let pending = false;

  function wake() {
    if (!detach || pending) return;
    pending = true;
    // Let a synchronous unmount/remount finish before admitting any work.
    queueMicrotask(() => {
      pending = false;
      if (detach) options.tick();
    });
  }

  function update(next: Inputs) {
    latest = next;
    options.onChange?.(next);
    const key = options.readyKey(next);
    if (key.some((value, index) => !Object.is(value, readiness[index]))) wake();
    readiness = key;
  }

  function start() {
    detach?.();
    const unsubscribe = subscribeEngineClock(wake);
    // A remove/re-add can be batched into a single render. Record the loss
    // of ownership synchronously, before the next dispatch can observe it.
    const stopRegistry = options.registry?.subscribe?.(() => {
      if (latest) update(latest);
    });
    const stop = () => {
      if (detach !== stop) return;
      detach = undefined;
      stopRegistry?.();
      unsubscribe();
      options.onChange?.(undefined);
    };
    detach = stop;
    wake();
    return stop;
  }

  return {
    lifecycle: { update, start, refreshPlans: () => { if (latest && detach) update(latest); } },
    attached: () => Boolean(detach),
    inputs() {
      // An admitted run still needs its output ports during teardown.
      if (!latest) throw new Error("Automation inputs aren't ready.");
      return latest;
    },
  };
}

export type AutomaticTrigger = "prompt" | "interval" | "app-start";

/** The process remembers only an opaque id and due time. A renderer reload
 * can lose a result after dispatch, so never retry an already claimed run. */
export async function claimOccurrence(kind: AutomaticTrigger, id: string, due: number) {
  const ticket = crypto.randomUUID();
  const args = { kind, id, due, ticket };
  const admitted = await tauriEngineHost.invoke<boolean>("claim_automation", args);
  if (!admitted) return null;
  return {
    /** Only before a dispatch, if the plan changed while claiming. */
    releaseUnused: () => tauriEngineHost.invoke<void>("release_automation", args),
  };
}
