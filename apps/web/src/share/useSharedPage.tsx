// Makes the page while the dialog is open, and again when an option changes: read the thread, draw
// it out of sight inside the app (so its rows find the engine, the router and the styles they need),
// wait for what the rows still ask the engine, and turn that into the file.
import type { MythraClient } from "@mythra/client";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { EngineContext, useClient } from "../data/hooks.ts";
import { type Gathered, gather, headOf, type ShareOptions } from "./gather.ts";
import { makePage, type Page } from "./page.ts";
import { SharedThread } from "./SharedThread.tsx";

export interface SharedPage extends Page {
  messages: number;
  bytes: number;
}

const tick = () => new Promise((r) => setTimeout(r, 0));

/** The engine's client, and when the rows drawn with it have every answer they asked for. */
function counted(client: MythraClient): { client: MythraClient; idle(): Promise<void> } {
  const open = new Set<Promise<unknown>>();
  const call = ((...args: Parameters<MythraClient["call"]>) => {
    const answer = client.call(...args);
    open.add(answer);
    const done = () => open.delete(answer);
    answer.then(done, done);
    return answer;
  }) as MythraClient["call"];
  return {
    client: { ...client, call },
    async idle() {
      // An answer can make a row ask for more, once it's drawn: quiet twice in a row is quiet.
      for (let quiet = 0; quiet < 2; quiet++) {
        await tick();
        if (open.size) quiet = -1;
        await Promise.allSettled(open);
      }
    },
  };
}

interface Job {
  gathered: Gathered;
  head: ReturnType<typeof headOf>;
  options: ShareOptions;
  title: string;
  host: HTMLElement;
  engine: ReturnType<typeof counted>;
  signal: AbortSignal;
}

export function useSharedPage(
  threadId: string,
  title: string,
  { work, mode, hideHome }: ShareOptions,
): { page: SharedPage | null; error: string | null; drawing: ReactNode } {
  const client = useClient();
  const [job, setJob] = useState<Job | null>(null);
  const [page, setPage] = useState<SharedPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The title as it is when the page is made; a new one mid-way doesn't start over.
  const named = useRef(title);
  named.current = title;

  useEffect(() => {
    const stop = new AbortController();
    const host = document.createElement("div");
    host.style.display = "none";
    host.inert = true;
    document.body.append(host);
    setPage(null);
    setError(null);
    const options = { work, mode, hideHome };
    gather(client, threadId, options, stop.signal).then(
      (gathered) => {
        if (stop.signal.aborted) return;
        const head = headOf(client, threadId);
        const engine = counted(client);
        const title = named.current;
        setJob({ gathered, head, options, title, host, engine, signal: stop.signal });
      },
      (err: unknown) => {
        if (!stop.signal.aborted) setError(err instanceof Error ? err.message : String(err));
      },
    );
    return () => {
      stop.abort();
      setJob(null);
      host.remove();
    };
  }, [client, threadId, work, mode, hideHome]);

  // The rows are drawn by now: the portal below commits with the job.
  useEffect(() => {
    if (!job) return;
    const { gathered, host, engine, signal, options } = job;
    void (async () => {
      try {
        await engine.idle();
        if (signal.aborted) return;
        const made = await makePage(host, { ...options, title: job.title });
        if (signal.aborted) return;
        const bytes = new Blob([made.html]).size;
        const secrets = made.secrets + gathered.secrets;
        setPage({ ...made, secrets, messages: gathered.messages, bytes });
      } catch (err) {
        if (!signal.aborted) setError(err instanceof Error ? err.message : String(err));
      }
      if (!signal.aborted) setJob(null);
    })();
  }, [job]);

  const drawing =
    job &&
    createPortal(
      <EngineContext value={job.engine.client}>
        <SharedThread gathered={job.gathered} head={job.head} />
      </EngineContext>,
      job.host,
    );
  return { page, error, drawing };
}
