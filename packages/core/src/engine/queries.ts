// Queries: side-effect free reads. Those this item owns are answered here; the rest go to the
// feature port that owns them, or fail with CAPABILITY_UNSUPPORTED.
import type { Checkout, Item, QueryName, Thread, Turn } from "@mythra/protocol";
import { criteriaHistory } from "../criteria/read.ts";
import { readFiles } from "../evidence/read.ts";
import { locateFiles } from "../files/locate.ts";
import { searchFiles } from "../files/search.ts";
import { previewChanges } from "../findings/request.ts";
import { previewHandoff } from "../handoff/preview.ts";
import { previewLand } from "../land/facts.ts";
import { pullRequestInfo } from "../land/merge-pr.ts";
import { readBoard } from "../plans/board.ts";
import { listPlans } from "../plans/files.ts";
import { previewTick } from "../plans/tick-facts.ts";
import { remoteStatus } from "../remotes/status.ts";
import { searchMessages } from "../search/search.ts";
import type { Row } from "../store/messages.ts";
import { previewUndo } from "../undo/plan.ts";
import { readBlob } from "../visuals/blob-read.ts";
import { agentContext } from "./agent-context.ts";
import { cleanupPreview } from "./cleanup/preview.ts";
import type { EngineCore } from "./core.ts";
import { type DiffScope, diffFile, diffSummary } from "./diffs.ts";
import { unsupported } from "./errors.ts";
import { projectGitState } from "./handlers/project-git.ts";
import { firstPage, turnsWithin } from "./item-turns.ts";
import { featureFor } from "./routes.ts";
import { parseDocs } from "./rows.ts";

// biome-ignore lint/suspicious/noExplicitAny: params were parsed against the method's schema
type Params = any;

export async function runQuery(core: EngineCore, method: QueryName, p: Params): Promise<unknown> {
  const { store, ports } = core;
  switch (method) {
    case "thread.items": {
      const limit = p.limit ?? 100;
      const after = p.afterSeq !== undefined;
      const page = async (rows: Row[], more: boolean, newestFirst = false) => {
        const items = parseDocs<Item>(rows);
        const turnIds = JSON.stringify([...new Set(items.flatMap((i) => i.turnId ?? []))]);
        const turns = await store.all(
          `SELECT doc FROM turns WHERE id IN (${turnsWithin("SELECT value FROM json_each(?)")})
             ORDER BY seq`,
          [turnIds],
        );
        if (newestFirst) items.reverse();
        return { items, hasMore: more, turns: parseDocs<Turn>(turns) };
      };
      if (p.itemIds) {
        const found = await store.all(
          `SELECT doc FROM items WHERE thread_id = ? AND id IN (SELECT value FROM json_each(?))
             ORDER BY seq`,
          [p.threadId, JSON.stringify(p.itemIds)],
        );
        return page(found, false);
      }
      const rows = await store.all(
        after
          ? "SELECT doc FROM items WHERE thread_id = ? AND seq > ? ORDER BY seq LIMIT ?"
          : "SELECT doc FROM items WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
        [p.threadId, after ? p.afterSeq : (p.beforeSeq ?? Number.MAX_SAFE_INTEGER), limit + 1],
      );
      const first = firstPage(rows, limit);
      return page(first.rows, first.more, !after);
    }
    case "thread.turns": {
      const limit = p.limit ?? 20;
      const rows = await store.all(
        "SELECT doc FROM turns WHERE thread_id = ? AND seq < ? ORDER BY seq DESC LIMIT ?",
        [p.threadId, p.beforeSeq ?? Number.MAX_SAFE_INTEGER, limit + 1],
      );
      return {
        turns: parseDocs<Turn>(rows.slice(0, limit)).reverse(),
        hasMore: rows.length > limit,
      };
    }
    case "threads.list": {
      const limit = p.limit ?? 50;
      const offset = p.cursor ? Number(p.cursor) || 0 : 0;
      const rows = await store.all(
        `SELECT doc FROM threads WHERE (? IS NULL OR project_id = ?)
           AND (state = 'archived') = ? AND json_extract(doc, '$.removedAt') IS NULL
           ORDER BY updated_at DESC, id LIMIT ? OFFSET ?`,
        [p.projectId ?? null, p.projectId ?? null, p.archived ? 1 : 0, limit + 1, offset],
      );
      const threads = parseDocs<Thread>(rows.slice(0, limit));
      return rows.length > limit ? { threads, cursor: String(offset + limit) } : { threads };
    }
    case "cleanup.preview":
      return cleanupPreview(core, p);
    case "checkout.list":
      return {
        checkouts: parseDocs<Checkout>(
          await store.all("SELECT doc FROM checkouts WHERE project_id = ? ORDER BY created_at", [
            p.projectId,
          ]),
        ),
      };
    case "checkout.liveTree":
      return { tree: (await readFiles(core, p.threadId)).tree };
    case "criteria.history":
      return criteriaHistory(core, p);
    case "attempt.changesPreview":
      return previewChanges(core, p);
    case "diff.summary":
      return diffSummary(store, ports.git, p.threadId, p.scope as DiffScope);
    case "diff.file":
      return diffFile(store, ports.git, p);
    case "thread.agentContext":
      return agentContext(core, p);
    case "handoff.preview":
      return previewHandoff(core, p);
    case "undo.preview":
      return previewUndo(core, p);
    case "land.preview":
      return previewLand(core, p);
    case "land.pullRequest":
      return pullRequestInfo(core, p);
    case "git.remote":
      return remoteStatus(core, p);
    case "github.status": {
      if ((await ports.git.hasIdentity?.()) ?? true) return { identity: "own" };
      return { identity: (await ports.features.github?.identity?.()) ? "github" : "none" };
    }
    case "plan.list":
      return listPlans(core, p);
    case "plan.read":
      return readBoard(core, p);
    case "plan.tickPreview":
      return previewTick(core, p);
    case "project.gitState":
      return projectGitState(core, p);
    case "messages.search":
      return searchMessages(store, p);
    case "files.search":
      return searchFiles(core, p);
    case "files.locate":
      return { files: await locateFiles(store, ports.git, p.threadId, p.paths) };
    case "blob.read":
      return readBlob(store, ports.blobs, p);
    case "providers.models": {
      const models = ports.providers.models ? await ports.providers.models(p.provider) : [];
      return { models };
    }
    default: {
      const feature = featureFor(method);
      const port = feature ? ports.features[feature] : null;
      if (!port?.query) throw unsupported(method);
      return port.query(method, p);
    }
  }
}
