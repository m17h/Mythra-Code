// Sub-agent guidance (PLAN.md M3.24, decisions/0008): the user's standing note on which models to use
// as sub-agents, from Settings. It joins the instructions of every session that can delegate (a
// top-level thread under the one-level limit), on both providers; a child at the maximum depth can't
// delegate, so it never gets it. What the user says in the chat overrides it, and the block says so.
import type { Settings } from "@mythra/protocol";
import type { Store } from "../store/store.ts";

/** A block stays under the smallest per-block limit a provider reports (Codex: 4,000 bytes). */
const MAX_BLOCK_BYTES = 3_800;

export const GUIDANCE_INTRO =
  "The user's standing guidance on which models to use as sub-agents (what the user says in this chat overrides it):";

/** The stored guidance, trimmed; "" when there is none. A cheap read, done before each turn. */
export async function readGuidance(store: Store): Promise<string> {
  const row = await store.get<{ doc: string }>("SELECT doc FROM settings WHERE id = 1");
  if (!row) return "";
  const s = JSON.parse(row.doc) as Partial<Settings>;
  return (s.subagentGuidance ?? "").trim();
}

/** The instructions block for a session, or null when it has no guidance or can't delegate. */
export function guidanceBlock(
  guidance: string,
  p: { depth: number; maxDepth: number },
): string | null {
  if (!guidance || p.depth >= p.maxDepth) return null;
  const head = `## Sub-agent guidance\n${GUIDANCE_INTRO}\n`;
  const utf8 = new TextEncoder();
  let budget = MAX_BLOCK_BYTES - utf8.encode(head).length;
  let body = "";
  // Settings caps the text in characters; non-ASCII text could still pass the byte limit.
  for (const ch of guidance) {
    budget -= utf8.encode(ch).length;
    if (budget < 0) break;
    body += ch;
  }
  return head + body;
}
