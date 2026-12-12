import type { RendererBindings } from "../App";
import { desktopSession } from "../hooks/desktopSession";
import { createDesktopCommands } from "./engine/desktopCommands";
import { createRendererPorts } from "./engine/rendererPorts";
import { useRemoteDevices } from "./remote/devices";

/** Application lifetime, separate from the replaceable desktop client.
 * Command reservations, provider intake and the LAN lease all attach once.
 * A new view subscribes to the running session without acquiring any of them. */
export function createDesktopRuntime() {
  const commands = createDesktopCommands();
  const release: Array<() => void> = [];
  let disposed = false;
  let hosting: (() => void) | undefined;

  function dispose() {
    if (disposed) return;
    disposed = true;
    while (release.length) {
      try { release.pop()!(); }
      catch (reason) { console.error("Workspace cleanup failed", reason); }
    }
  }

  function start(bindings: RendererBindings) {
    if (disposed || release.length) return;
    const ports = createRendererPorts(bindings);
    function updateSharing() {
      if (disposed) return;
      const { snapshot } = useRemoteDevices.getState();
      if (snapshot?.ready && snapshot.hosting) {
        hosting ??= ports.startHosting();
      } else if (hosting) {
        const stop = hosting;
        hosting = undefined;
        stop();
      }
    }
    try {
      release.push(commands.attach(ports));
      release.push(desktopSession.start());
      release.push(() => hosting?.());
      release.push(useRemoteDevices.subscribe(updateSharing));
      updateSharing();
    } catch (reason) {
      dispose();
      throw reason;
    }
  }

  return { start, commands, dispose };
}

export type DesktopRuntime = ReturnType<typeof createDesktopRuntime>;
