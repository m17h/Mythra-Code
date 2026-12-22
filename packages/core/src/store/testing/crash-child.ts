// Run by crash.test.ts as `node crash-child.ts <dbPath> [<backupDir>]`. It runs a real command
// transaction through `runTransaction` and kills its own process (TerminateProcess on Windows,
// SIGKILL elsewhere) from inside it: a trigger fires after the domain rows and some change records
// are written but before COMMIT. Nothing gets a chance to roll back or close the connection. With a
// `backupDir` it dies inside `backupDatabase` instead, before the copy gets its name.
import fs, { writeSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import type { TxMessage } from "../messages.ts";
import { backupDatabase } from "../migrate.ts";
import { openWriter, runTransaction } from "../tx.ts";
import { itemWrite } from "./seed.ts";

const [dbPath, backupDir] = process.argv.slice(2);
if (!dbPath) throw new Error("usage: crash-child.ts <dbPath> [<backupDir>]");

const db = openWriter(dbPath);
if (backupDir) {
  fs.renameSync = () => {
    writeSync(1, "killing mid-backup\n");
    process.kill(process.pid, "SIGKILL");
  };
  syncBuiltinESMExports();
  backupDatabase(db, { dbPath, backupDir, keepBackups: 3, label: "cut" }, new Date());
  throw new Error("the backup finished");
}
db.function("crash_now", () => {
  writeSync(1, "killing mid-transaction\n");
  process.kill(process.pid, "SIGKILL");
  return null;
});
// Fires on the third change record, after every domain write of the transaction.
db.exec(`CREATE TEMP TRIGGER crash AFTER INSERT ON changes WHEN NEW.entity_id = 'itm_1x3'
  BEGIN SELECT crash_now(); END;`);

const tx: TxMessage = {
  command: {
    principal: "local:hst_1",
    commandId: "c-crash",
    method: "thread.send",
    payloadHash: "h",
  },
  outcome: "applied",
  writes: [1, 2, 3, 4].map((seq) => itemWrite("thr_1", seq)),
  changes: [1, 2, 3, 4].map((seq) => ({
    op: "text" as const,
    itemId: `itm_1x${seq}`,
    field: "text" as const,
    append: "x",
  })),
  resultJson: "{}",
  at: new Date().toISOString(),
};
runTransaction(db, tx);
// Only reached if the kill didn't happen; the test treats exit code 0 as a failure.
process.stdout.write("committed\n");
