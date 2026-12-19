// The permission ceiling (subagents.md §5.2): a child's access never exceeds its parent's (I-C1).
import type { AccessLevel } from "@mythra/protocol";

export const ACCESS_LADDER: readonly AccessLevel[] = ["readOnly", "ask", "autoEdit", "full"];

export const accessRank = (a: AccessLevel): number => ACCESS_LADDER.indexOf(a);

export type AccessResult =
  | { ok: true; access: AccessLevel }
  | {
      ok: false;
      code: "access_escalation_denied" | "access_unsupported";
      supported: AccessLevel[];
    };

/**
 * `requested` is `inherit` (or missing) or an explicit level. Inherit steps down to the broadest
 * supported level at or below the parent's. subagents.md §5.2 falls back to `ask` when there is
 * none, but that can exceed a read-only parent, so it is refused instead (I-C1 wins). An explicit
 * level above the parent's, or one the target doesn't support, is refused.
 */
export function resolveChildAccess(
  parent: AccessLevel,
  requested: AccessLevel | "inherit" | undefined,
  supported: readonly AccessLevel[],
): AccessResult {
  const list = ACCESS_LADDER.filter((a) => supported.includes(a));
  if (requested === undefined || requested === "inherit") {
    const below = list.filter((a) => accessRank(a) <= accessRank(parent));
    const access = below.at(-1);
    return access
      ? { ok: true, access }
      : { ok: false, code: "access_unsupported", supported: list };
  }
  if (accessRank(requested) > accessRank(parent)) {
    return { ok: false, code: "access_escalation_denied", supported: list };
  }
  if (!list.includes(requested)) return { ok: false, code: "access_unsupported", supported: list };
  return { ok: true, access: requested };
}
