// Check definitions (PLAN.md "Files, checks and Git", lifecycle.md §9.2): suggested from project
// files, saved (which is Morgan's approval) with the input hashes that pin them, re-approved after
// a change, enabled or disabled, removed. Only an approved definition ever runs (I-K2).
import type { engine } from "@mythra/core";
import { computeInputHashes, suggestChecks } from "@mythra/exec";
import type { CheckDefinition, CheckDraft, CheckId, ProjectId } from "@mythra/protocol";
import {
  type Attached,
  EngineError,
  invalidState,
  loadProject,
  notFound,
  parseAll,
  type Tx,
} from "./base.ts";

const LIVE = "('queued', 'preparing', 'running', 'verifying')";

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

  async forProject(projectId: string): Promise<CheckDefinition[]> {
    return parseAll<CheckDefinition>(
      await this.#a.store.all(
        "SELECT doc FROM check_definitions WHERE project_id = ? ORDER BY id",
        [projectId],
      ),
    );
  }

  /** `checks.suggest`: candidates from the project's files. Nothing runs. */
  async suggest(projectId: string): Promise<{ suggestions: CheckDraft[] }> {
    const project = await loadProject(this.#a.store, projectId);
    return { suggestions: (await suggestChecks(project.path)).map((s) => s.draft) };
  }

  /** `checks.save`: a new approved definition, or a new approved version of one. */
  async save(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const a = call.args as { projectId: ProjectId; checkId?: CheckId; draft: CheckDraft };
    if (a.draft.kind !== "candidate") {
      throw new EngineError("CAPABILITY_UNSUPPORTED", "reproduction checks come in a later build");
    }
    const project = await loadProject(this.#a.store, a.projectId);
    if (!project.trusted) {
      throw new EngineError("PROJECT_UNTRUSTED", "checks run only in trusted projects");
    }
    const prev = a.checkId ? await this.load(a.checkId) : null;
    if (prev) {
      checkRev(call.expectRev, prev.rev);
      if (prev.projectId !== project.id) throw notFound("check", prev.id);
    }
    const draft = { ...a.draft, command: a.draft.command.trim() };
    const def: CheckDefinition = {
      ...draft,
      id: prev?.id ?? this.#a.host.ports.ids.next("CheckId"),
      rev: prev ? prev.rev + 1 : 0,
      projectId: project.id,
      version: prev ? prev.version + 1 : 1,
      state: "approved",
      inputHashes: await computeInputHashes(project.path, draft),
      approvedAt: call.at,
      approvedBy: call.principal.id,
    };
    this.#put(tx, def, prev?.rev ?? null);
    return { checkId: def.id, version: def.version };
  }

  /** `checks.reapprove`: the definition or one of its inputs changed (K4); approve it as it is now. */
  async reapprove(call: engine.CommandCall, tx: Tx): Promise<unknown> {
    const { checkId } = call.args as { checkId: CheckId };
    const prev = await this.load(checkId);
    checkRev(call.expectRev, prev.rev);
    if (prev.state !== "needsReapproval") {
      throw invalidState(prev.state, "only a check that needs re-approval can be re-approved");
    }
    const project = await loadProject(this.#a.store, prev.projectId);
    const def: CheckDefinition = {
      ...prev,
      rev: prev.rev + 1,
      version: prev.version + 1,
      state: "approved",
      inputHashes: await computeInputHashes(project.path, prev),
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
    const runs = await store.all<{ id: string; thread_id: string }>(
      "SELECT id, thread_id FROM check_runs WHERE check_id = ?",
      [checkId],
    );
    tx.write({ sql: "DELETE FROM check_runs WHERE check_id = ?", params: [checkId] });
    tx.write({
      sql: "DELETE FROM check_definitions WHERE id = ? AND rev = ?",
      params: [checkId, prev.rev],
      expectChanges: 1,
    });
    for (const r of runs) {
      tx.change({ op: "remove", ref: { type: "checkRun", id: r.id } }, [`thread:${r.thread_id}`]);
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
