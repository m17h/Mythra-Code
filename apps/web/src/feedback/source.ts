// Which reply a passage is from, in words, for its card. The reply may be further up than the
// timeline has loaded (a draft kept for days, a message about an early reply): then the engine is
// asked for that one item and its turn, which stay out of the store, whose items have no holes.
import { type EntityOf, type MythraClient, selectConnection, selectItem } from "@mythra/client";
import type { ItemId, ThreadId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { useClient, useSelector } from "../data/hooks.ts";
import { clock, dayKey, localTimeZone, shortDay } from "../locale.ts";

interface Said {
  at: string;
  binding?: EntityOf<"turn">["binding"] | undefined;
}

/** What the engine answered. Neither part ever changes. */
const answers = new WeakMap<MythraClient, Map<string, Said>>();

async function ask(client: MythraClient, threadId: string, itemId: string) {
  const page = await client.call("thread.items", {
    threadId: threadId as ThreadId,
    itemIds: [itemId as ItemId],
  });
  const item = page.items.find((i) => i.id === itemId);
  if (!item) return;
  const said: Said = {
    at: item.at,
    binding: page.turns?.find((t) => t.id === item.turnId)?.binding,
  };
  const known = answers.get(client) ?? new Map<string, Said>();
  answers.set(client, known.set(itemId, said));
  return said;
}

function useSaid(threadId: string, itemId: string): Said | undefined {
  const client = useClient();
  const item = useSelector((s) => selectItem(s, threadId, itemId));
  const turn = useSelector((s) => (item?.turnId ? s.entities.turn.get(item.turnId) : undefined));
  const ready = useSelector(selectConnection).phase === "ready";
  const [asked, setAsked] = useState(() => answers.get(client)?.get(itemId));
  const missing = !asked && (!item || (!!item.turnId && !turn));
  useEffect(() => {
    if (!missing || !ready) return;
    let live = true;
    ask(client, threadId, itemId).then(
      (said) => {
        if (live && said) setAsked(said);
      },
      () => {}, // the card says what it can without it
    );
    return () => {
      live = false;
    };
  }, [client, threadId, itemId, missing, ready]);
  if (item && turn) return { at: item.at, binding: turn.binding };
  return asked ?? (item && { at: item.at });
}

/** "Opus 5.5's reply, 2:40 PM"; the day too, when it isn't today's. */
export function useSource(threadId: string, itemId: string): string {
  const said = useSaid(threadId, itemId);
  const binding = said?.binding;
  const models = useModels(binding ? [String(binding.provider)] : []);
  if (!said) return "An earlier reply";
  const at = new Date(said.at);
  const zone = localTimeZone();
  const today = dayKey(at, zone) === dayKey(Date.now(), zone);
  const reply = binding
    ? `${agentName(models.get(String(binding.provider)), binding.model)}'s reply`
    : "Reply";
  return `${reply}, ${today ? "" : `${shortDay(at)}, `}${clock(at)}`;
}
