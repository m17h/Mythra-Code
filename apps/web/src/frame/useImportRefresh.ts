import { selectOldDataStatus } from "@mythra/client";
import { useEffect } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import { useCapability } from "../thread-about/data.ts";
import { bumpThreads } from "./clock.ts";

/**
 * Threads imported from 1.x (M7.1) come in without any Desk change, so while the engine can import,
 * the sidebar follows the import's counts on the `oldData` topic and re-reads its thread lists when
 * they move.
 */
export function useImportRefresh(): void {
  const client = useClient();
  const can = useCapability("oldData");
  useEffect(() => (can ? client.subscribe("oldData").unsubscribe : undefined), [client, can]);
  const key = useSelector((s) => {
    const st = selectOldDataStatus(s);
    return st ? `${st.imported.projects}:${st.imported.chats}:${st.imported.threads}` : "";
  });
  useEffect(() => {
    if (key) bumpThreads();
  }, [key]);
}
