// The usage-history scan worker: lists the logs and reads them off the engine's thread, so a full
// scan never holds up the UI or a Stop. The engine runs a few of these, one log at a time each, and
// writes what they return. Read-only on every log.
//
// Worker-loadable: Node built-ins and relative imports only (the desktop bundle ships it as
// `usage-worker.mjs`).
import { parentPort } from "node:worker_threads";
import { type Discovery, discover, type LogRoots, projectOf } from "./discover.ts";
import type { LogFamily, LoggedBilling, UsageEvent } from "./events.ts";
import { type FileCursor, scanFile } from "./scan-file.ts";

export type ScanRequest =
  | { readonly id: number; readonly kind: "discover"; readonly roots: LogRoots }
  | {
      readonly id: number;
      readonly kind: "scan";
      readonly path: string;
      readonly family: LogFamily;
      readonly cursor: FileCursor | null;
    };

/** A scanned log, ready to write: `rows` is a JSON array of `HistoryRow` tuples. */
export interface ScannedFile {
  readonly path: string;
  readonly family: LogFamily;
  readonly rows: string;
  readonly count: number;
  readonly cursor: FileCursor;
  /** Each logged folder, with the checkout it belongs to. */
  readonly projects: [folder: string, project: string][];
  /** What the log said about sessions: a sub-agent's root session, and who paid. */
  readonly sessions: [session: string, root: string | null, billing: LoggedBilling | null][];
  readonly malformed: number;
  readonly oversized: number;
  readonly restarted: boolean;
}

export type ScanReply =
  | { readonly id: number; readonly ok: true; readonly discovery: Discovery }
  | { readonly id: number; readonly ok: true; readonly file: ScannedFile }
  | { readonly id: number; readonly ok: false; readonly error: string };

/**
 * One request as stored: id, at, provider, model, folder, session, then input, output, cache read,
 * cache write, long cache write, reasoning.
 */
export type HistoryRow = [
  number,
  number,
  string,
  string,
  string | null,
  string | null,
  number,
  number,
  number,
  number,
  number,
  number,
];

export function toRow(e: UsageEvent): HistoryRow {
  return [
    e.id,
    e.at,
    e.provider,
    e.model,
    e.folder,
    e.session,
    e.input,
    e.output,
    e.cacheRead,
    e.cacheWrite,
    e.cacheWriteLong,
    e.reasoning,
  ];
}

const projects = new Map<string, string>();

export async function handle(req: ScanRequest): Promise<ScanReply> {
  try {
    if (req.kind === "discover") return { id: req.id, ok: true, discovery: discover(req.roots) };
    const scan = await scanFile(req.path, req.family, req.cursor);
    const folders = new Set<string>();
    for (const e of scan.events) if (e.folder) folders.add(e.folder);
    const pairs: [string, string][] = [];
    for (const folder of folders) {
      let project = projects.get(folder);
      if (project === undefined) {
        project = projectOf(folder);
        projects.set(folder, project);
      }
      pairs.push([folder, project]);
    }
    return {
      id: req.id,
      ok: true,
      file: {
        path: req.path,
        family: req.family,
        rows: JSON.stringify(scan.events.map(toRow)),
        count: scan.events.length,
        cursor: scan.cursor,
        projects: pairs,
        sessions: [...scan.sessions].map(([s, f]) => [s, f.root ?? null, f.billing ?? null]),
        malformed: scan.malformed,
        oversized: scan.oversized,
        restarted: scan.restarted,
      },
    };
  } catch (err) {
    return { id: req.id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

const port = parentPort;
if (port) {
  port.on("message", (req: ScanRequest) => {
    void handle(req).then((reply) => port.postMessage(reply));
  });
}
