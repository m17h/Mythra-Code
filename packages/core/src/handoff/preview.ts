// handoff.preview (protocol.md §4.4, product.md §2.12): the source's facts, the briefing rendered
// from them, the target as it would be bound, and what the target agent would load. It's a read:
// nothing is pinned or written; `handoff.start` pins the snapshot.
import type {
  BindingInput,
  ContextPreview,
  HandoffPreview,
  ItemId,
  ProjectId,
  ProviderId,
} from "@mythra/protocol";
import { isResolved, resolveBinding } from "../engine/binding.ts";
import type { EngineCore } from "../engine/core.ts";
import { invalidState } from "../engine/errors.ts";
import { hasCommit } from "../engine/first-commits.ts";
import { loadView, type ThreadView } from "../engine/view.ts";
import { sha256Hex } from "../store/hash.ts";
import { renderBriefing } from "./briefing.ts";
import { gatherFacts, gitCheckoutOf, revisionOf } from "./facts.ts";

export interface PreviewParams {
  sourceThreadId: string;
  target: BindingInput;
  excerptItemIds?: ItemId[];
}

/** Threads that can't be a hand-off source, whatever their state. */
export function refuseSource(v: ThreadView): void {
  const t = v.thread;
  if (t.lineage.kind === "child") {
    throw invalidState("child", "A sub-agent's thread can't be handed off; hand off its parent.");
  }
  if (t.state === "handedOff") {
    throw invalidState(
      "handedOff",
      "This thread was already handed off; continue from the thread it went to.",
    );
  }
  const c = v.checkout;
  if (c?.removedAt) {
    throw invalidState(
      "checkoutRemoved",
      "This thread's worktree was removed, so there are no files to hand off. Start a new thread instead.",
    );
  }
  if (c && c.kind !== "conversationOnly" && !isResolved(c)) {
    throw invalidState(c.setup, "This thread's worktree isn't ready.");
  }
}

export async function previewHandoff(core: EngineCore, p: PreviewParams): Promise<HandoffPreview> {
  // Before the facts: they read the checkout with Git.
  const loaded = await loadView(core.store, p.sourceThreadId);
  if (loaded) refuseSource(loaded.view);
  const f = await gatherFacts(core, p.sourceThreadId, p.excerptItemIds ?? []);
  const v = f.view;
  // Resolving the binding refuses an unknown provider or permission mode, as a send would.
  const binding = resolveBinding(core.ports.providers, p.target, v.checkout);
  const auth = core.ports.providers.info(binding.provider)?.auth;
  const { text, sections } = renderBriefing(f);
  const repo = gitCheckoutOf(v);
  const canCopy = repo !== null && (await hasCommit(core.ports.git, repo.path)) !== false;
  const busy = v.activeTurn !== null || f.activeChildren > 0;
  return {
    previewId: revisionOf(v),
    sourceThreadId: v.thread.id,
    sourceTree: f.tree,
    briefing: text,
    briefingDigest: sha256Hex(text),
    sections,
    target: {
      provider: binding.provider,
      model: binding.model,
      billing: binding.billing,
      authLabel: auth?.label ?? "",
    },
    context: await contextFor(core, v.project.id, binding.provider),
    sourceBusy: busy,
    sameCheckoutAllowed: !busy && f.leaseFree,
    newWorktreeAllowed: !busy && canCopy,
  };
}

/** Agent Relay's "What this agent sees" for the target, when the relay feature is there. */
async function contextFor(
  core: EngineCore,
  projectId: ProjectId,
  provider: ProviderId,
): Promise<ContextPreview | null> {
  const relay = core.ports.features.relay;
  if (!relay.query) return null;
  try {
    return (await relay.query("relay.preview", { projectId, provider })) as ContextPreview;
  } catch (err) {
    core.log("handoff: relay preview failed", err);
    return null;
  }
}
