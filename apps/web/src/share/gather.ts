// Everything a shared page shows, read before it's drawn: the whole conversation (the timeline holds
// only the pages scrolled to), the end of each command's output, and every visual and image as a
// still. Reads only; nothing in the thread changes.
import {
  type MythraClient,
  readBlobText,
  selectChildren,
  selectThread,
  selectThreadItems,
  utf8Length,
} from "@mythra/client";
import type { Still, Stills } from "../timeline/context.ts";
import { buildRows, type Row, type Turn } from "../timeline/rows.ts";
import { imageBytes } from "../timeline/visuals/content.ts";
import { type GalleryEntry, galleryOf } from "../timeline/visuals/gallery.ts";
import { redact } from "./redact.ts";
import { still } from "./snapshot.ts";

export interface ShareOptions {
  /** Commands, tool calls, file changes, sub-agents and answered requests. */
  work: boolean;
  mode: "light" | "dark";
  /** Write the user's home folder as `~`. */
  hideHome: boolean;
}

/** Whether a row is part of the conversation, or the work behind it. A new kind has to say. */
const PART: Record<Row["kind"], "conversation" | "work"> = {
  user: "conversation",
  text: "conversation",
  visual: "conversation",
  updated: "conversation",
  image: "conversation",
  notice: "conversation",
  report: "conversation",
  ended: "conversation",
  unknown: "conversation",
  run: "work",
  request: "work",
  agents: "work",
  native: "work",
  launched: "work",
};

export interface Gathered {
  threadId: string;
  rows: readonly Row[];
  messages: number;
  stills: Stills;
  /** Secrets taken out of the visuals' sources, before they were drawn. */
  secrets: number;
}

const PAGE = 200;
const OUTPUT_STEP = 1024 * 1024;
const OUTPUT_READS = 32;
/** The end of an output that goes in the file: a chatty build shouldn't make it megabytes. */
const OUTPUT_KEEP = 32 * 1024;
const AT_ONCE = 6;

async function loadAll(client: MythraClient, threadId: string, signal: AbortSignal) {
  for (;;) {
    signal.throwIfAborted();
    const page = selectThreadItems(client.store.getSnapshot(), threadId);
    if (!page.hasMore) return;
    // The timeline may be loading a page itself: then wait for that one.
    if (page.loadingOlder) await new Promise((r) => setTimeout(r, 50));
    else await client.loadOlderItems(threadId, PAGE);
  }
}

function rowsOf(client: MythraClient, threadId: string): readonly Row[] {
  const s = client.store.getSnapshot();
  const turns = new Map<string, Turn>();
  for (const t of s.entities.turn.values()) if (t.threadId === threadId) turns.set(t.id, t);
  const launches = [...s.entities.threadLaunch.values()]
    .filter((l) => l.launcherThreadId === threadId)
    .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  const { items } = selectThreadItems(s, threadId);
  return buildRows({ items, turns, children: selectChildren(s, threadId), launches });
}

async function readOutput(client: MythraClient, outputId: string) {
  let tail = "";
  let offset = 0;
  let truncated = false;
  for (let i = 0; i < OUTPUT_READS; i++) {
    const part = await client.call("output.read", { outputId, offset, length: OUTPUT_STEP });
    tail += part.data;
    if (tail.length > OUTPUT_KEEP) {
      const from = tail.indexOf("\n", tail.length - OUTPUT_KEEP);
      tail = tail.slice(from < 0 ? -OUTPUT_KEEP : from + 1);
      truncated = true;
    }
    if (i === 0 && part.offset > 0) truncated = true;
    const read = utf8Length(part.data);
    // A few bytes short of a step can be a character cut at its end; a command still running has no
    // end, only nothing more for now.
    if (part.eof || read < OUTPUT_STEP - 4) return { tail, truncated };
    offset = part.offset + read;
  }
  return { tail, truncated: true };
}

const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error ?? new Error("It couldn't be read."));
    r.readAsDataURL(blob);
  });

async function each<T>(list: readonly T[], signal: AbortSignal, run: (one: T) => Promise<void>) {
  const left = [...list];
  const worker = async () => {
    for (let one = left.shift(); one !== undefined; one = left.shift()) {
      signal.throwIfAborted();
      await run(one);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
}

export async function gather(
  client: MythraClient,
  threadId: string,
  o: ShareOptions,
  signal: AbortSignal,
): Promise<Gathered> {
  const letGo = client.keepItems(threadId);
  let all: readonly Row[];
  try {
    await loadAll(client, threadId, signal);
    all = rowsOf(client, threadId);
  } finally {
    letGo();
  }
  const rows = o.work ? all : all.filter((r) => PART[r.kind] === "conversation");
  let secrets = 0;

  const outputs = new Map<string, { tail: string; truncated: boolean }>();
  const ids = rows.flatMap((r) =>
    r.kind === "run" ? r.work.flatMap((w) => ("tool" in w && w.outputId ? [w.outputId] : [])) : [],
  );
  await each([...new Set(ids)], signal, async (id) => {
    // One that can't be read says so in its place; the rest of the thread is worth sharing.
    await readOutput(client, id).then(
      (out) => outputs.set(id, out),
      () => {},
    );
  });

  const picture = async (e: GalleryEntry): Promise<Still> => {
    if (e.type === "image") {
      const { blob } = await imageBytes(client, e.item.blob.digest, e.item.mime);
      return { src: await dataUrl(blob), mode: o.mode };
    }
    const source =
      e.content ??
      e.item?.content ??
      (e.item?.blob ? await readBlobText(client, e.item.blob.digest) : undefined);
    if (source === undefined) return { error: "This visual has no content." };
    // Before it's drawn: nobody can take a key out of a picture.
    const clean = redact(source, o.hideHome);
    secrets += clean.secrets;
    return still(e.kind, e.title, clean.text, o.mode);
  };
  const pictures = new Map<string, Still>();
  await each(galleryOf(rows), signal, async (e) => {
    const drawn = await picture(e).catch((err: unknown) => ({
      error: err instanceof Error ? err.message : String(err),
    }));
    pictures.set(e.key, drawn);
  });
  signal.throwIfAborted();

  // An update from a sub-agent is Mythra talking to the agent, drawn as one line.
  const messages = rows.filter(
    (r) => r.kind === "text" || (r.kind === "user" && r.item.origin !== "childWake"),
  ).length;
  return { threadId, rows, messages, stills: { pictures, outputs }, secrets };
}

/** The thread's own facts for the page's head. */
export function headOf(client: MythraClient, threadId: string) {
  const s = client.store.getSnapshot();
  const thread = selectThread(s, threadId);
  return { thread, project: thread && s.entities.project.get(thread.projectId) };
}
