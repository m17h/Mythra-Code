import { createContext, useContext, type ComponentType, type ContextType, type ReactNode } from "react";
import { useStore } from "zustand";
import type { Activity, ChatMessage } from "../types";
import type { ThreadTaskState } from "../lib/taskStore";
import type { ChildMailbox } from "../lib/childAgentMailbox";
import type { SubAgentControls } from "./SubAgentControls";
import type { ParentRunTurnLabel } from "./ParentRunLine";

export interface TimelineTaskSnapshot {
  activeThreadId: string | null;
  tasks: Readonly<Record<string, Pick<ThreadTaskState, "messages" | "status" | "activeTurnId" | "agents" | "approvals" | "error"> | undefined>>;
}
export interface TimelineTaskSource {
  getState: () => TimelineTaskSnapshot;
  getInitialState: () => TimelineTaskSnapshot;
  subscribe: (listener: (state: TimelineTaskSnapshot, previous: TimelineTaskSnapshot) => void) => () => void;
}
export type MessageFeedbackOpener = ((trigger: HTMLElement) => void) | null;
export interface TimelineEnvironment {
  tasks?: TimelineTaskSource;
  mailbox?: {
    get: (childId: string) => ChildMailbox | undefined;
    subscribe: (childId: string, listener: () => void) => () => void;
  };
  queuedSteerLabel?: string;
  /** Shows a queued steer instead of the local runtime's status, for another device's thread. */
  QueuedSteer?: ComponentType<{ message: ChatMessage }>;
  deliverSteerNow?: (threadId: string, turnId: string, runtimeId: string) => Promise<unknown>;
  Questions?: ComponentType<{ message: ChatMessage }>;
  MessageExtras?: ComponentType<{ message: ChatMessage }>;
  Feedback?: ComponentType<{ message: ChatMessage; children: (open: MessageFeedbackOpener) => ReactNode }>;
  /** Wraps a work-history step's shown output. Without it, the output is shown as is. */
  ActivityDetail?: ComponentType<{ activity: Activity; children: ReactNode }>;
  /** A viewer reads run history only from the machine that owns it. */
  SavedRunDiff?: ComponentType<{ turnId: string }>;
  Image?: ComponentType<{ path: string; name: string }>;
  /** Reads an image file that a message's Markdown points at (absolute, `~/`
   * or relative to `root`, the thread's folder). Without it, such images are
   * named with their path but not shown: the file is on another computer. */
  readImageFile?: (path: string, root: string) => Promise<Blob>;
  /** Registers a finished ```html-render document and returns the URL its
   * sandboxed frame loads. Without it, such blocks show their source. */
  htmlViews?: { register: (html: string) => Promise<string> };
  openExternalUrl?: (url: string) => Promise<unknown>;
  /** False keeps a link as readable text, for addresses that mean another machine. */
  canOpenLink?: (url: string) => boolean;
  canEdit?: boolean;
  canApprove?: boolean;
  canOpenSkills?: boolean;
  /** What a skill mention's link says it opens. Without it, Settings · Skills here. */
  skillLinkTitle?: (name: string) => string;
}

// There is intentionally no local fallback. An unwrapped descendant can display
// transcript text, but cannot observe or operate on this installation's data.
const INERT: TimelineEnvironment = Object.freeze({});
const EMPTY_TASKS: TimelineTaskSnapshot = { activeThreadId: null, tasks: {} };
const EMPTY_SOURCE: TimelineTaskSource = {
  getState: () => EMPTY_TASKS,
  getInitialState: () => EMPTY_TASKS,
  subscribe: () => () => {},
};
export const TimelineEnvironmentContext = createContext<TimelineEnvironment>(INERT);
// Independent contexts preserve existing update granularity: the clock must not
// invalidate message rows, nor should a parent label invalidate the whole log.
export const TimelineSubAgentControls = createContext<ContextType<typeof SubAgentControls>>(null);
export const TimelineSubAgentClock = createContext(0);
export const TimelineParentTurnLabel = createContext<ContextType<typeof ParentRunTurnLabel>>(null);
export const useTimelineEnvironment = () => useContext(TimelineEnvironmentContext);
export function useTimelineTask<T>(selector: (state: TimelineTaskSnapshot) => T): T {
  const environment = useTimelineEnvironment();
  return useStore(environment.tasks ?? EMPTY_SOURCE, selector);
}
