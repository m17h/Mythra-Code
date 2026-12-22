// The older versions of a visual the agent updated (`mythra_show`'s `replaces`, protocol §5.5a). They are
// items of the thread like any other, but may be on a page of the conversation that isn't loaded; then
// they're read one by one, back from the newest, and kept here for the full-size view too.
import type { MythraClient } from "@mythra/client";
import type { ItemId, ThreadId } from "@mythra/protocol";
import type { ItemOf } from "../rows.ts";

type Visual = ItemOf<"visual">;

const read = new Map<string, Visual>();

/** A version read for `latest`'s visual, by its id. */
export function olderVersion(latest: Visual | undefined, id: string): Visual | undefined {
  const v = read.get(id);
  const of = latest?.update?.of;
  return v && of && (v.id === of || v.update?.of === of) ? v : undefined;
}

export const versionOf = (v: Visual) => v.update?.version ?? 1;

/** Version `n` of a visual whose versions here are `known`. */
export async function readVersion(
  client: MythraClient,
  known: readonly Visual[],
  n: number,
): Promise<Visual | undefined> {
  const here = known.find((v) => versionOf(v) === n);
  if (here) return here;
  let at = known[0];
  while (at && versionOf(at) > n) {
    const id = at.update?.replaces;
    if (!id) return undefined;
    let older: Visual | undefined = read.get(id);
    if (!older) {
      const page = await client.call("thread.items", {
        threadId: at.threadId as ThreadId,
        itemIds: [id as ItemId],
      });
      const item = page.items[0];
      if (item?.type === "visual") older = item;
      if (older) read.set(id, older);
    }
    at = older;
  }
  return at && versionOf(at) === n ? at : undefined;
}
