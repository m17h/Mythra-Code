// The snapshots this process pinned lately. Most turns and checks end with the files they started with,
// and the next turn starts where the last one ended: a ref that holds that very state is there already,
// and another one would only cost two more processes, which every turn waits for.
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { RepoLocation } from "./known-repo.ts";

interface State {
  head: string | null;
  indexTree: string | null;
  tree: string;
}

interface Pin extends State {
  id: string;
  ref: string;
  commit: string;
  createdAt: number;
  label: string | null;
}

/**
 * Well under the hour in which snapshot GC leaves every ref alone (core's `SNAPSHOT_GC.minAgeMs`): the
 * caller has the rest of it to store what it needs the ref for.
 */
export const REUSE_FOR_MS = 30 * 60_000;
const MAX_PINS = 256;

const pins = new Map<string, Pin>();

/** Another owner's refs may go at any time, so a pin is only for the owner it was made for. */
function pinKey(loc: RepoLocation, trees: State, scope = ""): string {
  const owner = scope.slice(0, scope.indexOf(".") + 1) || scope;
  return JSON.stringify([loc.commonDir, owner, trees.head, trees.indexTree, trees.tree]);
}

export function rememberPin(loc: RepoLocation, scope: string | undefined, pin: Pin): void {
  const key = pinKey(loc, pin, scope);
  pins.delete(key);
  pins.set(key, pin);
  if (pins.size > MAX_PINS) pins.delete(pins.keys().next().value as string);
}

/** A snapshot of exactly these trees whose ref is still there, as its own file says. */
export async function knownPin(
  loc: RepoLocation,
  scope: string | undefined,
  trees: State,
  now = Date.now(),
): Promise<Pin | null> {
  const pin = pins.get(pinKey(loc, trees, scope));
  if (!pin || now - pin.createdAt > REUSE_FOR_MS || now < pin.createdAt) return null;
  const at = await readFile(path.join(loc.commonDir, pin.ref), "utf8").catch(() => "");
  return at.trim() === pin.commit ? pin : null;
}
