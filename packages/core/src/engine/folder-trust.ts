// Which folders' own Git settings and hooks may come along on Mythra's network commands (GIT-053).
import { join } from "node:path";
import type { Project } from "@mythra/protocol";
import type { Store } from "../store/store.ts";
import { parseDoc } from "./rows.ts";

/** Whether `path` is the folder of a project the user trusts; one that's in no project isn't. */
export async function trustsFolder(store: Store, path: string): Promise<boolean> {
  const row = await store.get("SELECT doc FROM projects WHERE path = ? AND state != 'removed'", [
    path,
  ]);
  return parseDoc<Project>(row)?.trusted ?? false;
}

/** Where those commands' private repositories are: in Mythra's own data, not where agents may write. */
export const privateGitDir = (dataDir: string): string => join(dataDir, "git-private");
