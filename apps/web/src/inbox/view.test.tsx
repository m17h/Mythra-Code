// @vitest-environment happy-dom
// Where the Inbox opens: on what needs the user, whichever of the Desk, the threads and the saved
// pins is read first. A row that was only there early would otherwise keep the selection.

import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { BaseSection, InboxRow, SectionKind } from "./order.ts";
import type { Stop } from "./stops.ts";
import { useSelection } from "./view.ts";

beforeEach(() => void vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true));
afterEach(() => void vi.unstubAllGlobals());

const stop = (id: string, section: BaseSection, on: SectionKind = section): Stop => ({
  ...{ id, type: "row", section: on },
  row: { id, section } as InboxRow,
});
const kept = stop("kept", "land");
const pinned = stop("kept", "land", "pinned");
const ask = stop("ask", "needs");
const older = stop("older", "needs");
const fold: Stop = { id: "fold:idle", type: "fold", section: "idle" };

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
  expect(await at([kept, fold], false)).toBe("kept");
  expect(await at([pinned, ask, fold], false)).toBe("ask");
  expect(await at([pinned, ask, fold], true)).toBe("ask");
  // From here on it only follows the user: an older request above it takes nothing over.
  expect(await at([pinned, older, ask, fold], true)).toBe("ask");
  await act(async () => list.move("kept"));
  expect(await at([pinned, ask, fold], true)).toBe("kept");
  await act(async () => root.unmount());
});
