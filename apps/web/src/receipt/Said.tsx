// What was said in an attempt, kept apart from what Mythra observed: by its agent when the run ended,
// and by you after its first message. Attempts at a task start from the same words, so the one that
// heard more isn't judged like the others.
import type { EntityOf } from "@mythra/client";
import type { AttemptTotals } from "@mythra/protocol";
import { useState } from "react";
import { agentName } from "../composer/binding.ts";
import { useModels } from "../composer/useModels.ts";
import { when } from "../done-when/model.ts";
import { useLaunches } from "../thread-about/data.ts";
import { FileLinks } from "../timeline/markdown/FileLinks.tsx";
import { Markdown } from "../timeline/markdown/Markdown.tsx";
import { LinkedText, useOpenUrl } from "../timeline/markdown/WebLink.tsx";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import rc from "./Receipt.module.css";
import styles from "./Said.module.css";

type Receipt = EntityOf<"receipt">;
export type Instructions = NonNullable<AttemptTotals["instructions"]>;

/** "2 extra instructions": what an attempt was told after its first message. */
export const extraWords = (n: number) => `${n} extra ${n === 1 ? "instruction" : "instructions"}`;

/** Under the attempt's outcome; nothing when its first message was all it got. */
export function Told({ threadId, all }: { threadId: string; all: Instructions }) {
  const [open, setOpen] = useState(false);
  const openUrl = useOpenUrl();
  // In a thread an agent launched, that agent's messages can't be told from yours (followups.md §2.4).
  const { launchedBy } = useLaunches(threadId);
  if (all.length === 0) return null;
  const now = new Date();
  return (
    <div className={styles.told}>
      <button
        type="button"
        className={styles.fold}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <Icon name="chevron-right" size={12} />
        Got {extraWords(all.length)}
        {!launchedBy && " from you"}
      </button>
      {open && (
        <ol className={styles.words} aria-label="What it was told after its first message">
          {all.map((i) => (
            <li key={i.itemId}>
              <time dateTime={i.at}>{when(i.at, now)}</time>
              <span className={styles.text}>
                {i.text.trim() ? (
                  <LinkedText text={i.text.trim()} openUrl={openUrl} />
                ) : (
                  "An image, without words"
                )}
                {i.truncated && "…"}
              </span>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** The agent's report, or, when it filed none, the last thing it said. */
export function AgentSays({ receipt }: { receipt: Receipt }) {
  const provider = String(receipt.provider);
  const model = agentName(useModels([provider]).get(provider), receipt.model);
  const r = receipt.agentReport;
  const last = receipt.lastMessage;
  const openUrl = useOpenUrl();
  return (
    <section className={rc.sec} aria-labelledby="rc-says">
      <h2 className={rc.secHead} id="rc-says">
        Agent says <span className={rc.meta}>{model}</span>
      </h2>
      {r ? (
        <div className={styles.says}>
          <p>
            <LinkedText text={r.summary} openUrl={openUrl} />
          </p>
          <ReportList title="Verified" items={r.verified} />
          <ReportList title="Not verified" items={r.notVerified} />
          <ReportList title="Risks it sees" items={r.risks} />
          <ReportList title="Follow-ups" items={r.followUps} />
        </div>
      ) : last ? (
        <LastMessage key={receipt.id} id={receipt.id} threadId={receipt.threadId} message={last} />
      ) : (
        <p className={rc.quiet}>The agent didn't file a report for this run.</p>
      )}
    </section>
  );
}

/** Its last lines say what it still wants to know, so a long one is cut on screen, never here. */
function LastMessage({
  id,
  threadId,
  message,
}: {
  id: string;
  threadId: string;
  message: NonNullable<Receipt["lastMessage"]>;
}) {
  const openUrl = useOpenUrl();
  const [all, setAll] = useState(false);
  const long = message.text.length > 1_000 || message.text.split("\n").length > 14;
  return (
    <>
      <p className={rc.quiet}>
        It didn't file a report, so this is its last message, in its own words.
      </p>
      <blockquote className={styles.words} data-clamped={long && !all ? "" : undefined}>
        <FileLinks threadId={threadId} itemId={id}>
          <Markdown text={message.text} itemKey={id} openUrl={openUrl} visuals={false} />
        </FileLinks>
      </blockquote>
      {long && (
        <Button
          size="sm"
          variant="ghost"
          className={styles.more}
          aria-expanded={all}
          onClick={() => setAll(!all)}
        >
          {all ? "Show less" : "Show all"}
        </Button>
      )}
      {message.truncated && (all || !long) && (
        <p className={rc.note}>It goes on. The rest is in the attempt's thread.</p>
      )}
    </>
  );
}

function ReportList({ title, items }: { title: string; items: readonly string[] }) {
  const openUrl = useOpenUrl();
  if (items.length === 0) return null;
  return (
    <>
      <h3 className={styles.listHead}>{title}</h3>
      <ul>
        {items.map((t) => (
          <li key={t}>
            <LinkedText text={t} openUrl={openUrl} />
          </li>
        ))}
      </ul>
    </>
  );
}
