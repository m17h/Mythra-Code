// The DB worker: owns every node:sqlite connection (decision 0001 §2.8). It migrates on start, then
// answers one message at a time, so writes are serialized and the main thread never touches SQLite.
//
// Loaded natively by Node (type stripping), so it imports only Node built-ins and relative files.
import { type MessagePort, parentPort, workerData } from "node:worker_threads";
import { CursorPool } from "./cursors.ts";
import { classifySqliteError, StoreClosed, toWireError } from "./errors.ts";
import type { Envelope, ReadyMessage, Reply, Request, WorkerInit } from "./messages.ts";
import { migrate } from "./migrate.ts";
import { allRows, currentSeq, makeShrinkable, openWriter, runTransaction } from "./tx.ts";

const init = workerData as WorkerInit;
const port = parentPort;
if (!port) throw new Error("store/worker.ts must run in a worker thread");

function start() {
  const db = openWriter(init.dbPath);
  try {
    const report = migrate(db, init.migrations, init);
    makeShrinkable(db);
    return { db, report };
  } catch (err) {
    db.close();
    throw err;
  }
}

function serve(opened: ReturnType<typeof start>, port: MessagePort) {
  const { db } = opened;
  const cursors = new CursorPool(init.dbPath, init.maxCursors, init.cursorIdleMs);
  const sweeper = setInterval(() => cursors.sweep(), Math.max(1000, init.cursorIdleMs / 2));
  sweeper.unref();
  let closed = false;

  const handle = (req: Request): unknown => {
    if (closed) throw new StoreClosed("store is closed");
    switch (req.type) {
      case "tx":
        return runTransaction(db, req.tx);
      case "all":
        return allRows(db, req.sql, req.params);
      case "read": {
        // One message is one consistent read: no transaction can commit in between.
        const results: unknown[][] = [];
        for (const { sql, params, idsOf } of req.queries) {
          const from = idsOf === undefined ? null : (results[idsOf] as { id: string }[]);
          const ids = from && { ids: JSON.stringify(from.map((r) => r.id)) };
          results.push(allRows(db, sql, ids ?? params));
        }
        return { seq: currentSeq(db), results };
      }
      case "cursorOpen":
        return cursors.open(req.sql, req.params);
      case "cursorNext":
        return cursors.next(req.cursorId, req.max);
      case "cursorClose":
        cursors.close(req.cursorId);
        return null;
      case "close":
        closed = true;
        clearInterval(sweeper);
        cursors.closeAll();
        db.close();
        return null;
    }
  };

  port.on("message", (msg: Envelope) => {
    let reply: Reply;
    try {
      reply = { id: msg.id, ok: true, value: handle(msg) };
    } catch (err) {
      reply = { id: msg.id, ok: false, error: toWireError(classifySqliteError(err)) };
    }
    port.postMessage(reply);
    if (msg.type === "close") port.close();
  });

  port.postMessage({ ready: true, report: opened.report } satisfies ReadyMessage);
}

let opened: ReturnType<typeof start> | undefined;
try {
  opened = start();
} catch (err) {
  port.postMessage({
    ready: false,
    error: toWireError(classifySqliteError(err)),
  } satisfies ReadyMessage);
  port.close();
}
if (opened) serve(opened, port);
