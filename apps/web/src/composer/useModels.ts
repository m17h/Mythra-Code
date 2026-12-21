// The models each provider reports (`providers.models`, a query: safe to retry). Fetched once per
// connection and provider report, shared by every composer: each time the engine reports a
// provider again (it re-detected it: start-up, "Check again", a key saved or replaced), its list is
// asked again, so a refreshed list (OpenRouter's) reaches the picker.
import { type EntityOf, type MythraClient, selectConnection } from "@mythra/client";
import type { ModelInfo, ProviderId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";

type Models = ReadonlyMap<string, readonly ModelInfo[]>;
const cache = new WeakMap<object, Map<string, Promise<readonly ModelInfo[]>>>();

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

function load(client: MythraClient, connection: object, provider: ProviderId, stamp: string) {
  let byProvider = cache.get(connection);
  if (!byProvider) {
    byProvider = new Map();
    cache.set(connection, byProvider);
  }
  const key = `${provider}|${stamp}`;
  let pending = byProvider.get(key);
  if (!pending) {
    // An older report's list is never asked for again.
    for (const old of byProvider.keys()) if (old.startsWith(`${provider}|`)) byProvider.delete(old);
    pending = client.call("providers.models", { provider }).then(
      (r) => (Array.isArray(r?.models) ? (r.models as ModelInfo[]) : []),
      () => {
        byProvider.delete(key);
        return [];
      },
    );
    byProvider.set(key, pending);
  }
  return pending;
}

/** Models by provider id, for the providers given. Empty until the engine answers. */
export function useModels(providers: readonly string[]): Models {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const entities = useSelector((s) => s.entities.provider);
  const ready = connection.phase === "ready";
  const ids = providers.join(",");
  const stamps = providers.map((id) => stampOf(entities.get(id as ProviderId))).join(",");
  const [models, setModels] = useState<Models>(new Map());
  useEffect(() => {
    if (!ready || !ids) return;
    let live = true;
    const list = ids.split(",") as ProviderId[];
    const stampList = stamps.split(",");
    void Promise.all(list.map((id, i) => load(client, connection, id, stampList[i] ?? ""))).then(
      (lists) => {
        if (live) setModels(new Map(list.map((id, i) => [id, lists[i] ?? []])));
      },
    );
    return () => {
      live = false;
    };
  }, [client, connection, ready, ids, stamps]);
  return models;
}
