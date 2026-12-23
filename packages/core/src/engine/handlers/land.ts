// Land (decisions/0010): one button on a kept attempt's Receipt; the work is in src/land. And pushing the
// branch it landed on (src/remotes).
import { mergePullRequest } from "../../land/merge-pr.ts";
import { putMineBack } from "../../land/put-back.ts";
import { refreshLand } from "../../land/refresh.ts";
import { startLand } from "../../land/start.ts";
import { pushBranchNow } from "../../remotes/push.ts";
import type { HandlerTable } from "./context.ts";

export const landHandlers: HandlerTable = {
  "land.start": startLand,
  "land.refresh": refreshLand,
  "land.mergePullRequest": mergePullRequest,
  "git.push": pushBranchNow,
  "land.putBack": putMineBack,
};
