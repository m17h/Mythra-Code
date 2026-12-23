// One timeline row, by kind. Rows are memoized on their row object, which `buildRows` keeps
// identical while nothing in it changed, so a streaming reply re-renders only itself.
import { memo, useRef } from "react";
import { AgentBrief, WakeLine } from "../agents/AgentLines.tsx";
import dw from "../done-when/doneWhen.module.css";
import { DoneWhenUnder } from "../done-when/Lines.tsx";
import { PinAction, usePinBeside } from "../done-when/PinAction.tsx";
import { SentPassages } from "../feedback/Chips.tsx";
import { PassageLight } from "../feedback/PassageLight.tsx";
import { REPLY } from "../feedback/passage.ts";
import { MessageFootnotes } from "../thread-about/Footnotes.tsx";
import { LaunchRecord } from "../thread-about/LaunchRecord.tsx";
import { MessageLine } from "../undo/UndoAction.tsx";
import { AgentsRecord, NativeAgent } from "./AgentsRecord.tsx";
import { useTimelineEnv } from "./context.ts";
import { Icon } from "./icons.tsx";
import { FileLinks } from "./markdown/FileLinks.tsx";
import { Markdown } from "./markdown/Markdown.tsx";
import { settled } from "./markdown/settled.ts";
import { LinkedText } from "./markdown/WebLink.tsx";
import { EndedRow, NoticeRow, ReportRow, RequestRecord } from "./Records.tsx";
import { RunRow } from "./RunRow.tsx";
import type { ItemOf, Row } from "./rows.ts";
import styles from "./timeline.module.css";
import { ImageItem } from "./visuals/ImageItem.tsx";
import { UpdatedLine, VisualRow } from "./visuals/VisualRow.tsx";

export const RowView = memo(function RowView({ row }: { row: Row }) {
  switch (row.kind) {
    case "user":
      // A sub-agent's brief comes from its parent agent, not from you, and a wake is Mythra talking
      // to the agent (agents/AgentLines.tsx).
      if (row.item.origin === "delegated") return <AgentBrief item={row.item} />;
      if (row.item.origin === "childWake") return <WakeLine item={row.item} />;
      return <UserMessage item={row.item} />;
    case "run":
      return <RunRow rowKey={row.key} turn={row.turn} work={row.work} />;
    case "text":
      return <AssistantText item={row.item} />;
    case "visual":
      return <VisualRow item={row.item} versions={row.versions} />;
    case "updated":
      return <UpdatedLine item={row.item} latest={row.latest} />;
    case "image":
      return <ImageItem item={row.item} />;
    case "notice":
      return <NoticeRow item={row.item} />;
    case "request":
      return <RequestRecord item={row.item} />;
    case "report":
      return <ReportRow item={row.item} />;
    case "agents":
      return <AgentsRecord rowKey={row.key} agents={row.children} />;
    case "native":
      return <NativeAgent item={row.item} />;
    case "launched":
      return <LaunchRecord launches={row.launches} />;
    case "ended":
      return <EndedRow turn={row.turn} />;
    case "unknown":
      return (
        <div className={styles.rec}>
          <Icon name="info" className={styles.recIcon} />
          <span className={styles.recText}>Something this version can't show yet.</span>
        </div>
      );
  }
});

function UserMessage({ item }: { item: ItemOf<"user"> }) {
  const env = useTimelineEnv();
  const files = item.attachments.length;
  const bubble = useRef<HTMLDivElement>(null);
  const pin = { threadId: env.threadId, itemId: item.id, text: () => item.text, from: bubble };
  return (
    <div className={styles.user}>
      {item.feedback && (
        <SentPassages threadId={env.threadId} passages={item.feedback} saved={!!env.stills} />
      )}
      <MessageLine
        threadId={env.threadId}
        turnId={item.turnId}
        text={item.text}
        action={<PinAction {...pin} />}
      >
        <div ref={bubble} className={styles.bubble}>
          <LinkedText text={item.text} openUrl={env.openUrl} />
          <PassageLight itemId={item.id} box={bubble} />
        </div>
      </MessageLine>
      {files > 0 && (
        <div className={styles.attached}>
          {files} {files === 1 ? "attachment" : "attachments"}
        </div>
      )}
      <MessageFootnotes
        threadId={env.threadId}
        itemId={item.id}
        turnId={item.turnId ?? undefined}
      />
    </div>
  );
}

function AssistantText({ item }: { item: ItemOf<"assistant"> }) {
  const env = useTimelineEnv();
  const { box, onPointerOver, beside } = usePinBeside();
  return (
    <div className={styles.reply}>
      <div ref={box} className={dw.source} onPointerOver={onPointerOver} {...{ [REPLY]: item.id }}>
        <FileLinks threadId={env.threadId} itemId={item.id} off={item.streaming || !!env.stills}>
          <Markdown
            text={item.streaming ? settled(item.text) : item.text}
            itemKey={item.id}
            openUrl={env.openUrl}
            streaming={item.streaming}
          />
        </FileLinks>
        {!item.streaming && (
          <PinAction
            threadId={env.threadId}
            itemId={item.id}
            text={() => beside() ?? item.text}
            from={box}
            className={dw.gutter}
          />
        )}
        <PassageLight itemId={item.id} box={box} />
      </div>
      <DoneWhenUnder threadId={env.threadId} itemIds={item.id} />
    </div>
  );
}
