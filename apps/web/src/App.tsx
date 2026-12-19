import type { MythraClient, TopicStatus } from "@mythra/client";
import { ProjectId, ThreadId } from "@mythra/protocol";
import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
  useNavigate,
} from "@tanstack/react-router";
import { lazy, Suspense } from "react";
import { EngineContext, useConnection, useDesk, useProjects } from "./data/hooks.ts";
import { useThreads } from "./data/threads.ts";

const NewThread = lazy(() => import("./NewThread.tsx").then((m) => ({ default: m.NewThread })));
const Thread = lazy(() => import("./Thread.tsx").then((m) => ({ default: m.Thread })));

function TopicMessage({ status }: { status: TopicStatus | undefined }) {
  if (status?.phase === "live") return null;
  if (status?.reason) return <p role="alert">{status.reason}</p>;
  return <p>{status?.phase === "stale" ? "Showing last known data" : "Loading…"}</p>;
}

function Connection() {
  const { connection, engine, status, notice, reconnect } = useConnection();
  const { phase, hello } = connection;
  return (
    <header className="flex flex-wrap items-center gap-3 border-b px-4 py-2">
      <strong>Mythra Code</strong>
      <span role="status">
        {phase === "versionMismatch" ? "Update this device" : phase}
        {phase === "ready" && hello && (
          <>
            {" "}
            · {hello.engine.hostName} · protocol {hello.protocol}
            {status?.phase === "live" && engine
              ? ` · engine ${engine.state} · dispatch ${engine.dispatch}`
              : ` · engine ${status?.reason ?? "syncing"}`}
          </>
        )}
        {connection.error && ` · ${connection.error}`}
      </span>
      {notice && <span>Last notice · {notice.message}</span>}
      {phase !== "ready" && phase !== "versionMismatch" && (
        <button type="button" onClick={reconnect}>
          Reconnect
        </button>
      )}
    </header>
  );
}

function Frame() {
  const { projects, status } = useProjects();
  return (
    <div className="flex h-dvh flex-col">
      <Connection />
      <div className="grid flex-1 min-h-0 grid-cols-[minmax(9rem,20%)_1fr]">
        <nav className="flex flex-col gap-3 overflow-y-auto p-4 border-r wrap-anywhere">
          <Link to="/">Desk</Link>
          <h2>Projects</h2>
          <TopicMessage status={status} />
          {[...projects.values()].map((project) => (
            <Link key={project.id} to="/projects/$projectId" params={{ projectId: project.id }}>
              {project.name}
            </Link>
          ))}
          <Link className="mt-auto" to="/settings">
            Settings
          </Link>
        </nav>
        <main className="min-w-0 overflow-y-auto p-4">
          <Suspense fallback={<p>Loading…</p>}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

function Desk() {
  const { entries, status } = useDesk();
  return (
    <>
      <h1>Desk</h1>
      <TopicMessage status={status} />
      {status?.phase === "live" && !entries.length && <p>No items on the Desk.</p>}
      {entries.map((e) => (
        <div key={e.id} className="py-2">
          {e.threadId ? (
            <Link
              to="/projects/$projectId/threads/$threadId"
              params={{ projectId: e.projectId, threadId: e.threadId }}
            >
              {e.title}
            </Link>
          ) : (
            <Link to="/projects/$projectId" params={{ projectId: e.projectId }}>
              {e.title}
            </Link>
          )}
          <p>
            {e.kind === "deliveryUnknown" ? "Delivery unknown" : e.kind} · {e.detail}
          </p>
        </div>
      ))}
    </>
  );
}

function ThreadList({ projectId }: { projectId: ProjectId }) {
  const { projects } = useProjects();
  const { threads, loading, error, refresh, loadMore } = useThreads(projectId);
  return (
    <>
      <h1>{projects.get(projectId)?.name ?? projectId}</h1>
      <div className="flex gap-4 items-center py-3">
        <Link to="/projects/$projectId/new" params={{ projectId }}>
          New thread
        </Link>
        <button type="button" disabled={loading} onClick={refresh}>
          Refresh
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {threads.map((t) => (
        <div key={t.id} className="py-1">
          <Link to="/projects/$projectId/threads/$threadId" params={{ projectId, threadId: t.id }}>
            {t.title}
          </Link>
          {" · "}
          {t.activity}
        </div>
      ))}
      {loading && <p>Loading…</p>}
      {loadMore && (
        <button type="button" disabled={loading} onClick={loadMore}>
          More threads
        </button>
      )}
    </>
  );
}

const root = createRootRoute({
  component: Frame,
  notFoundComponent: () => <p>Page unavailable</p>,
});
const desk = createRoute({ getParentRoute: () => root, path: "/", component: Desk });
const settings = createRoute({
  getParentRoute: () => root,
  path: "/settings",
  component: () => <h1>Settings</h1>,
});
const project = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId",
  component: function ProjectPage() {
    const id = ProjectId.safeParse(project.useParams().projectId);
    return id.success ? <ThreadList key={id.data} projectId={id.data} /> : <p>Invalid project</p>;
  },
});
const start = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId/new",
  component: function StartPage() {
    const { projectId } = start.useParams();
    const navigate = useNavigate();
    const { projects, status } = useProjects();
    const current = projects.get(projectId);
    if (status?.phase !== "live") return <TopicMessage status={status} />;
    if (!current) return <p>Project unavailable</p>;
    return (
      <NewThread
        key={projectId}
        project={current}
        open={(threadId) =>
          void navigate({
            to: "/projects/$projectId/threads/$threadId",
            params: { projectId, threadId },
          })
        }
      />
    );
  },
});
const thread = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId/threads/$threadId",
  component: function ThreadPage() {
    const params = thread.useParams();
    const projectId = ProjectId.safeParse(params.projectId);
    const id = ThreadId.safeParse(params.threadId);
    return id.success && projectId.success ? (
      <Thread key={id.data} threadId={id.data} projectId={projectId.data} />
    ) : (
      <p>Invalid thread</p>
    );
  },
});

const routeTree = root.addChildren([desk, settings, project, start, thread]);
const router = createRouter({ routeTree, history: createHashHistory() });

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

export function App({ client }: { client: MythraClient }) {
  return (
    <EngineContext value={client}>
      <RouterProvider router={router} />
    </EngineContext>
  );
}
