import { useLayoutEffect } from "react";
import type { CodexIntakeContext } from "../lib/engine/providerIntake";
import { desktopSession } from "./desktopSession";

export function useCodexEvents(context: CodexIntakeContext) {
  useLayoutEffect(() => desktopSession.updateCodex(context));
}
