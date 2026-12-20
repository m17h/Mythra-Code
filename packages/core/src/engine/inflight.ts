// In-flight duplicates (protocol.md §4.1). A client re-sends a command with the same cmd.id after a
// lost response, and the resend can arrive while the first attempt is still running: before its
// receipt commits, while `prepare` waits on an upstream (a transcription, Relay's helper) or a
// handler writes a blob. The receipt alone can't stop that, since it doesn't exist yet. So the
// second caller joins the first attempt: it gets the same result, as a duplicate, or the same error,
// and nothing runs twice. The flight is in memory and ends when the first attempt settles; after
// that the receipt answers. A first attempt that dies with the engine leaves no flight and no
// receipt, so a resend after a restart runs again.
import { commandPayloadHash } from "../store/hash.ts";
import type { CommandMeta } from "./actor.ts";
import { EngineError } from "./errors.ts";

interface Flight {
  meta: CommandMeta;
  done: Promise<unknown>;
}

/** Per engine (keyed by its core), so two engines in one process never join each other. */
const FLIGHTS = new WeakMap<object, Map<string, Flight>>();

/**
 * Runs `run` once per (principal, cmd.id) at a time. The flight is registered before `run` yields,
 * so a resend can't slip past it into the receipt check.
 */
export function joinInFlight(
  owner: object,
  meta: CommandMeta,
  run: () => Promise<unknown>,
): Promise<unknown> {
  let flights = FLIGHTS.get(owner);
  if (!flights) {
    flights = new Map();
    FLIGHTS.set(owner, flights);
  }
  const key = JSON.stringify([meta.principal.id, meta.id]);
  const first = flights.get(key);
  if (first) return join(first, meta);
  const flight: Flight = { meta, done: run() };
  flights.set(key, flight);
  const end = () => {
    if (flights.get(key) === flight) flights.delete(key);
  };
  flight.done.then(end, end);
  return flight.done;
}

async function join(first: Flight, meta: CommandMeta): Promise<unknown> {
  // Hashed only on a join: a clip's base64 can be large.
  const a = first.meta;
  if (
    commandPayloadHash(a.method, a.args, a.expectRev) !==
    commandPayloadHash(meta.method, meta.args, meta.expectRev)
  ) {
    throw new EngineError("COMMAND_ID_REUSED", `command ${meta.id} was used for another command`);
  }
  const result = await first.done;
  return { ...(result as object), duplicate: true };
}
