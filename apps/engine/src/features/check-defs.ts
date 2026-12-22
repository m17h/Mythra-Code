// Check definitions (PLAN.md "Files, checks and Git", lifecycle.md §9.2): suggested from project
// files, saved (which is Morgan's approval) with the input hashes that pin them, re-approved after
// a change, enabled or disabled, removed. Only an approved definition ever runs (I-K2). A done
// criterion with a command uses the project's check, or one made here for its task (§9.4).
import { type engine, lifecycle } from "@mythra/core";
import { computeInputHashes, inputsFor, suggestChecks } from "@mythra/exec";
import type { CheckDefinition, CheckDraft, CheckId } from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadProject,
  notFound,
  parseAll,
  type Tx,
} from "./base.ts";
import { type ApprovedScripts, dropScripts, holdScripts, type SaveArgs } from "./repro-scripts.ts";

const LIVE = "('queued', 'preparing', 'running', 'verifying')";
/** A criterion's check is named by its command, cut to a line. */
const NAME_MAX = 60;

function checkRev(expectRev: number | undefined, rev: number): void {
  if (expectRev !== undefined && expectRev !== rev) {
    throw new EngineError("REVISION_CONFLICT", `expected revision ${expectRev}, it is ${rev}`, {
      details: { current: rev },
    });
  }
}

export class CheckDefinitions {
  readonly #a: Attached;

  constructor(a: Attached) {
    this.#a = a;
  }

  async load(checkId: string): Promise<CheckDefinition> {
    const [def] = parseAll<CheckDefinition>(
      await this.#a.store.all("SELECT doc FROM check_definitions WHERE id = ?", [checkId]),
    );
    if (!def) throw notFound("check", checkId);
    return def;
  }

  /** The project's checks as one task sees them: those made for another task aren't there. */
  async forTask(projectId: string, taskId: string): Promise<CheckDefinition[]> {
    const defs = parseAll<CheckDefinition>(
      await this.#a.store.all(
        "SELECT doc FROM check_definitions WHERE project_id = ? ORDER BY id",
        [projectId],
      ),
    );
    return defs.filter((d) => lifecycle.checkRunsFor(d, taskId));
  }

  /** `checks.suggest`: candidates from the project's files. Nothing runs. */
  async suggest(projectId: string): Promise<{ suggestions: CheckDraft[] }> {
    const project = await loadProject(this.#a.store, projectId);
    return { suggestions: (await suggestChecks(project.path)).map((s) => s.draft) };
  }

  /** `checks.save`: a new approved definition, or a new approved version of one. */
  async save(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as SaveArgs;
    const repro = a.draft.kind === "reproduction" ? (call.prepared as ApprovedScripts) : null;
    const project = await loadProject(this.#a.store, a.projectId);
    if (!project.trusted) {
      throw new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects");
    }
    const prev = a.checkId ? await this.load(a.checkId) : null;
    if (prev) {
      checkRev(call.expectRev, prev.rev);
      if (prev.projectId !== project.id) throw notFound("check", prev.id);
      if (prev.kind !== a.draft.kind) {
        throw invalidState(prev.kind, "a check keeps its kind; remove it and add another");
      }
      if (repro && prev.taskId !== repro.taskId) {
        throw invalidState("otherTask", `check ${prev.name} was made for another task`);
      }
    }
    const taskId = repro?.taskId ?? prev?.taskId;
    const draft = { ...a.draft, command: a.draft.command.trim() };
    const def: CheckDefinition = {
      ...draft,
      id: prev?.id ?? this.#a.host.ports.ids.next("CheckId"),
      rev: prev ? prev.rev + 1 : 0,
      projectId: project.id,
      version: prev ? prev.version + 1 : 1,
      state: "approved",
      ...(taskId ? { taskId } : {}),
      // A reproduction check runs the scripts approved here, so there's no input left to watch.
      inputHashes: repro ? {} : await computeInputHashes(project.path, draft),
      ...(repro ? { pinnedFiles: repro.pinnedFiles } : {}),
      approvedAt: call.at,
      approvedBy: call.principal.id,
    };
    this.#put(tx, def, prev?.rev ?? null);
    if (repro) holdScripts(tx, def, call.at);
    return { checkId: def.id, version: def.version };
  }

  /**
   * The check that proves a criterion's command, for its task (port `checkFor`): the project's with
   * that command, else the task's own, made or turned on again here.
   */
  async checkFor(e: Parameters<NonNullable<engine.ChecksPort["checkFor"]>>[0], tx: Tx) {
    const same = (await this.forTask(e.projectId, e.taskId)).filter(
      (d) => d.kind === "candidate" && d.command === e.command && !d.cwd,
    );
    const own = same.find((d) => d.taskId);
    const ready = same.filter((d) => d.state !== "disabled");
    const found = ready.find((d) => !d.taskId) ?? ready[0];
    if (found) return found.id;
    if (!e.by.mayRun) {
      throw new EngineError("FORBIDDEN", "approving a command to run here needs the host scope");
    }
    const project = await loadProject(this.#a.store, e.projectId);
    if (!project.trusted) {
      throw new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects");
    }
    const { command } = e;
    const from = e.from ?? project.path;
    const inputs = await inputsFor(from, command);
    const def: CheckDefinition = {
      id: own?.id ?? this.#a.host.ports.ids.next("CheckId"),
      rev: own ? own.rev + 1 : 0,
      projectId: project.id,
      name: command.length > NAME_MAX ? `${command.slice(0, NAME_MAX - 1).trimEnd()}…` : command,
      command,
      kind: "candidate",
      inputs,
      version: own ? own.version + 1 : 1,
      state: "approved",
      inputHashes: await computeInputHashes(from, { command, inputs }),
      approvedAt: e.at,
      approvedBy: e.by.id,
      taskId: e.taskId,
    };
    this.#put(tx, def, own?.rev ?? null);
    return def.id;
  }

  /**
   * No criterion needs this check any more (port `releaseCheck`): one made for a criterion is turned
   * off. The project's own stay, and so do a task's reproduction checks (M4.4).
   */
  async release(checkId: CheckId, tx: Tx): Promise<void> {
    const d = await this.load(checkId);
    if (!d.taskId || d.kind !== "candidate" || d.state === "disabled") return;
    this.#put(tx, { ...d, rev: d.rev + 1, state: "disabled" }, d.rev);
  }

  /** `checks.reapprove`: the definition or one of its inputs changed (K4); approve it as it is now. */
  async reapprove(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { checkId } = call.args as { checkId: CheckId };
    const prev = await this.load(checkId);
    checkRev(call.expectRev, prev.rev);
    if (prev.state !== "needsReapproval") {
      throw invalidState(prev.state, "only a check that needs re-approval can be re-approved");
    }
    const def: CheckDefinition = {
      ...prev,
      rev: prev.rev + 1,
      version: prev.version + 1,
      state: "approved",
      inputHashes: await computeInputHashes(await this.#changedIn(prev), prev),
      approvedAt: call.at,
      approvedBy: call.principal.id,
    };
    this.#put(tx, def, prev.rev);
    return { version: def.version };
  }

  async setEnabled(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { checkId, enabled } = call.args as { checkId: CheckId; enabled: boolean };
    const prev = await this.load(checkId);
    checkRev(call.expectRev, prev.rev);
    if (prev.state === "needsReapproval") {
      throw invalidState(prev.state, "re-approve the check before enabling or disabling it");
    }
    const state = enabled ? "approved" : "disabled";
    if (state !== prev.state) this.#put(tx, { ...prev, rev: prev.rev + 1, state }, prev.rev);
    return {};
  }

  /** Removes the definition and its finished runs; refused while one of them runs. */
  async remove(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { checkId } = call.args as { checkId: CheckId };
    const prev = await this.load(checkId);
    checkRev(call.expectRev, prev.rev);
    const store = this.#a.store;
    const live = await store.get(
      `SELECT id FROM check_runs WHERE check_id = ? AND status IN ${LIVE}`,
      [checkId],
    );
    if (live) throw invalidState("checking", "the check is running; cancel it first");
    const proves = await store.get(
      "SELECT 1 FROM criteria WHERE removed = 0 AND json_extract(doc, '$.checkId') = ?",
      [checkId],
    );
    if (proves) throw invalidState("criterion", "a done criterion is proven by this check");
    const runs = await store.all<{ id: string; thread_id: string }>(
      "SELECT id, thread_id FROM check_runs WHERE check_id = ?",
      [checkId],
    );
    dropScripts(tx, checkId);
    tx.write({ sql: "DELETE FROM check_runs WHERE check_id = ?", params: [checkId] });
    tx.write({
      sql: "DELETE FROM check_definitions WHERE id = ? AND rev = ?",
      params: [checkId, prev.rev],
      expectChanges: 1,
    });
    const task = prev.taskId ? [`task:${prev.taskId}`] : [];
    for (const r of runs) {
      const topics = [`thread:${r.thread_id}`, ...task];
      tx.change({ op: "remove", ref: { type: "checkRun", id: r.id } }, topics);
    }
    tx.change({ op: "remove", ref: { type: "checkDefinition", id: checkId } }, [
      `project:${prev.projectId}`,
    ]);
    return {};
  }

  /** K4: the approved definition no longer matches the project; it needs re-approval. */
  markNeedsReapproval(tx: Tx, def: CheckDefinition): void {
    if (def.state !== "approved") return;
    this.#put(tx, { ...def, rev: def.rev + 1, state: "needsReapproval" }, def.rev);
  }

  /**
   * Where the check found its inputs changed: the checkout of its last run, which is where it runs
   * next. Pinned to the project folder's files, a script the attempt changed would never match.
   */
  async #changedIn(def: CheckDefinition): Promise<string> {
    const row = await this.#a.store.get<{ path: string }>(
      `SELECT c.path FROM check_runs r JOIN threads t ON t.id = r.thread_id
         JOIN checkouts c ON c.id = t.checkout_id
         WHERE r.check_id = ? AND json_extract(c.doc, '$.removedAt') IS NULL
         ORDER BY r.id DESC LIMIT 1`,
      [def.id],
    );
    return row?.path || (await loadProject(this.#a.store, def.projectId)).path;
  }

  #put(tx: Tx, def: CheckDefinition, prevRev: number | null): void {
    if (prevRev === null) {
      tx.write({
        sql: `INSERT INTO check_definitions (id, rev, project_id, version, state, doc)
              VALUES (?, ?, ?, ?, ?, ?)`,
        params: [def.id, def.rev, def.projectId, def.version, def.state, JSON.stringify(def)],
        expectChanges: 1,
      });
    } else {
      tx.write({
        sql: `UPDATE check_definitions SET rev = ?, version = ?, state = ?, doc = ?
              WHERE id = ? AND rev = ?`,
        params: [def.rev, def.version, def.state, JSON.stringify(def), def.id, prevRev],
        expectChanges: 1,
      });
    }
    tx.change({ op: "upsert", ref: { type: "checkDefinition", id: def.id }, value: def }, [
      `project:${def.projectId}`,
    ]);
    tx.revs[`checkDefinition:${def.id}`] = def.rev;
  }
}
