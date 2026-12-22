// Which thread the sidebar's Usage row follows, and what the user picked for it there (0019, G11). A
// pick in a thread is for that thread only: it lasts until the user goes to another thread or page,
// also through Settings and a sub-agent opened over it, and never changes the pin the engine keeps.
import { type EntityOf, selectThread } from "@mythra/client";
import { useParams, useSearch } from "@tanstack/react-router";
import { useState } from "react";
import { useSelector, useThreadUnavailable } from "../data/hooks.ts";
import { useProjectLayerOpen } from "../project/nav.ts";
import type { FooterThread } from "./footer.ts";

interface Pick {
  /** The thread the page is on, and the one on screen: a sub-agent's lies over its parent's. */
  readonly page: string;
  readonly thread: string;
  readonly id: string;
}

export interface Followed {
  /** The thread on screen; null off a thread, and for one that can't be shown. */
  readonly thread: FooterThread | null;
  /** On a thread the engine hasn't sent yet: the row keeps what it shows. */
  readonly loading: boolean;
  readonly picked: string | null;
  /** Absent off a thread, where a press pins instead. */
  readonly pick: ((id: string | null) => void) | undefined;
}

export function useFollowed(): Followed {
  const params = useParams({ strict: false }) as { threadId?: string; agentId?: string };
  const { settings } = useSearch({ strict: false }) as { settings?: string };
  const covered = useProjectLayerOpen() || settings !== undefined;
  const page = params.threadId;
  const id = covered ? undefined : (params.agentId ?? page);
  const unavailable = useThreadUnavailable(id);
  const entity: EntityOf<"thread"> | undefined = useSelector((s) =>
    id ? selectThread(s, id) : undefined,
  );
  const [pick, setPick] = useState<Pick | null>(null);
  if (pick && pick.page !== page) setPick(null);

  if (!id || !page || unavailable) {
    return { thread: null, loading: false, picked: null, pick: undefined };
  }
  return {
    thread: entity?.binding ?? null,
    loading: !entity,
    picked: pick?.page === page && pick.thread === id ? pick.id : null,
    pick: (next) => setPick(next === null ? null : { page, thread: id, id: next }),
  };
}
