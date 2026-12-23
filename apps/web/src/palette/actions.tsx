// The palette's Actions group (keyboard.md › Global): every action is an engine command or a route
// the app already has, named the way its own control names it, with that control's shortcut.
import { selectConnection, selectThread } from "@mythra/client";
import { useNavigate, useParams, useRouter } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { goBack } from "../agents/back.ts";
import { useAgentNames, useAgentsAtWork } from "../agents/data.ts";
import { stopOnScreen } from "../composer/stopKey.ts";
import { CHAT_NO_RUN, useIsChat, userProjects } from "../data/chats.ts";
import { useCanCall } from "../data/commands.ts";
import { useInbox } from "../data/frame.ts";
import { useProjects, useSelector } from "../data/hooks.ts";
import { openDiskSpace } from "../disk/open.ts";
import { useRunConfig } from "../drawer/data.ts";
import { DrawerIcon } from "../drawer/icons.tsx";
import { openRunCommands, runName, useRunActions } from "../drawer/runState.ts";
import { openGuide } from "../frame/guide.ts";
import { useFrame } from "../frame/state.tsx";
import { openTour, useOnboarding } from "../onboarding/progress.ts";
import { planPath } from "../plan/nav.ts";
import { useProjectNav } from "../project/nav.ts";
import { useSettingsNav } from "../routes/nav.ts";
import { openShare } from "../share/open.ts";
import { getAppearance, setAppearance } from "../theme/persist.ts";
import { useCapability } from "../thread-about/data.ts";
import { Icon, type IconName } from "../ui/Icon.tsx";
import { useInboxItems } from "./inbox.tsx";
import type { PaletteCommand, PaletteItem } from "./types.ts";

const AWAY = "Waiting for the engine";
const ACTIVE = new Set(["queued", "starting", "running", "stopping"]);

const icon = (name: IconName) => <Icon name={name} size={16} />;

type More = Partial<Omit<PaletteItem, "id" | "label" | "group" | "icon" | "primary">> & {
  /** What the footer says Enter does ("open", "stop"); "run" when unset. */
  verb?: string;
  disabled?: string | undefined;
};

function action(
  id: string,
  label: string,
  glyph: ReactNode,
  run: () => void,
  more: More = {},
): PaletteItem {
  const { verb = "run", disabled, ...rest } = more;
  const primary: PaletteCommand = { label: verb, run, disabled };
  return { id: `action:${id}`, group: "Actions", label, icon: glyph, primary, ...rest };
}

/**
 * Run for the thread on screen, as its Run control offers it (F5, Shift+F5); an agent has none, and
 * a chat says why it has none.
 */
function useRunItems(
  projectId: string | undefined,
  threadId: string | undefined,
  chat: boolean,
): PaletteItem[] {
  const actions = useRunActions(threadId ?? "");
  const { config } = useRunConfig(threadId && !chat ? projectId : undefined);
  const ready = useSelector(selectConnection).phase === "ready";
  if (!threadId) return [];
  if (chat) {
    return [
      action("run", "Run", icon("play"), () => {}, {
        keywords: ["run", "start the app", "dev server", "launch"],
        disabled: CHAT_NO_RUN,
      }),
    ];
  }
  const [first, ...others] = config?.commands ?? [];
  const cantStart = !ready ? AWAY : !actions.canStart ? "This device can't start Run" : undefined;
  const edit: PaletteCommand = { label: "edit the commands", run: () => openRunCommands(threadId) };
  const keywords = ["run", "start the app", "dev server", "launch"];
  const named = (c: (typeof others)[number]) =>
    action(`run-${c.id}`, `Run ${c.name}`, icon("play"), () => void actions.start(c.id), {
      sub: c.run,
      keywords: ["run"],
      disabled: cantStart,
      second: edit,
    });
  if (actions.live) {
    const running = actions.run && runName(actions.run);
    const rest = (config?.commands ?? []).filter((c) => c.id !== actions.run?.commandId);
    return [
      action(
        "run",
        "Restart",
        <DrawerIcon name="restart" size={16} />,
        () => void actions.start(),
        {
          sub: running,
          keys: "F5",
          keywords: [...keywords, "restart"],
          suggested: true,
          verb: "restart",
          disabled: cantStart,
          second: edit,
        },
      ),
      action("run-stop", "Stop the run", icon("stop"), actions.stop, {
        sub: running,
        keys: "Shift+F5",
        keywords: ["run", "dev server", "kill"],
        suggested: true,
        verb: "stop",
        disabled: !ready ? AWAY : !actions.canStop ? "This device can't stop Run" : undefined,
      }),
      ...rest.map(named),
    ];
  }
  if (!first) {
    // F5 with no Run command opens the setup, as the Run control does.
    return [
      action("run", "Set up Run…", icon("play"), () => openRunCommands(threadId), {
        keys: "F5",
        keywords,
        suggested: true,
        verb: "open",
      }),
    ];
  }
  return [
    action("run", "Run", icon("play"), () => void actions.start(), {
      sub: first.name,
      keys: "F5",
      keywords,
      suggested: true,
      disabled: cantStart,
      second: edit,
    }),
    ...others.map(named),
  ];
}

/** Stop (Ctrl+.): the agent of the thread on screen, through the same path as the key. */
function useStopItem(threadId: string | undefined, subAgent: boolean): PaletteItem[] {
  const thread = useSelector((s) => (threadId ? selectThread(s, threadId) : undefined));
  const turn = useSelector((s) =>
    thread?.activeTurnId ? s.entities.turn.get(thread.activeTurnId) : undefined,
  );
  const canStop = useCanCall("turn.stop");
  const name = useAgentNames([thread]);
  if (!thread || !turn || !ACTIVE.has(String(turn.status))) return [];
  const stopping = turn.status === "stopping" || turn.stopRequested;
  const label = subAgent ? "Stop this agent" : `Stop ${name(thread)}`;
  return [
    action("stop-agent", label, icon("stop"), stopOnScreen, {
      sub: thread.title,
      keys: "Ctrl+.",
      keywords: ["stop the agent", "interrupt", "cancel"],
      suggested: true,
      verb: "stop",
      disabled: stopping ? "Stopping…" : !canStop ? "This device can't stop agents" : undefined,
    }),
  ];
}

/** Each project's plan; the project on screen comes first, and before anything is typed. */
function usePlanItems(projectId: string | undefined): PaletteItem[] {
  const navigate = useNavigate();
  const served = useCapability("plans");
  const { projects } = useProjects();
  if (!served) return [];
  const here = (p: { id: string }) => Number(p.id === projectId);
  const list = [...userProjects(projects)].sort((a, b) => here(b) - here(a));
  return list.map((p) =>
    action(`plan:${p.id}`, "Plan", icon("board"), () => void navigate(planPath(p.id)), {
      sub: p.name,
      keywords: ["board", "milestones", "to do", "tasks", "PLAN.md"],
      suggested: p.id === projectId,
      verb: "open",
    }),
  );
}

export function useActionItems(): PaletteItem[] {
  const navigate = useNavigate();
  const router = useRouter();
  const frame = useFrame();
  const settings = useSettingsNav();
  const projects = useProjectNav();
  const { needs } = useInbox();
  const { projectId, threadId, agentId } = useParams({ strict: false }) as {
    projectId?: string;
    threadId?: string;
    agentId?: string;
  };
  const atWork = useAgentsAtWork(threadId);
  const parent = useSelector((s) => (agentId && threadId ? selectThread(s, threadId) : undefined));
  const chat = useIsChat(projectId);
  const chatsOn = useCapability("chats");
  const diskOn = useCapability("disk");
  const runItems = useRunItems(projectId, agentId ? undefined : threadId, chat);
  const stopItems = useStopItem(agentId ?? threadId, agentId !== undefined);
  const planItems = usePlanItems(projectId);
  const inboxItems = useInboxItems();
  const setup = useOnboarding();
  const n = needs.length;

  const items: PaletteItem[] = [
    ...inboxItems,
    action("new", "New thread", icon("compose"), () => void navigate({ to: "/new" }), {
      keys: "Ctrl+N",
      keywords: ["start", "task", "chat", "conversation"],
      suggested: true,
      verb: "open",
    }),
    ...(chatsOn
      ? [
          action(
            "new-chat",
            "New chat",
            icon("chat"),
            () => void navigate({ to: "/new", search: { chat: true } }),
            { keywords: ["chat", "ask", "question", "no project"], verb: "open" },
          ),
        ]
      : []),
    action("inbox", "Inbox", icon("inbox"), () => void navigate({ to: "/inbox" }), {
      sub: n ? `${n} ${n === 1 ? "needs" : "need"} you` : "Nothing needs you",
      keys: "Ctrl+1",
      keywords: ["desk", "requests", "approvals", "waiting on you", "review"],
      suggested: true,
      verb: "open",
    }),
    ...stopItems,
    ...runItems,
    ...planItems,
  ];
  if (agentId && threadId) {
    const back = `Back to ${parent?.title ?? "its thread"}`;
    items.push(
      action("back", back, icon("arrow-left"), () => goBack(router.history), {
        keys: "Alt+←",
        keywords: ["back", "parent thread", "leave the agent"],
        suggested: true,
        verb: "go back",
      }),
    );
  }
  items.push(
    action(
      "agents",
      frame.prefs.agentsOpen ? "Hide agents" : "Show agents",
      icon("agents"),
      frame.toggleAgents,
      {
        sub: atWork ? `${atWork} at work` : undefined,
        keys: "Ctrl+Shift+A",
        keywords: ["agents panel", "sub-agents"],
        suggested: true,
      },
    ),
  );
  if (threadId) {
    // The drawer belongs to the thread, also while one of its agents is pushed over it.
    const drawer = frame.drawer(threadId);
    const onTerminal = drawer.open && drawer.tab.startsWith("term");
    items.push(
      action(
        "terminal",
        "Open a terminal",
        icon("terminal"),
        () => frame.toggleDrawer(threadId, true, onTerminal ? undefined : "terminal"),
        {
          keys: "Ctrl+`",
          keywords: ["shell", "powershell", "command line", "console"],
          disabled: chat ? CHAT_NO_RUN : undefined,
        },
      ),
      action(
        "drawer",
        drawer.open ? "Hide Run and Terminal" : "Show Run and Terminal",
        icon("terminal"),
        () => frame.toggleDrawer(threadId),
        {
          keys: "Ctrl+J",
          keywords: ["drawer", "output", "logs"],
          disabled: chat ? CHAT_NO_RUN : undefined,
        },
      ),
    );
  }
  // An agent's own view has no Share: its thread is the one that's shared.
  if (threadId && !agentId) {
    items.push(
      action("share", "Share this thread…", icon("share"), () => openShare(threadId), {
        sub: "As a web page",
        keywords: ["export", "save as html", "send", "web page", "download", "print"],
        verb: "open",
      }),
    );
  }
  const dark = getAppearance().mode === "dark";
  items.push(
    action("usage", "Usage", icon("gauge"), () => void navigate({ to: "/usage" }), {
      keywords: ["cost", "spend", "billing", "limits", "tokens"],
      suggested: true,
      verb: "open",
    }),
    ...(diskOn
      ? [
          action("disk", "Disk space…", icon("disk"), openDiskSpace, {
            keywords: ["worktrees", "disk budget", "clean up", "free space", "storage"],
            verb: "open",
          }),
        ]
      : []),
    action("settings", "Settings", icon("gear"), () => settings.open(), {
      keys: "Ctrl+,",
      keywords: ["preferences", "options"],
      suggested: true,
      verb: "open",
    }),
    action("guide", "User guide", icon("book"), () => void openGuide().catch(() => {}), {
      sub: "Help, in your browser",
      keywords: ["help", "how to", "documentation", "docs", "manual"],
      suggested: true,
      verb: "open",
    }),
    ...(setup.at?.state === "later"
      ? [
          action("setup", "Finish setting up", icon("flag"), setup.resume, {
            keywords: ["onboarding", "welcome", "first run", "set up"],
            suggested: true,
            verb: "open",
          }),
        ]
      : []),
    action("tour", "Take the tour", icon("flag"), openTour, {
      sub: "How Mythra Code works",
      keywords: ["help", "how to", "onboarding", "welcome", "learn", "introduction"],
      verb: "open",
    }),
    action(
      "sidebar",
      frame.layout.sidebar === "closed" ? "Show sidebar" : "Hide sidebar",
      icon("sidebar"),
      frame.toggleSidebar,
      { keys: "Ctrl+B", keywords: ["projects list"] },
    ),
    action("add-project", "Add project", icon("folder-plus"), () => projects.openSetup("new"), {
      keywords: ["new project", "folder", "repository", "set up"],
      verb: "open",
    }),
    action(
      "mode",
      dark ? "Switch to light mode" : "Switch to dark mode",
      icon(dark ? "sun" : "moon"),
      () => setAppearance({ mode: dark ? "light" : "dark" }),
      { keywords: ["appearance", "theme", "dark", "light"] },
    ),
  );
  return items;
}
