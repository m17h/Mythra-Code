// Answers the engine when an agent asks to see its own page (`mythra_show`'s `check`, protocol §5.5a):
// the page is drawn out of sight in this window, in the mode and column it has here, and its picture
// goes back. Nothing on screen changes. Any open window can answer; the engine takes the first.
import { type MythraClient, readBlobText } from "@mythra/client";
import { VISUAL_CHECK, type VisualCheckAsk } from "@mythra/protocol";
import { resolvedMode } from "../theme/appearance.ts";

/** The conversation's column where one is open; a narrow window has a narrow one. */
function columnWidth(): number {
  const row = document.querySelector<HTMLElement>("[data-conversation-scroll]");
  if (!row?.clientWidth) return VISUAL_CHECK.width;
  const pad = 24;
  return Math.max(280, Math.min(VISUAL_CHECK.width, row.clientWidth - 2 * pad));
}

async function outcomeOf(client: MythraClient, ask: VisualCheckAsk) {
  try {
    const content = ask.content ?? (ask.blob ? await readBlobText(client, ask.blob.digest) : "");
    const { picturePage } = await import("./picture.ts");
    const mode = ask.mode ?? resolvedMode();
    return await picturePage({ kind: ask.kind, title: ask.title, content, mode }, columnWidth());
  } catch (err) {
    const why = err instanceof Error ? err.message : String(err);
    return { failed: `No picture: ${why}`.slice(0, VISUAL_CHECK.messageChars) };
  }
}

export function answerPageChecks(client: MythraClient): () => void {
  return client.onVisualCheck((ask) => {
    void outcomeOf(client, ask)
      .then((outcome) => client.call("visual.checked", { checkId: ask.checkId, outcome }))
      .catch(() => {}); // the engine tells the agent there is no picture when nobody answers
  });
}
