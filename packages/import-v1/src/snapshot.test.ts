// The copy never changes 1.x's data (PLAN.md §4, PLATFORM-034): same bytes, no files made beside
// it, whether 1.x is closed or still has its database open; a locked or damaged source fails with
// a reason and leaves no copy behind.

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath, pathToFileURL } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { snapshotV1, V1SourceError } from "./snapshot.ts";
import { writeV1Fixture } from "./testing.ts";

const roots: string[] = [];
afterEach(() => {
  for (const r of roots.splice(0)) rmSync(r, { recursive: true, force: true });
});

function dirs() {
  const root = mkdtempSync(join(tmpdir(), "mythra-v1-"));
  roots.push(root);
  return { v1: join(root, "com.kiwi.harness"), copy: join(root, "copy.sqlite3") };
}

const digest = (path: string) => createHash("sha256").update(readFileSync(path)).digest("hex");

function copied(copy: string, key: string): unknown {
  const db = new DatabaseSync(copy, { readOnly: true });
  try {
    const row = db.prepare("SELECT value FROM app_state WHERE key = ?").get(key) as
      | { value: string }
      | undefined;
    return row && JSON.parse(row.value);
  } finally {
    db.close();
  }
}

const PROJECTS = [{ id: "p1", name: "Site", path: "C:/work/site" }];

async function failure(p: Promise<unknown>): Promise<string> {
  const err = await p.then(
    () => null,
    (e: unknown) => e,
  );
  expect(err).toBeInstanceOf(V1SourceError);
  return (err as V1SourceError).problem;
}

describe("snapshotV1", () => {
  it("copies a closed 1.x database without changing a byte or making a file beside it", async () => {
    const d = dirs();
    const { dbPath } = writeV1Fixture(d.v1, { projects: PROJECTS });
    const before = { files: readdirSync(d.v1), hash: digest(dbPath) };
    expect(before.files).toEqual(["openkiwi.sqlite3"]);

    await snapshotV1(dbPath, d.copy);

    expect(readdirSync(d.v1)).toEqual(before.files);
    expect(digest(dbPath)).toBe(before.hash);
    expect(copied(d.copy, "kiwi.projects")).toEqual(PROJECTS);
  });

  it("copies what a running 1.x has only in its WAL, leaving the database and the WAL as they were", async () => {
    const d = dirs();
    const { dbPath, db } = writeV1Fixture(d.v1, { projects: [] }, { open: true });
    try {
      db?.prepare("UPDATE app_state SET value = ? WHERE key = 'kiwi.projects'").run(
        JSON.stringify(PROJECTS),
      );
      const before = { db: digest(dbPath), wal: digest(`${dbPath}-wal`) };

      await snapshotV1(dbPath, d.copy);

      expect(digest(dbPath)).toBe(before.db);
      expect(digest(`${dbPath}-wal`)).toBe(before.wal);
      expect(copied(d.copy, "kiwi.projects")).toEqual(PROJECTS);
    } finally {
      db?.close();
    }
  });

  it("fails as locked while another program holds 1.x's database, and leaves no copy", async () => {
    const d = dirs();
    const { dbPath, db } = writeV1Fixture(d.v1, { projects: PROJECTS }, { open: true });
    try {
      db?.exec("PRAGMA locking_mode = EXCLUSIVE");
      db?.exec("BEGIN EXCLUSIVE");
      db?.prepare("UPDATE app_state SET updated_at = 2 WHERE key = 'kiwi.projects'").run();
      expect(await failure(snapshotV1(dbPath, d.copy, { busyTimeoutMs: 0 }))).toBe("locked");
      expect(existsSync(d.copy)).toBe(false);
    } finally {
      db?.exec("ROLLBACK");
      db?.close();
    }
  });

  it("fails as corrupt for a damaged file and as notV1 for another program's database", async () => {
    const d = dirs();
    const { dbPath } = writeV1Fixture(d.v1, { projects: PROJECTS });
    writeFileSync(dbPath, Buffer.alloc(8192, 0x5a));
    expect(await failure(snapshotV1(dbPath, d.copy))).toBe("corrupt");
    expect(existsSync(d.copy)).toBe(false);

    rmSync(dbPath);
    const other = new DatabaseSync(dbPath);
    other.exec("CREATE TABLE notes (body TEXT)");
    other.close();
    expect(await failure(snapshotV1(dbPath, d.copy))).toBe("notV1");
    expect(await failure(snapshotV1(join(d.v1, "absent.sqlite3"), d.copy))).toBe("missing");
  });
});

// The installed app runs the engine on its own Node 24, while this suite runs on the developer's
// Node (22 here). Node 24 refused `backup()`'s `rate: -1`, so every import failed in the installed
// build only. Run one copy on the app's Node when the build has fetched it.
// quirk: PLATFORM-036
const APP_NODE = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../apps/desktop/src-tauri/binaries/mythra-node-x86_64-pc-windows-msvc.exe",
);
describe.skipIf(!existsSync(APP_NODE))("snapshotV1 on the app's own Node", () => {
  it("copies 1.x's database", () => {
    const d = dirs();
    const { dbPath } = writeV1Fixture(d.v1, { projects: PROJECTS });
    const src = pathToFileURL(fileURLToPath(new URL("./snapshot.ts", import.meta.url))).href;
    const script = `const { snapshotV1 } = await import(${JSON.stringify(src)});
await snapshotV1(${JSON.stringify(dbPath)}, ${JSON.stringify(d.copy)});`;
    execFileSync(APP_NODE, ["--input-type=module", "--no-warnings", "-e", script]);
    expect(copied(d.copy, "kiwi.projects")).toEqual(PROJECTS);
  });
});
