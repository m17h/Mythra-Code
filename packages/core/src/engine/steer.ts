// A steer's outcome as the engine records it (lifecycle.md §3 applied to steers). The provider
// either took it, provably didn't (nothing written, or it said no), or never said: then delivery is
// unknown and nothing may send it again on its own (I-D2). A steer is a write RPC: sent once.
import type { TurnInput } from "@mythra/protocol";
import {
  isProviderError,
  type ProviderErrorCode,
  type ProviderSession,
} from "@mythra/provider-kit";
import type { BlobStore } from "../store/blobs.ts";
import { readTurnImages } from "../visuals/attachments.ts";

export type SteerOutcome = "accepted" | "refused" | "unknown";

/** Codes that prove the steer wasn't written or wasn't taken. Anything else may have reached it. */
const NOT_TAKEN: ReadonlySet<ProviderErrorCode> = new Set<ProviderErrorCode>([
  "busy",
  "notRunning",
  "unsupported",
  "billingAmbiguous",
  "signedOut",
]);

export async function steerSession(
  session: ProviderSession,
  input: TurnInput,
  blobs: BlobStore,
): Promise<SteerOutcome> {
  if (!session.steer) return "refused";
  let images: Awaited<ReturnType<typeof readTurnImages>>;
  try {
    images = await readTurnImages(blobs, input.attachments);
  } catch {
    return "refused"; // an attachment is gone: nothing was written
  }
  try {
    const r = await session.steer({
      text: input.text,
      ...(images.length && input.attachments ? { attachments: input.attachments, images } : {}),
      ...(input.feedback ? { feedback: input.feedback } : {}),
    });
    return r.accepted ? "accepted" : "refused";
  } catch (err) {
    return isProviderError(err) && NOT_TAKEN.has(err.code) ? "refused" : "unknown";
  }
}
