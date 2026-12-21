// One import run (PLAN M7.1, protocol.md §5.3c): copy 1.x's database and read it in a thread of
// its own (import-v1), then bring in each project, chat and thread that isn't here yet, each in its
// own transaction on the global lane, so commands interleave and a stop leaves only whole items.
// What is here already is found by `importedFrom`, so nothing comes in twice; what the user removed
// (§5.3b) is asked of `removedBefore` before anything is made, and never comes back.
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import {
  folderKey,
  openV1Reader,
  type V1Index,
  type V1Project,
  type V1Reader,
  V1SourceError,
  type V1Thread,
  type V1Transcript,
  v1DbPath,
} from "@mythra/import-v1";
import type { Checkout, OldDataSkipReason, Project, ThreadId } from "@mythra/protocol";
import { chatFolderPath, chatsProject, insideChats } from "../engine/chats.ts";
import { removedBefore } from "../engine/cleanup/removals.ts";
import type { EngineCore } from "../engine/core.ts";
import { leaseView } from "../engine/leases.ts";
import { loadSettings, parseDoc, parseDocs } from "../engine/rows.ts";
import { iso } from "../engine/support.ts";
import { putAggregate, Tx } from "../engine/tx.ts";
import { FREE_LEASE } from "../lifecycle/lease.ts";
import { ImportBindings } from "./binding.ts";
import { emptyReport, endRow, type RunReport, startRow } from "./status.ts";
import { type HistoryNote, writeImportedThread } from "./write.ts";

export interface RunOptions {
  /** 1.x's data folder. */
  dir: string;
  /** A private folder for the copy, inside the engine's data folder. */
  scratchDir: string;
  workerUrl?: URL | undefined;
  caseless?: boolean | undefined;
  busyTimeoutMs?: number | undefined;
}

export interface RunHooks {
  /** The report changed; `final` when the run's row has its outcome. */
  progress(report: RunReport, final: boolean): void;
  /** The engine is stopping: nothing more may be written. */
  stopped(): boolean;
  /** The reader is open; closing it ends a run that waits on it. */
  opened(reader: V1Reader): void;
}

type Kind = "project" | "chat" | "thread";
/** Where a 1.x project's threads go: its project here, or why they stay out. */
type Target = Project | OldDataSkipReason;

const samePath = (a: string, b: string) =>
  process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
/** The same folder as 1.x compared them (separators, trailing slash, and case where it doesn't count). */
const sameFolder = (a: string, b: string) => {
  const caseless = process.platform === "win32" || process.platform === "darwin";
  return folderKey(a, caseless) === folderKey(b, caseless);
};

class Run {
  readonly report = emptyReport();
  readonly #core: EngineCore;
  readonly #h: RunHooks;

  constructor(core: EngineCore, h: RunHooks) {
    this.#core = core;
    this.#h = h;
  }

  now = () => iso(this.#core.ports.clock.now());

  skip(kind: Kind, reason: OldDataSkipReason) {
    const s = this.report.skipped.find((x) => x.kind === kind && x.reason === reason);
    if (s) s.count += 1;
    else this.report.skipped.push({ kind, reason, count: 1 });
  }

  /** On the global lane, in one transaction; skipped once the engine is stopping. */
  lane<T>(fn: (tx: Tx, at: string) => Promise<T>): Promise<T | null> {
    return this.#core.global.run(async () => {
      if (this.#h.stopped()) return null;
      const tx = new Tx();
      const r = await fn(tx, this.now());
      await this.#core.commit(tx);
      return r;
    });
  }

  async project(p: V1Project): Promise<Target> {
    const core = this.#core;
    let found: { root: string; kind: "git" | "folder" } | null = null;
    try {
      found = await core.ports.git.probe(p.path);
    } catch {}
    const root = found?.root ?? resolve(p.path);
    if (insideChats(core, root)) return "unreadable";
    const made = await this.lane(async (tx, at): Promise<Target> => {
      // Brought in before: the same project, even if it was relinked since, or removed (§5.3b).
      const before = parseDoc<Project>(
        await core.store.get(
          `SELECT doc FROM projects WHERE host_id = ? AND builtin IS NULL
             AND json_extract(doc, '$.importedFrom') = ?`,
          [core.hostId, `v1:${p.key}`],
        ),
      );
      if (before) return before.state === "removed" ? "projectRemoved" : before;
      if (await removedBefore(core.store, { kind: "project", path: root })) return "projectRemoved";
      const live = parseDocs<Project>(
        await core.store.all(
          "SELECT doc FROM projects WHERE host_id = ? AND state <> 'removed' AND builtin IS NULL",
          [core.hostId],
        ),
      ).find((x) => samePath(x.path, root));
      if (live) return live;
      this.report.added.projects += 1;
      return putAggregate(
        tx,
        "project",
        {
          id: core.ports.ids.next("ProjectId"),
          rev: 0,
          name: p.name,
          path: root,
          hostId: core.hostId,
          kind: found?.kind ?? "folder",
          // The folder is gone: kept as missing, its history readable, until it's relinked.
          state: found ? "ready" : "missing",
          trusted: false,
          worktreeSetupCommand: null,
          createdAt: at,
          importedFrom: `v1:${p.key}`,
        },
        null,
      );
    });
    if (made === "projectRemoved") this.skip("project", "removed");
    return made ?? "unreadable";
  }

  /** The project's shared folder checkout; new (written with the thread) the first time. */
  async folderCheckout(project: Project, at: string): Promise<[Checkout, boolean]> {
    const core = this.#core;
    const c = parseDoc<Checkout>(
      await core.store.get(
        "SELECT doc FROM checkouts WHERE project_id = ? AND kind = 'projectFolder'",
        [project.id],
      ),
    );
    if (c) return [c, false];
    const identity = await core.ports.git.realPath(project.path).catch(() => project.path);
    const made: Checkout = {
      id: core.ports.ids.next("CheckoutId"),
      rev: 0,
      projectId: project.id,
      kind: "projectFolder",
      path: project.path,
      identity,
      lease: leaseView(FREE_LEASE),
      setup: "none",
      createdAt: at,
    };
    return [made, true];
  }

  /** A chat's own checkout; its folder is made when the chat next runs (`ensureChatFolder`). */
  chatCheckout(project: Project, threadId: ThreadId, at: string): Checkout {
    const path = chatFolderPath(this.#core, threadId);
    return {
      id: this.#core.ports.ids.next("CheckoutId"),
      rev: 0,
      projectId: project.id,
      kind: "conversationOnly",
      path,
      identity: path,
      lease: leaseView(FREE_LEASE),
      setup: "none",
      createdAt: at,
    };
  }

  /** `v1Folder`: the folder of the 1.x project the thread ran in, if any. */
  async thread(
    t: V1Thread,
    target: Project | "chats",
    v1Folder: string | null,
    transcript: V1Transcript | null,
    unreadable: boolean,
    bindings: ImportBindings,
  ): Promise<void> {
    const core = this.#core;
    const kind: Kind = target === "chats" ? "chat" : "thread";
    const origin = `v1:${t.key}`;
    const added = await this.lane(async (tx, at) => {
      if (await removedBefore(core.store, { kind: "thread", origin })) return false;
      const threadId = core.ports.ids.next("ThreadId");
      const project = target === "chats" ? await chatsProject(core, tx, at) : target;
      const [checkout, checkoutIsNew] =
        target === "chats"
          ? [this.chatCheckout(project, threadId, at), true]
          : await this.folderCheckout(project, at);
      // Claude keeps a session by the folder it ran in: resume only where the session runs in
      // that same folder again, and there's a conversation to resume.
      const resumable =
        t.provider === "claude" &&
        t.inProjectFolder &&
        project.state === "ready" &&
        v1Folder !== null &&
        sameFolder(project.path, v1Folder) &&
        !!transcript?.entries.some((e) => e.kind === "assistant");
      const history: HistoryNote = unreadable
        ? "unreadable"
        : !transcript?.entries.length
          ? "stayedBehind"
          : resumable
            ? "resumable"
            : "readOnly";
      writeImportedThread(tx, core.ports.ids, {
        v1: t,
        threadId,
        project,
        checkout,
        checkoutIsNew,
        binding: bindings.for(t, checkout),
        transcript,
        history,
        at,
      });
      if (history === "stayedBehind") this.report.withoutHistory += 1;
      return true;
    });
    if (added === false) this.skip(kind, "removed");
    else if (added) this.report.added[kind === "chat" ? "chats" : "threads"] += 1;
  }

  async all(index: V1Index, reader: V1Reader): Promise<void> {
    const core = this.#core;
    for (const s of index.skipped) this.skip(s.kind, s.reason);
    const projects = new Map<string, Target>();
    const folders = new Map(index.projects.map((p) => [p.key, p.path]));
    for (const p of index.projects) {
      if (this.#h.stopped()) return;
      projects.set(p.key, await this.project(p));
    }
    this.#h.progress(this.report, false);
    await core.ports.providers.whenDetected?.();
    const { settings } = await loadSettings(core.store, core.worktreeRoots);
    const bindings = new ImportBindings(core.ports.providers, settings);
    await bindings.prepare(index.threads);
    const here = new Set(
      (
        await core.store.all<{ origin: string }>(
          `SELECT json_extract(doc, '$.importedFrom') AS origin FROM threads
             WHERE json_extract(doc, '$.importedFrom') IS NOT NULL`,
        )
      ).map((r) => r.origin),
    );
    for (const t of index.threads) {
      if (this.#h.stopped()) return;
      const kind: Kind = t.projectKey ? "thread" : "chat";
      if (here.has(`v1:${t.key}`)) {
        // Brought in before: left as it is, or removed since and never brought back.
        if (await removedBefore(core.store, { kind: "thread", origin: `v1:${t.key}` })) {
          this.skip(kind, "removed");
        }
        continue;
      }
      const target = t.projectKey ? (projects.get(t.projectKey) ?? "noProject") : "chats";
      if (typeof target === "string" && target !== "chats") {
        this.skip(kind, target);
        continue;
      }
      let transcript: V1Transcript | null = null;
      let unreadable = false;
      if (t.transcript) {
        try {
          transcript = await reader.transcript(t.transcript, t.key);
        } catch {
          if (this.#h.stopped()) return;
          unreadable = true;
          this.report.historyUnreadable += 1;
        }
      }
      const v1Folder = t.projectKey ? (folders.get(t.projectKey) ?? null) : null;
      await this.thread(t, target, v1Folder, transcript, unreadable, bindings);
      this.#h.progress(this.report, false);
    }
    this.report.leftBehind = index.leftBehind;
  }
}

/** Records a new run in `imports` (state `running`); returns its id. */
export async function beginRun(core: EngineCore, o: RunOptions): Promise<string> {
  const id = randomUUID();
  const at = iso(core.ports.clock.now());
  await core.store.transact({ writes: [startRow(id, v1DbPath(o.dir), at)] });
  return id;
}

/** Imports what isn't here yet from 1.x's folder `o.dir`, as the run `id` (`beginRun`). */
export async function runImport(
  core: EngineCore,
  o: RunOptions,
  h: RunHooks,
  id: string,
): Promise<void> {
  const run = new Run(core, h);
  h.progress(run.report, false);
  const end = async (state: "done" | "failed", error?: string) => {
    if (h.stopped()) return;
    const at = run.now();
    const ended = { state, report: run.report, ...(error ? { error } : {}) };
    await core.store.transact({ writes: [endRow(id, at, ended)] });
    h.progress(run.report, true);
  };
  let reader: V1Reader;
  try {
    reader = await openV1Reader({
      dir: o.dir,
      scratchDir: o.scratchDir,
      ...(o.workerUrl ? { workerUrl: o.workerUrl } : {}),
      ...(o.caseless === undefined ? {} : { caseless: o.caseless }),
      ...(o.busyTimeoutMs === undefined ? {} : { busyTimeoutMs: o.busyTimeoutMs }),
    });
  } catch (err) {
    core.log("1.x import: can't read 1.x's data", err);
    const message = err instanceof V1SourceError ? err.message : "1.x's data couldn't be read.";
    await end("failed", message);
    return;
  }
  h.opened(reader);
  try {
    await run.all(reader.index, reader);
    await end("done");
  } catch (err) {
    core.log("1.x import stopped", err);
    await end("failed", `The import stopped: ${(err as Error).message}`);
  } finally {
    await reader.close();
  }
}
