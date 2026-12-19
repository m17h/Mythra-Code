// The `engineControl` feature port: the engine commands that act on the engine process itself
// (protocol.md §4.3). Their effects run after the command's receipt commits.
import { engine as core } from "@mythra/core";
import type { ProviderId } from "@mythra/protocol";
import type { DrainMode } from "./lifecycle.ts";

export interface EngineControlDeps {
  drain(mode: DrainMode): void;
  refresh(provider?: ProviderId): Promise<void>;
}

export function engineControl(deps: EngineControlDeps): core.FeaturePort {
  return {
    async command(call, tx) {
      switch (call.method) {
        case "engine.drain": {
          const { mode } = call.args as { mode: DrainMode };
          tx.afterCommit(() => deps.drain(mode));
          return {};
        }
        case "providers.refresh": {
          const { provider } = call.args as { provider?: ProviderId };
          tx.afterCommit(() => deps.refresh(provider));
          return {};
        }
        default:
          // `engine.setBackground` has no store of its own yet; `settings.update` with
          // `engine.keepRunningInBackground` does the same and the idle check reads it.
          throw new core.EngineError(
            "CAPABILITY_UNSUPPORTED",
            `${call.method} is not available in this engine build yet`,
          );
      }
    },
  };
}
