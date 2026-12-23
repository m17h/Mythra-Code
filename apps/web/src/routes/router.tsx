import {
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  redirect,
} from "@tanstack/react-router";
import { Frame } from "../frame/Frame.tsx";
import { openingPlace } from "../frame/opening.ts";
import { type ProjectSearch, parseProjectSearch } from "../project/nav.ts";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settings-sections.ts";

/**
 * Routes. The URL is the one source of where you are, so Back, Alt+← and a reload all agree.
 *
 *   /new?project=…  /new?chat=true          new thread, or a new chat (no project)
 *   /projects/$p/threads/$t                 a thread
 *   /projects/$p/threads/$t/agents/$agent   a sub-agent's thread, pushed over its thread (M3.12)
 *   /projects/$p/threads/$t/receipt?from=   the attempt's Receipt (M2.11)
 *   /projects/$p/plan?file=                 the project's plan as a board (M5.2)
 *   /inbox                                  what waits on you (M2.11)
 *   /usage                                  usage (its own item)
 *   ?settings=<section>                     Settings, a layer over whatever is on screen
 *   ?projectSettings=<p>&section=<s>        a project's page, a layer (project/nav.ts)
 *   ?setup=new|<p>&step=<s>                 Add project, or setting a project up again
 */
// The router loads a page's code before it switches to it. React.lazy shows the Suspense fallback
// instead, and React holds whatever replaces a fallback back for 300 ms: that was most of the wait
// when opening the first thread.
const NewThreadPage = lazyRouteComponent(() => import("./NewThreadPage.tsx"), "NewThreadPage");
const ThreadPage = lazyRouteComponent(() => import("./ThreadPage.tsx"), "ThreadPage");
const ReceiptPage = lazyRouteComponent(() => import("../receipt/ReceiptPage.tsx"), "ReceiptPage");
const InboxPage = lazyRouteComponent(() => import("../inbox/InboxPage.tsx"), "InboxPage");
const UsagePage = lazyRouteComponent(() => import("../usage/UsagePage.tsx"), "UsagePage");
const PlanPage = lazyRouteComponent(() => import("../plan/PlanPage.tsx"), "PlanPage");

interface RootSearch extends ProjectSearch {
  settings?: SettingsSection;
}

const root = createRootRoute({
  component: Frame,
  validateSearch: (search: Record<string, unknown>): RootSearch => {
    const s = search.settings;
    const project = parseProjectSearch(search);
    return typeof s === "string" && (SETTINGS_SECTIONS as readonly string[]).includes(s)
      ? { ...project, settings: s as SettingsSection }
      : project;
  },
});

const index = createRoute({
  getParentRoute: () => root,
  path: "/",
  beforeLoad: () => {
    // `to` with no $params is used as written, so a remembered thread path works here too.
    throw redirect({ to: openingPlace() as "/new", replace: true });
  },
});

const newThreadRoute = createRoute({
  getParentRoute: () => root,
  path: "/new",
  validateSearch: (search: Record<string, unknown>): { project?: string; chat?: boolean } => ({
    ...(typeof search.project === "string" ? { project: search.project } : {}),
    ...(search.chat === true || search.chat === "true" ? { chat: true } : {}),
  }),
  component: NewThreadPage,
});

const threadRoute = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId/threads/$threadId",
  component: ThreadPage,
});

/** The sub-agent view: a child of the thread route, so the thread stays mounted under it. */
const agentRoute = createRoute({
  getParentRoute: () => threadRoute,
  path: "/agents/$agentId",
});

/** Its own page, not pushed over the thread: the thread's row stays current in the sidebar. */
const receiptRoute = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId/threads/$threadId/receipt",
  validateSearch: (search: Record<string, unknown>): { from?: "inbox" } =>
    search.from === "inbox" ? { from: "inbox" } : {},
  component: ReceiptPage,
});

const planRoute = createRoute({
  getParentRoute: () => root,
  path: "/projects/$projectId/plan",
  validateSearch: (search: Record<string, unknown>): { file?: string } =>
    typeof search.file === "string" && search.file ? { file: search.file } : {},
  component: PlanPage,
});

const inbox = createRoute({ getParentRoute: () => root, path: "/inbox", component: InboxPage });
const usage = createRoute({ getParentRoute: () => root, path: "/usage", component: UsagePage });

const routeTree = root.addChildren([
  index,
  newThreadRoute,
  threadRoute.addChildren([agentRoute]),
  receiptRoute,
  planRoute,
  inbox,
  usage,
]);

export const router = createRouter({
  routeTree,
  history: createHashHistory(),
  defaultNotFoundComponent: () => null,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
