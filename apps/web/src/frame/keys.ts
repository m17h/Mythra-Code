import { useNavigate, useParams, useRouter, useSearch } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { goBack, trailOf } from "../agents/back.ts";
import { useIsChat } from "../data/chats.ts";
import { useOnboardingOpen } from "../onboarding/progress.ts";
import { togglePalette } from "../palette/store.ts";
import { useProjectLayerOpen, useProjectNav } from "../project/nav.ts";
import { useSettingsNav } from "../routes/nav.ts";
import { matches, typingTarget } from "../ui/keys.ts";
import { useFrame } from "./state.tsx";

/** A dialog that must be answered before anything else (the palette itself toggles). */
const MODAL = '[aria-modal="true"]:not([data-palette]), [role="alertdialog"]';

/**
 * The frame's global shortcuts, exactly as keyboard.md lists them. Menus, dialogs, tooltips and
 * toasts handle their own Esc first (and stop it), so Esc here only reaches the frame when nothing
 * above it is open. Esc never stops anything.
 */
export function useFrameKeys() {
  const frame = useFrame();
  const navigate = useNavigate();
  const router = useRouter();
  const settingsNav = useSettingsNav();
  const projectNav = useProjectNav();
  const projectLayer = useProjectLayerOpen();
  const params = useParams({ strict: false }) as {
    projectId?: string;
    threadId?: string;
    agentId?: string;
  };
  const { settings } = useSearch({ strict: false }) as { settings?: string };
  // A chat has no Run or terminal, so no drawer (decisions/0010).
  const chat = useIsChat(params.projectId);
  // The first-run setup covers the app and has keys of its own.
  const covered = useOnboardingOpen();
  const now = { frame, params, settings, projectLayer, navigate, router, settingsNav, projectNav };
  const live = useRef({ ...now, chat, covered });
  live.current = { ...now, chat, covered };

  useEffect(() => {
    // Back from a sub-agent needs to know where you came from (agents/back.ts).
    trailOf(live.current.router.history);
    // Where focus was before the drawer took it from a key, to give it back when it hides.
    let beforeDrawer: HTMLElement | null = null;

    const drawerKey = (open?: boolean, asked?: string) => {
      const { frame, params, chat } = live.current;
      if (!params.threadId || chat) return false;
      const was = frame.drawer(params.threadId).open;
      const want = open ?? !was;
      // Ctrl+` asks for a terminal; one already showing stays.
      const onTab =
        asked && !frame.drawer(params.threadId).tab.startsWith("term") ? asked : undefined;
      if (want !== was || onTab) frame.toggleDrawer(params.threadId, want, onTab);
      const tab = document.querySelector<HTMLElement>(
        `[data-drawer="${CSS.escape(params.threadId)}"] [role="tab"][aria-selected="true"]`,
      );
      if (want && !was) {
        beforeDrawer = document.activeElement as HTMLElement | null;
        tab?.focus({ preventScroll: true });
      } else if (!want && was) {
        if (beforeDrawer?.isConnected) beforeDrawer.focus({ preventScroll: true });
        beforeDrawer = null;
      }
      return true;
    };

    const onEscape = (e: KeyboardEvent) => {
      const { frame, params, settings, projectLayer, router, settingsNav, projectNav } =
        live.current;
      // It lies over a layer too (layout.ts).
      if (frame.layout.sidebar === "peek") return frame.toggleSidebar();
      if (settings) return settingsNav.close();
      // A project's layer hears Esc itself while focus is in it. Focus gets out when the first Esc
      // leaves a field, and when the button it was on goes away.
      if (projectLayer) return projectNav.close();
      if (frame.layout.agents === "over") return frame.toggleAgents();
      if (params.agentId && params.projectId && params.threadId) {
        // With a draft in a field, the first Esc only leaves the field (keeping the draft).
        if (typingTarget(e.target)) return (e.target as HTMLElement).blur();
        return goBack(router.history);
      }
    };

    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || live.current.covered) return;
      const { frame, navigate, router, settings, settingsNav } = live.current;
      // Under a dialog that must be answered first, nothing moves (and the browser's own key stays
      // out of it too).
      const modal = document.querySelector(MODAL) !== null;
      const run = (fn: () => unknown) => {
        e.preventDefault();
        if (!modal) fn();
      };
      if (matches(e, "Ctrl+K")) {
        // Not out of an open menu.
        if (e.target instanceof Element && e.target.closest('[role="menu"]')) return;
        return run(togglePalette);
      }
      if (matches(e, "Ctrl+N"))
        return run(async () => {
          await navigate({ to: "/new" });
          // Already on New thread, nothing arrives to take focus: the composer still gets it.
          if (router.state.location.pathname === "/new")
            requestAnimationFrame(() =>
              document.querySelector<HTMLElement>("[data-composer-room] textarea")?.focus(),
            );
        });
      if (matches(e, "Ctrl+1")) return run(() => navigate({ to: "/inbox" }));
      if (matches(e, "Ctrl+B")) return run(frame.toggleSidebar);
      if (matches(e, "Ctrl+Shift+A")) return run(frame.toggleAgents);
      if (matches(e, "Ctrl+,"))
        return run(() => (settings ? settingsNav.close() : settingsNav.open()));
      if (matches(e, "Ctrl+J")) {
        if (modal || drawerKey()) e.preventDefault();
        return;
      }
      if (matches(e, "Ctrl+`")) {
        if (modal || drawerKey(true, "terminal")) e.preventDefault();
        return;
      }
      // In a sub-agent, Alt+← goes where the Back pill does (one kind of Back, round 3.2).
      if (matches(e, "Alt+←")) return run(() => goBack(router.history));
      if (matches(e, "Alt+→")) return run(() => router.history.forward());
      if (modal) return;
      if (e.key === "Escape" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey) onEscape(e);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
}
