// The UI dev harness's `--slow-agents`: a slot whose agent takes as long to answer as a real CLI does
// to start. Detection starts it, and so does reading the models once that's over a minute old, as
// the Claude and Cursor adapters do. Each start is printed, so a needless one shows.
import type { ProviderAdapter } from "@mythra/provider-kit";

const START_MS = 3_000;
const FRESH_MS = 60_000;

export function slowAgent(
  name: string,
  adapter: ProviderAdapter,
  say: (line: string) => void,
): ProviderAdapter {
  let at = Number.NEGATIVE_INFINITY;
  const start = async (why: string) => {
    say(`${name} started (${why})`);
    await new Promise((r) => setTimeout(r, START_MS));
    at = Date.now();
  };
  return {
    ...adapter,
    async detect(ctx) {
      await start("detection");
      return adapter.detect(ctx);
    },
    async models(ctx) {
      if (Date.now() - at > FRESH_MS) await start("its models");
      return adapter.models(ctx);
    },
  };
}
