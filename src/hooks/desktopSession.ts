import { onChildAgentRequest, retireUnclaimedChildAgentSpawns } from "../lib/agentBridge";
import { confirmDialog } from "../lib/confirmDialog";
import { tauriEngineHost } from "../lib/engine/host";
import { createWorkspaceSession } from "../lib/engine/workspaceSession";

// Imported with App after storage hydration. Construction has no listeners,
// timers or provider I/O. The application runtime owns the session across UI reconnects.
export const desktopSession = createWorkspaceSession({
  host: tauriEngineHost,
  confirmSharedFolder: confirmDialog,
  listen: onChildAgentRequest,
  retireSpawns: retireUnclaimedChildAgentSpawns,
  subscribeWake(wake) {
    const onVisibility = () => { if (document.visibilityState === "visible") wake(); };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("focus", wake);
    window.addEventListener("pageshow", wake);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("focus", wake);
      window.removeEventListener("pageshow", wake);
      window.removeEventListener("online", wake);
    };
  },
});
