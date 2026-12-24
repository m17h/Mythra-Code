// @vitest-environment happy-dom
// Where the Inbox opens: on what needs the user, else on what finished, whichever comes in first.
// A row that was only there early would otherwise keep the selection.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FOLD, type SectionKind, type Stop } from "./model.ts";
import { useSelection } from "./view.ts";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => void vi.unstubAllGlobals());

const stop = (id: string, section: SectionKind): Stop => ({ id, section });
const done = stop("done", "finished");
const ask = stop("ask", "needs");
const older = stop("older", "needs");
const fold = stop(FOLD, "working");

let list: ReturnType<typeof useSelection>;
function List({ stops, settled }: { stops: readonly Stop[]; settled: boolean }) {
  list = useSelection(stops, settled);
  return null;
}

it("opens on what needs the user whatever is read first, then stays where the user is", async () => {
  const root = createRoot(document.createElement("div"));
  const at = async (stops: readonly Stop[], settled: boolean) => {
    await act(async () => root.render(<List stops={stops} settled={settled} />));
    return list.id;
  };
  expect(await at([fold], false)).toBeNull();
  expect(await at([done, fold], false)).toBe("done");
  expect(await at([ask, done, fold], false)).toBe("ask");
  expect(await at([ask, done, fold], true)).toBe("ask");
  // From here on it only follows the user: an older request above it takes nothing over.
  expect(await at([older, ask, done, fold], true)).toBe("ask");
  await act(async () => list.move("done"));
  expect(await at([ask, done, fold], true)).toBe("done");
  // Seen: back to what still waits, not on to what works.
  expect(await at([ask, fold], true)).toBe("ask");
  expect(await at([fold], true)).toBeNull();
  await act(async () => root.unmount());
});
