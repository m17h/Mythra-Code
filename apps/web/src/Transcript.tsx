import type { EntityOf } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { useVirtualizer } from "@tanstack/react-virtual";
import { useRef, useState } from "react";
import { useTranscript } from "./data/hooks.ts";

function ItemContent({ item }: { item: EntityOf<"item"> }) {
  switch (item.type) {
    case "user":
    case "assistant":
    case "reasoning":
    case "notice":
      return item.text;
    case "tool":
      return [item.title, item.status, item.command?.cmd, item.summary].filter(Boolean).join("\n");
    case "report":
      return item.report.summary;
    case "request":
      return item.requestId;
    default:
      return "Unsupported transcript item";
  }
}

export function Transcript({ threadId }: { threadId: ThreadId }) {
  const { items, hasMore, loadingOlder, status, loadOlder } = useTranscript(threadId);
  const [error, setError] = useState<string>();
  const viewport = useRef<HTMLDivElement>(null);
  const list = useVirtualizer({
    count: items.length,
    getScrollElement: () => viewport.current,
    estimateSize: () => 76,
    getItemKey: (i) => items[i]?.id ?? i,
    anchorTo: "end",
    followOnAppend: true,
    overscan: 5,
    initialOffset: (instance) => instance.getTotalSize(),
  });

  async function older() {
    setError(undefined);
    try {
      await loadOlder();
    } catch (err) {
      setError(String(err));
    }
  }

  return (
    <section aria-label="Transcript" className="flex min-h-32 flex-1 flex-col">
      <div className="mb-2 flex justify-between">
        {hasMore && (
          <button type="button" disabled={loadingOlder || status?.phase !== "live"} onClick={older}>
            {loadingOlder ? "Loading…" : "Load older messages"}
          </button>
        )}
        {items.length > 0 && (
          <button type="button" className="ml-auto" onClick={() => list.scrollToEnd()}>
            Latest
          </button>
        )}
      </div>
      {error && <p role="alert">{error}</p>}
      <div ref={viewport} className="flex-1 overflow-y-auto [overflow-anchor:none]">
        {items.length === 0 && <p>No messages yet.</p>}
        <div className="relative" style={{ height: list.getTotalSize() }}>
          {list.getVirtualItems().map((row) => {
            const item = items[row.index];
            if (!item) return null;
            return (
              <article
                key={row.key}
                data-index={row.index}
                ref={list.measureElement}
                className="absolute left-0 top-0 w-full py-2"
                style={{ transform: `translateY(${row.start}px)` }}
              >
                <strong className="capitalize">{item.type}</strong>
                <div className="whitespace-pre-wrap wrap-anywhere">
                  <ItemContent item={item} />
                </div>
              </article>
            );
          })}
        </div>
      </div>
    </section>
  );
}
