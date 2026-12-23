// The models each provider reports (`providers.models`, a query: safe to retry). Asked once per
// connection and provider report, shared by every composer: each time the engine reports a
// provider again (it re-detected it: start-up, "Check again", a key saved or replaced), its list is
// asked again, so a refreshed list (OpenRouter's) reaches the picker. What was reported last stays
// until the new list is here: the engine may start the provider's CLI to read it, which takes a
// moment, and a composer opened meanwhile must not lose its model's name.
import { type EntityOf, type MythraClient, selectConnection } from "@mythra/client";
import type { ModelInfo, ProviderId } from "@mythra/protocol";
import { useEffect } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { newValue, useValue, type Value } from "../data/value.ts";

type Models = ReadonlyMap<string, readonly ModelInfo[]>;

interface Lists {
  shown: Value<Models>;
  /** The newest ask for each provider: the connection and the report it was made on. */
  asked: Map<string, { connection: object; stamp: string }>;
}
const kept = new WeakMap<MythraClient, Lists>();

function listsOf(client: MythraClient): Lists {
  let lists = kept.get(client);
  if (!lists) {
    lists = { shown: newValue<Models>(new Map()), asked: new Map() };
    kept.set(client, lists);
  }
  return lists;
}

const reports = new WeakMap<object, number>();
let reported = 0;

/** Which report of the provider this is: every report the engine sends is a new object. */
function stampOf(p: EntityOf<"provider"> | undefined): string {
  if (!p) return "";
  let n = reports.get(p);
  if (n === undefined) {
    n = ++reported;
    reports.set(p, n);
  }
  return String(n);
}

function ask(client: MythraClient, connection: object, provider: ProviderId, stamp: string) {
  const { shown, asked } = listsOf(client);
  const last = asked.get(provider);
  if (last?.connection === connection && last.stamp === stamp) return;
  const mine = { connection, stamp };
  asked.set(provider, mine);
  const put = (list: readonly ModelInfo[]) => shown.set(new Map(shown.get()).set(provider, list));
  client.call("providers.models", { provider }).then(
    (r) => {
      // An older report's list never replaces a newer one's.
      if (asked.get(provider) !== mine) return;
      const list: readonly ModelInfo[] = Array.isArray(r?.models) ? (r.models as never) : [];
      // None from a provider the engine hasn't reported yet says nothing: it's asked again then.
      if (list.length || stamp) put(list);
    },
    () => {
      if (asked.get(provider) !== mine) return;
      // The next composer asks again.
      asked.delete(provider);
      if (stamp && !shown.get().has(provider)) put([]);
    },
  );
}

/**
 * Models by provider id, as last reported, for at least the providers given. A provider that isn't in
 * it hasn't answered yet.
 */
export function useModels(providers: readonly string[]): Models {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const entities = useSelector((s) => s.entities.provider);
  const ready = connection.phase === "ready";
  const ids = providers.join(",");
  const stamps = providers.map((id) => stampOf(entities.get(id as ProviderId))).join(",");
  useEffect(() => {
    if (!ready || !ids) return;
    const stampList = stamps.split(",");
    for (const [i, id] of (ids.split(",") as ProviderId[]).entries())
      ask(client, connection, id, stampList[i] ?? "");
  }, [client, connection, ready, ids, stamps]);
  return useValue(listsOf(client).shown);
}
