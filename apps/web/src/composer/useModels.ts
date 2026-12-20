// The models each provider reports (`providers.models`, a query: safe to retry). Fetched once per
// connection and provider, shared by every composer.
import { type MythraClient, selectConnection } from "@mythra/client";
import type { ModelInfo, ProviderId } from "@mythra/protocol";
import { useEffect, useState } from "react";
import { useClient, useSelector } from "../data/hooks.ts";

type Models = ReadonlyMap<string, readonly ModelInfo[]>;
const cache = new WeakMap<object, Map<string, Promise<readonly ModelInfo[]>>>();

function load(client: MythraClient, connection: object, provider: ProviderId) {
  let byProvider = cache.get(connection);
  if (!byProvider) {
    byProvider = new Map();
    cache.set(connection, byProvider);
  }
  let pending = byProvider.get(provider);
  if (!pending) {
    pending = client.call("providers.models", { provider }).then(
      (r) => (Array.isArray(r?.models) ? (r.models as ModelInfo[]) : []),
      () => {
        byProvider.delete(provider);
        return [];
      },
    );
    byProvider.set(provider, pending);
  }
  return pending;
}

/** Models by provider id, for the providers given. Empty until the engine answers. */
export function useModels(providers: readonly string[]): Models {
  const client = useClient();
  const connection = useSelector(selectConnection);
  const ready = connection.phase === "ready";
  const key = providers.join(",");
  const [models, setModels] = useState<Models>(new Map());
  useEffect(() => {
    if (!ready || !key) return;
    let live = true;
    const ids = key.split(",") as ProviderId[];
    void Promise.all(ids.map((id) => load(client, connection, id))).then((lists) => {
      if (live) setModels(new Map(ids.map((id, i) => [id, lists[i] ?? []])));
    });
    return () => {
      live = false;
    };
  }, [client, connection, ready, key]);
  return models;
}
