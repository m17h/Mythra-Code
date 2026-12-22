// The DB worker of an engine after an update, for the test that kills one while it migrates: two
// migrations more than this engine has, whatever its schema version. fake-engine.ts uses it when
// MYTHRA_FAKE_UPDATE is set; with `slow` the second migration never ends (a slow disk, a big table).
import { workerData } from "node:worker_threads";

const FOREVER = `
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 1e15)
  SELECT max(i) FROM n;`;

const { migrations } = workerData as {
  migrations: { version: number; name: string; sql: string }[];
};
const add = (name: string, more = "") =>
  migrations.push({
    version: migrations.length + 1,
    name,
    sql: `CREATE TABLE ${name} (x INTEGER) STRICT;${more}`,
  });
add("update_first");
add("update_second", process.env.MYTHRA_FAKE_UPDATE === "slow" ? FOREVER : "");

await import(new URL("./store/worker.ts", import.meta.resolve("@mythra/core")).href);
