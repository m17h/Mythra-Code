import { createGitPort } from "../git-port.ts";
import type { GitPort } from "../ports.ts";

/** A Git port that never makes an added folder a repository: most tests need no Git, and it takes a while. */
export function leavesFolders(port: GitPort = createGitPort()): GitPort {
  const { firstFiles: _, ...rest } = port;
  return rest;
}
