import {
  endChildAgentSession,
  revokeChildAgentRootRegistration,
  startChildAgentSession,
  type ChildAgentBridgeLaunch,
  type ProjectBridgeContext,
  type RecoveredChildAgent,
} from "./agentBridge";
import {
  automaticChildAgentSettings,
  crewConcurrency,
  crewSlotsForCapture,
  conversationCrewOwner,
  sanitizeSubagentCrewMode,
  childAgentPolicyFor,
  childAgentSessionOptions,
  crewSafeConcurrency,
  readyChildAgentTargets,
  childAgentPolicyForThread,
  childAgentSlotActivationId,
  isChildActive,
  modelGuidanceForTargets,
  sanitizeSubagentModelGuidance,
  subagentModelGuidanceKey,
  type ChildAgentLink,
  type ChildAgentPolicy,
  type ChildAgentReadiness,
  type SubagentModelHint,
  childAgentCrewPolicyKey,
  heldChildAgentSlotHolders,
  reservedAutomaticSlotIds,
  heldChildAgentSlots,
} from "./childAgents";
import type { AppSettings, PermissionMode, Provider, SubagentModelGuidance } from "../types";
import { useTaskStore } from "./taskStore";

/**
 * Owns the lifetime of a root thread's delegation bridge.
 *
 * Two rules, and they pull in different directions on purpose:
 *
 * - *Destinations are turn-boundary atomic.* The approved set is reused while
 *   work is active. A direct user edit is staged while idle and promoted only
 *   when the next prompt starts, so no running plan can be re-pointed midway.
 *   Providers that spawn a fresh process per turn (Claude, Cursor) therefore
 *   receive one internally consistent launch descriptor for each turn.
 * - *The switch is live.* Whether that frozen roster is reachable at all
 *   follows the current sub-agent settings on every turn. A user who enables
 *   sub-agents several messages into a conversation gets them on the very next
 *   run, and a user who switches them off loses them just as promptly — the
 *   backend session is torn down rather than merely left unmentioned, because
 *   a provider whose runtime thread outlives a turn still has the bridge
 *   registered as an MCP server.
 */

/** Launch descriptors for sessions registered during this app session. */
const launches = new Map<string, ChildAgentBridgeLaunch>();
/** Immediate policy view for bridge requests that race React persistence. */
const activePolicies = new Map<string, ChildAgentPolicy>();
/** Security context belongs to the launch, not the frozen delegation roster. */
const launchContexts = new Map<string, string>();
/** Registered read authority outlives a descriptor invalidated for the next turn. */
const terminalScopes = new Map<string, string>();
/**
 * Sessions whose root registration may start the project's Run command: the
 * "Let models run your project and checks" setting in a root project
 * conversation. Updated with `terminalScopes`, and read only alongside it.
 */
const projectRunSessions = new Set<string>();
/** Children receive language tools without persisting a delegation policy. */
const childProjectSessions = new Map<string, string>();
/** Start/end must reach Rust in order: stale cleanup cannot revoke a newer token. */
const sessionOperations = new Map<string, Promise<void>>();
const sessionRegistrations = new Map<string, object>();
const sessionLifetimes = new Map<string, object>();
/** Only pending child ensures are retained; ownership starts before async hashing. */
const pendingChildRegistrations = new Map<string, object>();
const pendingThreadReleases = new Map<string, Promise<void>>();
/**
 * Saved reusable model notes. Read from here rather than a turn's settings so
 * queued and background prompts see the current saved notes, not a draft or
 * the settings their context happened to capture.
 */
let savedModelGuidance: SubagentModelGuidance[] = [];
let savedModelGuidanceSource: unknown;
/** Default and suggested models per provider, from the app's live catalogs. */
let savedModelHints: Partial<Record<Provider, SubagentModelHint>> = {};

/**
 * Who a root registration belongs to. A real prompt owns the policy its turn
 * captured; an attach (thread selection) only ever borrows a registration.
 */
interface RegistrationOwner {
  policy: ChildAgentPolicy;
  prompt: boolean;
}
/**
 * A root registration still waiting on its native start. Equivalent starts
 * share it, and an attach adopts a real prompt's start instead of replacing
 * it; only another prompt, Stop, or revocation may supersede a prompt.
 */
interface PendingRegistration {
  registration: object;
  /** Everything the native start receives, for exact-match sharing. */
  request: string;
  /** Execution context plus spawn capability; an attach adopts only a match. */
  authority: string;
  /** A prompt joining an identical start becomes its owner. */
  owner: RegistrationOwner;
  launch: Promise<ChildAgentBridgeLaunch>;
}
const pendingRegistrations = new Map<string, PendingRegistration>();
/**
 * What the latest successful root registration committed, together with its
 * launch: the notes it carries and the policy of the real prompt behind it.
 * Durable storage only catches up after that prompt's turn starts, so an
 * attach builds on `promptPolicy` instead of republishing a replaced roster.
 */
interface CommittedRegistration {
  guidance: { crew: string; guidance: SubagentModelGuidance[] } | null;
  promptPolicy?: ChildAgentPolicy;
}
const committedRegistrations = new Map<string, CommittedRegistration>();
/** Admitted root Stops still queued; later ensures wait instead of racing them. */
const stopBarriers = new Map<string, Promise<void>>();

/**
 * An attach whose current authority differs from a prompt's in-flight start
 * waits for that start to settle, then is evaluated again from scratch, so
 * the normal switch, context and revocation rules apply to the result.
 */
class AttachDeferred extends Error {}
const MAX_ATTACH_ATTEMPTS = 3;
const deferAttach = (): never => {
  throw new AttachDeferred("This project bridge registration was cancelled.");
};

/**
 * Resolve a registration an attach adopted. If a real prompt with an allowed
 * authority supersedes it, follow that prompt's start rather than failing.
 */
function adoptRegistration(sessionId: string, pending: PendingRegistration, allowed: string[]): Promise<{ launch: ChildAgentBridgeLaunch; owner: RegistrationOwner }> {
  return pending.launch.then((launch) => ({ launch, owner: pending.owner }), (reason: unknown) => {
    const successor = pendingRegistrations.get(sessionId);
    if (!successor || successor === pending || !successor.owner.prompt
      || sessionRegistrations.get(sessionId) !== successor.registration) throw reason;
    if (allowed.includes(successor.authority)) return adoptRegistration(sessionId, successor, allowed);
    return successor.launch.then(deferAttach, deferAttach);
  });
}

/** A real prompt's start still in flight for this thread, if any. */
function promptRegistrationForThread(threadId: string, sessionId: string | undefined): [string, PendingRegistration] | undefined {
  return [...pendingRegistrations.entries()].find(([id, pending]) => pending.owner.prompt
    && (id === sessionId || pending.owner.policy.rootThreadId === threadId)
    && sessionRegistrations.get(id) === pending.registration);
}

/**
 * The base an attach must start from. The committed prompt policy wins over a
 * durable record that has not caught up yet; a staged edit approved after
 * that prompt captured its roster is newer and stays staged.
 */
function attachBasePolicy(stored: ChildAgentPolicy | undefined, threadId: string | undefined): ChildAgentPolicy | undefined {
  const committed = stored
    ? committedRegistrations.get(stored.sessionId)?.promptPolicy
    : threadId ? [...committedRegistrations.values()].find((entry) => entry.promptPolicy?.rootThreadId === threadId)?.promptPolicy : undefined;
  if (!committed) return stored;
  const staged = stored?.pendingRecapture && stored.pendingRecapture.approvedAt > committed.capturedAt
    ? stored.pendingRecapture
    : undefined;
  return { ...committed, rootThreadId: stored?.rootThreadId || committed.rootThreadId, pendingRecapture: staged };
}

/** Publish the saved notes; the next real parent turn picks them up. */
export function setSavedSubagentModelGuidance(entries: unknown): void {
  // Called on every app render; saved settings keep a stable array identity.
  if (entries === savedModelGuidanceSource) return;
  savedModelGuidanceSource = entries;
  savedModelGuidance = sanitizeSubagentModelGuidance(entries);
}

/**
 * Publish what the app knows about each provider's models. The automatic crew
 * a real prompt captures lists them in the spawn tool; a running turn keeps
 * the list it was registered with.
 */
export function setSubagentModelHints(hints: Partial<Record<Provider, SubagentModelHint>>): void {
  savedModelHints = hints;
}

function queueSessionOperation<T>(sessionId: string, operation: () => Promise<T>): Promise<T> {
  const previous = sessionOperations.get(sessionId);
  const result = previous ? previous.then(operation, operation) : operation();
  const settled = result.then(() => undefined, () => undefined);
  sessionOperations.set(sessionId, settled);
  void settled.then(() => {
    if (sessionOperations.get(sessionId) === settled) sessionOperations.delete(sessionId);
  });
  return result;
}

/** Bind the first-turn language bridge once app-server returns its child ID. */
export function registerChildProjectLaunch(threadId: string, sessionId: string, launch: ChildAgentBridgeLaunch, context: ProjectBridgeContext): void {
  childProjectSessions.set(threadId, sessionId);
  launches.set(sessionId, launch);
  launchContexts.set(sessionId, JSON.stringify({ ...context, collaborationV2: false }));
  terminalScopes.delete(sessionId);
}

async function childProjectSessionId(threadId: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(threadId));
  // Stable across renderer reloads so re-registration rotates a child's old
  // token instead of leaving a previous permission policy reachable.
  return `language-child-${Array.from(new Uint8Array(digest).slice(0, 16), (byte) => byte.toString(16).padStart(2, "0")).join("")}`;
}

/**
 * The child conversation a child bridge session belongs to. Session ids are
 * authenticated by the backend token, so this maps a request to exactly one
 * registered child; links persisted before a reload supply the fallback.
 */
export function childThreadForBridgeSession(sessionId: string, links: Record<string, ChildAgentLink>): string | undefined {
  for (const [threadId, childSession] of childProjectSessions) {
    if (childSession === sessionId) return threadId;
  }
  return Object.values(links).find((link) => link.languageSessionId === sessionId)?.childThreadId;
}

/** Test seam and reload guard: drop every cached descriptor. */
export function resetChildAgentLaunches(): void {
  launches.clear();
  activePolicies.clear();
  launchContexts.clear();
  terminalScopes.clear();
  projectRunSessions.clear();
  childProjectSessions.clear();
  sessionRegistrations.clear();
  sessionLifetimes.clear();
  pendingChildRegistrations.clear();
  pendingRegistrations.clear();
  committedRegistrations.clear();
  stopBarriers.clear();
}

/** Queue a fresh launch for the next root turn without revoking the bridge
 * that the currently-running parent still needs to collect its children. */
export function invalidateChildAgentLaunch(sessionId: string): void {
  launches.delete(sessionId);
}

/** Capture Stop's registration when this renderer has its launch descriptor. */
export function childAgentRegistrationForSession(sessionId: string): string | undefined {
  return launches.get(sessionId)?.registrationId;
}

/**
 * Serialize Stop with native starts/ends. Invalidate immediately and again
 * after an older pending start settles, so no revoked descriptor is cached.
 * Reject a Stop that was already stale at entry. Once admitted, its native
 * revocation must run: a newer run can fail before registering a replacement.
 * Later starts queue behind it; a captured registration protects replacements
 * that were already registered before this Stop reached the queue.
 */
export function revokeRootChildAgentRegistration(sessionId: string, registrationId: string | undefined, stillCurrent: () => boolean): Promise<boolean> {
  const invalidateCaptured = () => {
    const cached = launches.get(sessionId);
    if (registrationId === undefined || cached?.registrationId === registrationId) {
      launches.delete(sessionId);
      terminalScopes.delete(sessionId);
      // The stopped turn's roster is no longer a live prompt registration, so
      // attaches fall back to durable storage, keeping unsent staged edits.
      const committed = committedRegistrations.get(sessionId);
      if (committed?.promptPolicy) committedRegistrations.set(sessionId, { guidance: committed.guidance });
    }
  };
  if (!stillCurrent()) return Promise.resolve(false);
  invalidateCaptured();
  // Without a descriptor this Stop targets the start still in flight: it
  // completes in queue order and is then revoked, so nothing may adopt it.
  if (registrationId === undefined) pendingRegistrations.delete(sessionId);
  const revoked = queueSessionOperation(sessionId, async () => {
    invalidateCaptured();
    return revokeChildAgentRootRegistration(sessionId, registrationId);
  });
  const barrier = revoked.then(() => undefined, () => undefined);
  stopBarriers.set(sessionId, barrier);
  void barrier.then(() => {
    if (stopBarriers.get(sessionId) === barrier) stopBarriers.delete(sessionId);
  });
  return revoked;
}

export function cacheChildAgentPolicy(policy: ChildAgentPolicy): void {
  activePolicies.set(policy.sessionId, policy);
}

export function childAgentPolicyForSession(
  policies: Record<string, ChildAgentPolicy>,
  sessionId: string,
): ChildAgentPolicy | undefined {
  return activePolicies.get(sessionId) ?? policies[sessionId];
}

/** Only a currently registered root bridge may inspect its captured terminal. */
export function projectTerminalScopeForSession(sessionId: string): string | undefined {
  return terminalScopes.get(sessionId);
}

/**
 * True when this session's current root registration may start the project's
 * Run command: the "Let models run your project and checks" setting in a root
 * project conversation, under either sub-agent engine.
 */
export function projectControlToolsForSession(sessionId: string): boolean {
  return terminalScopes.has(sessionId) && projectRunSessions.has(sessionId);
}

export interface ChildAgentBridgeInput {
  /** The thread this turn belongs to; absent for a brand-new conversation. */
  threadId?: string;
  policies: Record<string, ChildAgentPolicy>;
  links: Record<string, ChildAgentLink>;
  /** Includes provider-native ownership, which is stored separately from bridge links. */
  isChildThread?: boolean;
  settings: Pick<AppSettings, "childAgents" | "subagentsEnabled" | "subagentMax" | "subagentEngine" | "managedSubagentV2" | "subagentCrewMode">
    // The conversation's crew choice, resolved with `childAgents`: in "My
    // crews" mode it names the crew whose members capture owns.
    & Partial<Pick<AppSettings, "childAgentPresets" | "defaultCrewId" | "subagentCrewId" | "subagentCrewEdit">>;
  permission: PermissionMode;
  /** Current provider guides tool routing without changing authority. */
  provider?: Provider;
  reasoningEffort: ChildAgentPolicy["reasoningEffort"];
  serviceTier: string | null;
  readiness: ChildAgentReadiness;
  /** Saved projects keep project controls even while delegation is off. */
  settingsProposalsEnabled?: boolean;
  /** Only an actual prompt may consume a thread-local staged crew edit. */
  promoteStagedEdits?: boolean;
  /**
   * Whether this prompt may move the thread onto the current automatic crew.
   * False for an automatic parent continuation, which keeps the policy its
   * parent run was authorized with. Omitted means true.
   */
  recaptureCrew?: boolean;
  newSessionId?: () => string;
  /** Trusted execution folder selected by the app, never by a model tool. */
  projectPath?: string;
  /**
   * Offer the custom-theme tools to this root conversation, even a plain chat
   * with no project and delegation off. Callers pass
   * `settings.customThemeTools !== false` for interactive root turns and
   * false for child runs, workflows and scheduled runs (nobody is watching
   * to undo). Ignored for child threads. Omitted means false.
   */
  themeToolsEnabled?: boolean;
  /**
   * Offer the project control tools (Run, Checks, worktree, Git status) to a
   * root project conversation. Callers pass
   * `settings.projectControlTools !== false` for interactive local root turns
   * and false elsewhere. Ignored without a project, for child threads and
   * with native delegation. Omitted means false.
   */
  appToolsEnabled?: boolean;
}

export interface ChildAgentBridgeResult {
  policy: ChildAgentPolicy;
  launch: ChildAgentBridgeLaunch;
  /** True when this call captured the policy, so the caller must persist it. */
  captured: boolean;
  /** The roster stayed frozen, but a live execution setting changed. */
  policyUpdated?: boolean;
  /**
   * Set when `captured` moved an established session onto a new crew or
   * limit: the durable policy it replaced. That session's accounting holds
   * its live and unfinished children, so a capture that is never used must
   * restore this policy, never end the session. See
   * {@link releaseUnusedChildAgentBridge}.
   */
  replaces?: ChildAgentPolicy;
}

/**
 * Resolve the bridge a turn should start with, or null when this thread must
 * not be able to delegate across providers. Child projects may receive a
 * language-only bridge; their session can never expose delegation tools.
 */
export async function ensureChildAgentBridge(
  input: ChildAgentBridgeInput,
): Promise<ChildAgentBridgeResult | null> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await ensureChildAgentBridgeOnce(input);
    } catch (reason) {
      if (!(reason instanceof AttachDeferred)) throw reason;
      // Only attaches defer, and only after a prompt's start settled. Bound
      // the loop in case prompts keep arriving with a different authority.
      if (attempt >= MAX_ATTACH_ATTEMPTS) throw new Error("This project bridge registration was cancelled.");
    }
  }
}

async function ensureChildAgentBridgeOnce(
  input: ChildAgentBridgeInput,
): Promise<ChildAgentBridgeResult | null> {
  const childThread = Boolean(input.isChildThread || (input.threadId && input.links[input.threadId]));
  // Only a Mythra Code-owned child has a parent mailbox. Provider-native
  // children keep their language-only bridge exactly as before.
  const managedChild = Boolean(input.threadId && input.links[input.threadId]);
  const childConversations = Boolean(input.threadId && input.links[input.threadId]?.signoff === "required");
  // App-appearance scope: never for children, independent of project/crew.
  const themeTools = input.themeToolsEnabled === true && !childThread;
  // Project control scope: root project conversations only. Native workers
  // inherit the root registration, so it is never offered alongside them.
  const appTools = input.appToolsEnabled === true && !childThread && Boolean(input.projectPath)
    && !(!managedChild && input.settings.subagentEngine === "native");
  // Starting the saved Run command follows the setting alone: the native
  // engine keeps `set_project_run_command` without the other project tools.
  const projectRun = input.appToolsEnabled === true && !childThread && Boolean(input.projectPath);
  const projectContext: ProjectBridgeContext = {
    ...(input.projectPath ? { projectPath: input.projectPath } : {}),
    permission: input.permission,
    ...(input.provider ? { provider: input.provider } : {}),
    ...(childThread ? { childThread: true } : {}),
    ...(managedChild ? { parentMessaging: childConversations } : {}),
    // Opening a managed child can inherit the project's native engine setting,
    // but its ownership still grants only its own parent mailbox. Native
    // children remain language-only and never acquire this managed authority.
    ...(!managedChild && input.settings.subagentEngine === "native" ? { nativeDelegation: true } : {}),
    // Part of the context identity, so toggling the switch rotates the bridge.
    ...(themeTools ? { themeTools: true } : {}),
    ...(appTools ? { appTools: true } : {}),
  };
  // Only a real prompt re-reads the saved notes. The roster stays frozen;
  // just the advice shown for it follows the user's current preferences.
  // Resolved once per call, so lookup and registration agree on the notes.
  const resolvedGuidance = new Map<string, { crew: string; guidance: SubagentModelGuidance[] }>();
  const guidanceFor = (policy: ChildAgentPolicy): { crew: string; guidance: SubagentModelGuidance[] } | null => {
    if (childThread || input.settings.subagentEngine === "native") return null;
    const targets = policy.targets.filter((target) => target.enabled);
    if (!targets.length) return null;
    const crew = JSON.stringify(targets.map(subagentModelGuidanceKey));
    const memo = `${policy.sessionId}\u0000${crew}`;
    const resolved = resolvedGuidance.get(memo);
    if (resolved) return resolved;
    // Attaches keep the notes their bridge is registered with, so navigation
    // never rotates a bridge; an unregistered crew starts from saved notes.
    const registered = committedRegistrations.get(policy.sessionId)?.guidance;
    const next = !input.promoteStagedEdits && registered?.crew === crew
      ? registered
      : { crew, guidance: modelGuidanceForTargets(savedModelGuidance, targets) };
    resolvedGuidance.set(memo, next);
    return next;
  };
  // Notes are part of the registered tool description, so changed notes need
  // a new registration exactly like a changed execution context.
  const contextIdentityFor = (policy: ChildAgentPolicy, guidance = guidanceFor(policy)?.guidance ?? []) => JSON.stringify({
    ...projectContext,
    // App-side only: toggling the setting re-registers, even where no tool changes.
    ...(projectRun ? { projectRun: true } : {}),
    collaborationV2: policy.collaborationV2 === true,
    ...(guidance.length ? { modelGuidance: guidance } : {}),
  });
  // Authority of a start: execution context (permission, provider, project,
  // native engine) plus spawn capability.
  const authorityOf = (delegation: boolean) => JSON.stringify({ ...projectContext, delegation });
  // The one rule for an attach borrowing a prompt's start: the exact same
  // context, and never more spawn capability than the attach itself asks for.
  // A start without delegation (for example a prompt that consumed an empty
  // staged roster) is a safe borrow for an attach that would delegate.
  const allowedAuthorities = (delegation: boolean) => delegation ? [authorityOf(false), authorityOf(true)] : [authorityOf(false)];
  // Wait out an incompatible prompt start, then retry the whole ensure. Undo
  // only this attach's own immediate cache write, as a borrowed result would.
  const deferToPrompt = async (pending: PendingRegistration, own?: ChildAgentPolicy): Promise<never> => {
    await pending.launch.catch(() => undefined);
    if (own && activePolicies.get(own.sessionId) === own) cacheChildAgentPolicy(pending.owner.policy);
    return deferAttach();
  };
  let invocationCurrent = () => true;
  let lifetime: object | undefined;
  // Synchronous on purpose: a root caller must decide on the descriptor in the
  // same run that read it, before a concurrent prompt can invalidate it.
  const cachedLaunch = (policy: ChildAgentPolicy): ChildAgentBridgeLaunch | undefined => {
    const sessionId = policy.sessionId;
    const contextIdentity = contextIdentityFor(policy);
    lifetime = sessionLifetimes.get(sessionId) ?? {};
    sessionLifetimes.set(sessionId, lifetime);
    if (launchContexts.has(sessionId) && launchContexts.get(sessionId) !== contextIdentity) {
      // session_start rotates the old token while retaining live child
      // accounting. Ending it here would drop reserved/concurrent children.
      launches.delete(sessionId);
      launchContexts.delete(sessionId);
      terminalScopes.delete(sessionId);
    }
    const launch = launches.get(sessionId);
    // A descriptor whose theme tools disagree with the current switch is
    // never reused; the context identity above normally catches this first.
    if (launch && (launch.toolNames.includes("create_custom_theme") !== themeTools
      || launch.toolNames.includes("read_project_run") !== appTools)) {
      launches.delete(sessionId);
      launchContexts.delete(sessionId);
      return undefined;
    }
    return launch;
  };
  const assertLifetime = (sessionId: string) => {
    if (!lifetime || sessionLifetimes.get(sessionId) !== lifetime) {
      throw new Error("This project bridge registration was cancelled.");
    }
  };
  const startSession = async (policy: ChildAgentPolicy, known: string[], finished: string[] = []): Promise<{ launch: ChildAgentBridgeLaunch; owner: RegistrationOwner }> => {
    assertLifetime(policy.sessionId);
    const sessionId = policy.sessionId;
    const resolved = guidanceFor(policy);
    const guidance = resolved?.guidance ?? [];
    const promoting = input.promoteStagedEdits === true;
    const authority = authorityOf(policy.targets.length > 0);
    const allowed = allowedAuthorities(policy.targets.length > 0);
    // A fresh native runtime has no slot ledger. Restore exact identities from
    // durable links rather than assigning old children to today's roster. A
    // pending activation or live renderer task overrides an older terminal
    // marker; missing terminal evidence remains occupied after a reload.
    const statuses = useTaskStore.getState().statuses;
    const recoveredChildren: RecoveredChildAgent[] = Object.values(input.links)
      .filter((link) => policy.rootThreadId && link.rootThreadId === policy.rootThreadId)
      .map((link) => {
        // A user turn can outlive a retired parent activation. Recover its
        // own durable identity so late cleanup of the parent's token cannot
        // free the user's newer work, and its own completion can release it.
        const activationId = childAgentSlotActivationId(link);
        return {
          childId: link.childThreadId,
          targetId: link.targetId,
          provider: link.provider,
          model: link.model,
          active: link.activationPending === true || isChildActive(statuses[link.childThreadId] ?? "idle") || !link.terminalStatus,
          ...(activationId ? { activationId } : {}),
          ...(link.retiringActivationIds?.length ? { retiringActivationIds: link.retiringActivationIds } : {}),
          ...(link.uncertainActivationIds?.length ? { uncertainActivationIds: link.uncertainActivationIds } : {}),
        };
      });
    const knownChildren = [...new Set([...known, ...recoveredChildren.map((child) => child.childId)])];
    // A completed current revision cannot finish an older dispatched request
    // whose outcome is still unknown. Native recovery retains these owners
    // separately so cleaning either generation never frees the other.
    const activeChildren = new Set(recoveredChildren
      .filter((child) => child.active || child.uncertainActivationIds?.length)
      .map((child) => child.childId));
    const finishedChildren = [...new Set([
      ...finished,
      ...recoveredChildren.filter((child) => !child.active && !child.uncertainActivationIds?.length).map((child) => child.childId),
    ])].filter((childId) => !activeChildren.has(childId));
    // Everything the native start receives. Child sessions keep their own
    // per-invocation cancellation and are never shared.
    const request = childThread ? undefined : JSON.stringify({
      context: contextIdentityFor(policy, guidance),
      options: childAgentSessionOptions(policy, knownChildren),
      finished: finishedChildren,
      recoveredChildren,
      permission: policy.permission,
    });
    const inFlight = request ? pendingRegistrations.get(sessionId) : undefined;
    if (inFlight && sessionRegistrations.get(sessionId) === inFlight.registration) {
      if (inFlight.request === request || (inFlight.owner.prompt && !promoting && allowed.includes(inFlight.authority))) {
        // An attach borrows a compatible start. A prompt joining an identical
        // start owns it, so its policy is the one committed and handed out.
        if (!promoting) return adoptRegistration(sessionId, inFlight, allowed);
        const owner = { policy, prompt: true };
        inFlight.owner = owner;
        return { launch: await inFlight.launch, owner };
      }
      // An attach never cancels a prompt's start, even when it disagrees.
      if (inFlight.owner.prompt && !promoting) return deferToPrompt(inFlight, policy);
    }
    const registration = {};
    sessionRegistrations.set(sessionId, registration);
    let entry: PendingRegistration | undefined;
    const started = queueSessionOperation(sessionId, async () => {
      const current = () => invocationCurrent() && sessionRegistrations.get(sessionId) === registration;
      if (!current()) throw new Error("This project bridge registration was cancelled.");
      // Recovery is needed even for a temporarily proposal-only registration:
      // turning delegation back on must not forget children already running.
      const launch = await startChildAgentSession(
        policy, knownChildren, finishedChildren,
        input.projectPath || projectContext.childThread || themeTools ? projectContext : undefined,
        guidance, recoveredChildren,
      );
      if (!current()) {
        // This operation still owns the native session until the next queued
        // start/end. Retire it here, before a newer registration can reach Rust.
        await endChildAgentSession(sessionId).catch(() => undefined);
        throw new Error("This project bridge registration was cancelled.");
      }
      launches.set(sessionId, launch);
      launchContexts.set(sessionId, contextIdentityFor(policy, guidance));
      // Commit notes and owning prompt policy atomically with the launch. A
      // proposal-only or attach start keeps the last prompt's roster.
      const owner = entry?.owner ?? { policy, prompt: promoting };
      const promptPolicy = owner.prompt && owner.policy.targets.length
        ? owner.policy
        : committedRegistrations.get(sessionId)?.promptPolicy;
      committedRegistrations.set(sessionId, { guidance: resolved, ...(promptPolicy ? { promptPolicy } : {}) });
      if (!projectContext.childThread && projectContext.projectPath?.trim()
        && launch.toolNames.includes("read_project_terminal")) {
        terminalScopes.set(sessionId, projectContext.projectPath);
      } else terminalScopes.delete(sessionId);
      if (projectRun) projectRunSessions.add(sessionId);
      else projectRunSessions.delete(sessionId);
      return launch;
    });
    if (!request) return { launch: await started, owner: { policy, prompt: promoting } };
    const pending: PendingRegistration = { registration, request, authority, owner: { policy, prompt: promoting }, launch: started };
    entry = pending;
    pendingRegistrations.set(sessionId, pending);
    const settle = () => {
      if (pendingRegistrations.get(sessionId) === pending) pendingRegistrations.delete(sessionId);
    };
    void started.then(settle, settle);
    if (!promoting) return adoptRegistration(sessionId, pending, allowed);
    return { launch: await started, owner: pending.owner };
  };
  // An attach whose start a real prompt owns returns that prompt's policy and
  // never claims capture or an update, so App can neither persist its stale
  // view over the prompt nor release the prompt's session on abandonment. It
  // undoes only its own immediate cache write.
  const promptOwnedResult = (own: ChildAgentPolicy, started: { launch: ChildAgentBridgeLaunch; owner: RegistrationOwner }): ChildAgentBridgeResult | undefined => {
    if (input.promoteStagedEdits || !started.owner.prompt) return undefined;
    if (activePolicies.get(own.sessionId) === own) cacheChildAgentPolicy(started.owner.policy);
    return { policy: started.owner.policy, launch: started.launch, captured: false };
  };
  if (childThread) {
    if (!input.threadId || (!input.projectPath && !managedChild)) return null;
    const threadId = input.threadId;
    const invocation = {};
    pendingChildRegistrations.set(threadId, invocation);
    invocationCurrent = () => pendingChildRegistrations.get(threadId) === invocation;
    try {
      // A release can itself await the stable child identity. A newer ensure
      // must not register a session that this older release will then end.
      const pendingRelease = pendingThreadReleases.get(threadId);
      if (pendingRelease) await pendingRelease;
      if (!invocationCurrent()) throw new Error("This project bridge registration was cancelled.");
      const sessionId = childProjectSessions.get(threadId)
        ?? input.links[threadId]?.languageSessionId
        ?? (input.newSessionId ? input.newSessionId() : await childProjectSessionId(threadId));
      if (!invocationCurrent()) throw new Error("This project bridge registration was cancelled.");
      const policy: ChildAgentPolicy = {
        sessionId,
        rootThreadId: threadId,
        targets: [],
        maxConcurrent: 1,
        permission: input.permission,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier,
        // Child authority comes from its durable signoff marker, never from
        // root conversation tools or the current global preview setting.
        collaborationV2: false,
        capturedAt: Date.now(),
      };
      // Publish provisional ownership before yielding, including random IDs
      // used by delegated first turns. Release must retire this exact session.
      childProjectSessions.set(threadId, sessionId);
      const cached = await cachedLaunch(policy);
      if (!invocationCurrent()) throw new Error("This project bridge registration was cancelled.");
      assertLifetime(sessionId);
      return { policy, launch: cached ?? (await startSession(policy, [])).launch, captured: false };
    } finally {
      if (invocationCurrent()) pendingChildRegistrations.delete(threadId);
    }
  }

  const persistedStored = childAgentPolicyForThread(input.policies, input.threadId);
  // A Stop still queued for this session finishes first, so neither a prompt
  // nor an attach can share or supersede the start it is about to revoke.
  const stopBarrier = persistedStored ? stopBarriers.get(persistedStored.sessionId) : undefined;
  if (stopBarrier) await stopBarrier;
  // A composer edit can be followed by Send before React persistence renders.
  // Prefer an immediately staged record once storage identifies the session.
  // Other cached policies (notably the temporary proposal-only bridge used
  // while delegation is switched off) must not overwrite the durable roster.
  const immediateStored = persistedStored
    ? childAgentPolicyForSession(input.policies, persistedStored.sessionId)
    : undefined;
  const latestStored = immediateStored?.pendingRecapture ? immediateStored : persistedStored;
  // Only a real prompt reads the durable record as authoritative; an attach
  // builds on the roster the latest successful prompt actually registered.
  const stored = input.promoteStagedEdits ? latestStored : attachBasePolicy(latestStored, input.threadId);
  // A real prompt moves a thread's frozen crew onto its current crew and
  // parallel limit: the automatic crew (every signed-in provider, the parent
  // choosing a provider and model per spawn), or in "My crews" mode the crew
  // the user picked or edited for this conversation.
  // Slots unfinished children still own are carried over, so a recapture
  // never strands a child awaiting review or blocks new work behind it. An
  // empty crew (no provider ready) is a real recapture: it revokes spawning
  // like the off switch does, while the stored policy is kept for later.
  const crewRoot = stored?.rootThreadId || input.threadId || "";
  // In "My crews" mode the user chose this conversation's members, already
  // resolved into `settings.childAgents`; each member is one worker slot.
  // Otherwise every ready provider is offered and the parent picks per spawn.
  // Generated slot IDs avoid ones unfinished children hold on other providers
  // and every held crew member slot, so that fixed slot stays held-only; a
  // crew member whose ID an unfinished child holds on a slot it does not own
  // is renamed for this capture, so that child keeps its own slot. The alias
  // records its member, and the frozen crew's alias for that member is reused
  // while it fits, so the name stays put once the member's own children hold
  // it, even after the member is renamed. Slots record the crew they were
  // captured from, so a member of another crew with the same ID never takes
  // a slot this crew's unfinished child holds.
  // Only ready members are captured, like a first capture keeps only them.
  const userCrew = sanitizeSubagentCrewMode(input.settings.subagentCrewMode) === "crews";
  const userCrewSlots = userCrew
    ? crewSlotsForCapture(input.settings.childAgents.targets, input.readiness, heldChildAgentSlotHolders(input.links, crewRoot),
      stored?.targets ?? [], conversationCrewOwner(input.settings.childAgentPresets ?? [], input.settings.defaultCrewId,
        input.settings.subagentCrewId, input.settings.subagentCrewEdit))
    : [];
  const automaticCrew = userCrew
    ? { enabled: userCrewSlots.length > 0, targets: userCrewSlots }
    : automaticChildAgentSettings(input.readiness, input.settings.subagentMax, savedModelHints,
      reservedAutomaticSlotIds(stored?.targets ?? [], input.links, crewRoot));
  const automaticLimit = userCrew
    ? crewConcurrency(input.settings.subagentMax, userCrewSlots)
    : crewSafeConcurrency(input.settings.subagentMax);
  const recaptureAllowed = input.promoteStagedEdits === true && input.recaptureCrew !== false;
  const recapturedTargets = recaptureAllowed && stored?.targets.length ? [
    ...automaticCrew.targets,
    ...heldChildAgentSlots(automaticCrew.targets, stored.targets, input.links, crewRoot),
  ] : [];
  // Reordered model suggestions alone must not rotate the bridge.
  const automaticRecapture = recaptureAllowed && stored?.targets.length
    && (childAgentCrewPolicyKey(stored.targets) !== childAgentCrewPolicyKey(recapturedTargets) || stored.maxConcurrent !== automaticLimit)
    ? { maxConcurrent: automaticLimit, targets: recapturedTargets, approvedAt: Date.now() }
    : undefined;
  const pending = automaticRecapture;
  // A held-only slot stays whatever its provider's readiness, so a provider
  // signing out never strands its child or blocks the other providers. It
  // admits no new spawn, so a crew of only held slots counts as empty.
  const readyTargets = pending ? pending.targets.filter((target) => target.heldOnly
    || readyChildAgentTargets({ enabled: true, targets: [target] }, input.readiness).length > 0) : [];
  const clearedRoster = Boolean(pending && !readyTargets.some((target) => !target.heldOnly));
  const recapture = pending && readyTargets.length ? { ...pending, targets: readyTargets } : undefined;
  const frozenExisting = recapture ? {
    ...stored!,
    // The staged budget was clamped against every *enabled* destination, but
    // only the ready subset is promoted; re-clamp so the limit can never
    // exceed the roster it actually governs.
    maxConcurrent: Math.max(1, Math.min(recapture.maxConcurrent, recapture.targets.length)),
    targets: recapture.targets,
    capturedAt: recapture.approvedAt,
    pendingRecapture: undefined,
  } : stored;
  // A preview switch must not strand an assignment already awaiting its
  // parent's review. Keep that crew's conversations until explicit acceptance;
  // the next real prompt can then adopt the user's current default either way.
  const unsettledV2Crew = Boolean(input.threadId && Object.values(input.links).some((link) =>
    link.rootThreadId === input.threadId && link.signoff === "required" && !link.acceptedAt));
  const collaborationV2 = input.settings.subagentEngine !== "native" && (unsettledV2Crew
    || (input.promoteStagedEdits || !stored
      ? input.settings.managedSubagentV2 === true
      : stored.collaborationV2 === true));
  // The destination roster is frozen, not the execution boundary. Permission
  // mode is a live composer control and every child promises to inherit the
  // parent turn's current mode. Refresh it in both directions so an old Ask
  // policy cannot prompt under Full access—and an old Full policy cannot stay
  // over-privileged after the user tightens it.
  const existing = frozenExisting && input.promoteStagedEdits ? {
    ...frozenExisting,
    // Staged crew edits no longer exist; a prompt retires any old marker.
    pendingRecapture: undefined,
    permission: input.permission,
    reasoningEffort: input.reasoningEffort,
    serviceTier: input.serviceTier,
    collaborationV2,
  } : frozenExisting ? { ...frozenExisting, permission: input.permission, collaborationV2 } : undefined;
  const policyUpdated = Boolean(stored && existing && JSON.stringify(stored) !== JSON.stringify(existing));
  // The switch is read fresh every turn, in both directions. Switching
  // sub-agents (or cross-provider delegation) off has to remove the powers a
  // thread already holds, not just decline to hand out new ones.
  //
  // Ending the backend session is the authoritative revocation: it invalidates
  // the session token, so a bridge process a provider runtime is still holding
  // open can no longer reach the app even if that runtime never drops its MCP
  // server registration. The policy record itself is kept, so switching
  // delegation back on restores the very same frozen destinations. Asking the
  // backend unconditionally also closes a reload-shaped gap: the renderer can
  // reload without the Tauri process being replaced, which empties the maps
  // above while leaving a registered bridge alive in Rust.
  const delegationEnabled = input.settings.subagentEngine !== "native" && !clearedRoster && input.settings.subagentsEnabled
    && Boolean(existing?.targets.length || automaticCrew.targets.length);
  // A thread opened while its real prompt is still registering adopts that
  // registration before caching anything of its own, but only when it asks
  // for an allowed authority. Otherwise it waits for the prompt's start and
  // is re-evaluated, so a switch turned off since still revokes it below.
  const promptInFlight = !input.promoteStagedEdits && input.threadId
    ? promptRegistrationForThread(input.threadId, persistedStored?.sessionId)
    : undefined;
  if (promptInFlight) {
    const allowed = allowedAuthorities(delegationEnabled);
    if (!allowed.includes(promptInFlight[1].authority)) return deferToPrompt(promptInFlight[1]);
    const adopted = await adoptRegistration(promptInFlight[0], promptInFlight[1], allowed);
    return { policy: adopted.owner.policy, launch: adopted.launch, captured: false };
  }
  if (!delegationEnabled) {
    // A plain chat with theme tools still registers a targets-empty root
    // policy (the same shape as the proposal-only bridge). Without a project
    // the backend grants it only the theme tools.
    if (!input.settingsProposalsEnabled && !input.projectPath && !themeTools) {
      if (existing) await releaseChildAgentSession(existing.sessionId);
      return null;
    }
    const policy: ChildAgentPolicy = {
      ...(existing ?? {
        sessionId: (input.newSessionId ?? (() => crypto.randomUUID()))(),
        rootThreadId: input.threadId ?? "",
        maxConcurrent: Math.max(1, input.settings.subagentMax),
        permission: input.permission,
        reasoningEffort: input.reasoningEffort,
        serviceTier: input.serviceTier,
        collaborationV2,
        capturedAt: Date.now(),
      }),
      targets: [],
    };
    cacheChildAgentPolicy(policy);
    const cached = cachedLaunch(policy);
    cacheChildAgentPolicy(policy);
    if (cached && !cached.toolNames.includes("spawn_mythra_agent")
      && (input.settings.subagentEngine === "native" || cached.toolNames.includes("propose_agent_settings")
        // A projectless theme-only bridge has no proposal tool to look for.
        || (!input.projectPath && themeTools && cached.toolNames.includes("create_custom_theme")))) {
      return { policy, launch: cached, captured: !stored };
    }
    if (cached || existing) await revokeChildAgentSession(policy.sessionId, lifetime);
    assertLifetime(policy.sessionId);
    cacheChildAgentPolicy(policy);
    const started = await startSession(policy, []);
    const borrowed = promptOwnedResult(policy, started);
    if (borrowed) return borrowed;
    // The emptied roster serves only this session's bridge. Persisting it over
    // a stored policy would erase the frozen destinations (and any approved
    // recapture) that switching delegation back on is documented to restore,
    // so the policy is captured only when the thread never had one.
    return { policy, launch: started.launch, captured: !stored };
  }

  // An existing thread with no policy has never run with a cross-provider
  // roster available — either it predates the feature or the user had that
  // feature switched off. It may capture one now: the composer shows the
  // roster it would capture, so nothing is acquired silently.
  const livePolicy = childAgentPolicyFor({
    sessionId: (input.newSessionId ?? (() => crypto.randomUUID()))(),
    rootThreadId: input.threadId,
    childAgents: automaticCrew,
    subagentsEnabled: input.settings.subagentsEnabled,
    subagentMax: automaticLimit,
    collaborationV2,
    permission: input.permission,
    reasoningEffort: input.reasoningEffort,
    serviceTier: input.serviceTier,
    readiness: input.readiness,
  });
  // A proposal-only policy captured no delegation authority. Once the user
  // enables a real crew, capture the live approved roster into that session.
  // This adoption is a capture like any other and must be persisted: left
  // unsaved, every registration rebuilt the roster with a new capturedAt, and
  // each automatic parent follow-up refused as "sub-agent setup changed"
  // against the capture its own preparation had just made.
  const adoptedRoster = Boolean(existing && !existing.targets.length && livePolicy);
  const policy = existing?.targets.length ? existing : livePolicy && existing
    ? { ...livePolicy, sessionId: existing.sessionId, rootThreadId: existing.rootThreadId }
    : livePolicy;
  if (!policy) return null;
  // An unused adoption goes back to the durable record, not a session release.
  const adoptionReplaces = adoptedRoster ? (persistedStored?.sessionId === policy.sessionId ? persistedStored : stored) : undefined;
  cacheChildAgentPolicy(policy);

  // A promoted policy must never reuse a bridge registered with the old
  // roster. Keep this invariant here rather than relying on every writer to
  // remember to invalidate the launch cache.
  if (recapture) launches.delete(policy.sessionId);

  const cached = cachedLaunch(policy);
  cacheChildAgentPolicy(policy);
  if (cached?.toolNames.includes("spawn_mythra_agent")) {
    // Reusing the launch is this prompt's successful registration for the turn.
    if (input.promoteStagedEdits) {
      committedRegistrations.set(policy.sessionId, { guidance: committedRegistrations.get(policy.sessionId)?.guidance ?? null, promptPolicy: policy });
    }
    return {
      policy,
      launch: cached,
      captured: adoptedRoster,
      ...(policyUpdated ? { policyUpdated: true } : {}),
      ...(adoptionReplaces && adoptionReplaces.sessionId === policy.sessionId ? { replaces: adoptionReplaces } : {}),
    };
  }
  // A launch cached while delegation was off carries only the settings
  // proposal tool. Reusing it would run this turn with a roster visible in the
  // UI but no way to spawn into it, so — mirroring the check the proposal-only
  // branch makes in the other direction — it is ended and replaced with a
  // spawn-capable bridge.
  if (cached) {
    await revokeChildAgentSession(policy.sessionId, lifetime);
    assertLifetime(policy.sessionId);
    cacheChildAgentPolicy(policy);
  }

  // Re-seed the children this thread already owns so a session rebuilt after a
  // restart still recognises them for collect/cancel.
  const knownChildren = Object.values(input.links)
    .filter((link) => policy.rootThreadId && link.rootThreadId === policy.rootThreadId)
    .map((link) => link.childThreadId);
  const finishedChildren = Object.values(input.links).filter((link) => link.rootThreadId === policy.rootThreadId && link.terminalStatus).map((link) => link.childThreadId);
  const started = await startSession(policy, knownChildren, finishedChildren);
  const borrowed = promptOwnedResult(policy, started);
  if (borrowed) return borrowed;
  const replaced = recapture ? (persistedStored?.sessionId === policy.sessionId ? persistedStored : stored) : adoptionReplaces;
  return {
    policy,
    launch: started.launch,
    captured: !stored || Boolean(recapture) || adoptedRoster,
    ...(policyUpdated ? { policyUpdated: true } : {}),
    ...(replaced && replaced.sessionId === policy.sessionId ? { replaces: replaced } : {}),
  };
}

/**
 * Undo a capture whose turn never started (a refused send, an abandoned
 * thread open). A brand-new session is ended: nothing else points at it. An
 * established session that this capture moved onto a new crew or limit is
 * kept, because ending it would drop the accounting of children it still
 * owns. Its new registration never reached a runtime, so nothing can spawn
 * through it; the renderer goes back to the durable policy and the next
 * prompt or attach registers again from there.
 */
export async function releaseUnusedChildAgentBridge(bridge: ChildAgentBridgeResult | null | undefined): Promise<void> {
  if (!bridge?.captured) return;
  const durable = bridge.replaces;
  if (!durable || durable.sessionId !== bridge.policy.sessionId) {
    await releaseChildAgentSession(bridge.policy.sessionId);
    return;
  }
  const sessionId = durable.sessionId;
  activePolicies.set(sessionId, durable);
  launches.delete(sessionId);
  launchContexts.delete(sessionId);
  // Attaches fall back to durable storage rather than the unsent roster.
  const committed = committedRegistrations.get(sessionId);
  if (committed?.promptPolicy) committedRegistrations.set(sessionId, { guidance: committed.guidance });
}

/** Tear down every bridge session belonging to a thread. */
export async function releaseChildAgentSessions(
  policies: Record<string, ChildAgentPolicy>,
  threadId: string,
  links: Record<string, ChildAgentLink> = {},
  isChildThread = false,
): Promise<string[]> {
  // Revocation cannot wait for the same hash computation it must cancel.
  pendingChildRegistrations.delete(threadId);
  const previous = pendingThreadReleases.get(threadId);
  const operation = () => releaseChildAgentSessionsInner(policies, threadId, links, isChildThread);
  const result = previous ? previous.then(operation, operation) : operation();
  const settled = result.then(() => undefined, () => undefined);
  pendingThreadReleases.set(threadId, settled);
  void settled.then(() => {
    if (pendingThreadReleases.get(threadId) === settled) pendingThreadReleases.delete(threadId);
  });
  return result;
}

async function releaseChildAgentSessionsInner(
  policies: Record<string, ChildAgentPolicy>,
  threadId: string,
  links: Record<string, ChildAgentLink>,
  isChildThread: boolean,
): Promise<string[]> {
  const released: string[] = [];
  const childSession = childProjectSessions.get(threadId) ?? links[threadId]?.languageSessionId
    ?? (links[threadId] || isChildThread ? await childProjectSessionId(threadId) : undefined);
  if (childSession) {
    released.push(childSession);
    await releaseChildAgentSession(childSession);
  }
  for (const policy of Object.values(policies)) {
    if (policy.rootThreadId !== threadId) continue;
    released.push(policy.sessionId);
    await releaseChildAgentSession(policy.sessionId);
  }
  return released;
}

/** Drop one provisional or attached bridge session. */
export async function releaseChildAgentSession(sessionId: string): Promise<void> {
  return revokeChildAgentSession(sessionId);
}

async function revokeChildAgentSession(sessionId: string, preservedLifetime?: object): Promise<void> {
  if (preservedLifetime && sessionLifetimes.get(sessionId) !== preservedLifetime) {
    throw new Error("This project bridge registration was cancelled.");
  }
  // Revoke renderer authority before waiting for an in-flight native start.
  if (!preservedLifetime) sessionLifetimes.delete(sessionId);
  sessionRegistrations.delete(sessionId);
  launches.delete(sessionId);
  activePolicies.delete(sessionId);
  launchContexts.delete(sessionId);
  terminalScopes.delete(sessionId);
  pendingRegistrations.delete(sessionId);
  committedRegistrations.delete(sessionId);
  for (const [threadId, childSession] of childProjectSessions) {
    if (childSession === sessionId) childProjectSessions.delete(threadId);
  }
  await queueSessionOperation(sessionId, () => endChildAgentSession(sessionId).catch(() => undefined));
}

/** An approval must not silently replace a direct edit or a live child's policy. */
export function assertChildAgentProposalAvailable(policies: Record<string, ChildAgentPolicy>, links: Record<string, ChildAgentLink>, rootThreadId: string): void {
  const stored = childAgentPolicyForThread(policies, rootThreadId);
  const policy = stored && childAgentPolicyForSession(policies, stored.sessionId);
  if (policy?.pendingRecapture) throw new Error("This task has unsent sub-agent changes. Apply or clear them before accepting a proposal.");
  if (Object.values(links).some((link) => link.rootThreadId === rootThreadId && !link.terminalStatus)) {
    throw new Error("Wait for this task's sub-agents to finish before applying a proposal.");
  }
}
