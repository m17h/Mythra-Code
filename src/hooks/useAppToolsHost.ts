import { useLayoutEffect } from "react";
import type { AppToolsHostSources } from "../lib/engine/projectTools";
import { desktopSession } from "./desktopSession";

export type { AppToolsHostSources } from "../lib/engine/projectTools";

export function useAppToolsHost(sources: AppToolsHostSources): void {
  useLayoutEffect(() => desktopSession.updateTools(sources));
}
