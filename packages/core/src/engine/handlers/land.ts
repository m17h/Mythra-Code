// Land (decisions/0010): one button on a kept attempt's Receipt; the work is in src/land.
import { putMineBack } from "../../land/put-back.ts";
import { refreshLand } from "../../land/refresh.ts";
import { startLand } from "../../land/start.ts";
import type { HandlerTable } from "./context.ts";

export const landHandlers: HandlerTable = {
  "land.start": startLand,
  "land.refresh": refreshLand,
  "land.putBack": putMineBack,
};
