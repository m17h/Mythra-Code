// The board's columns: what's left to do and what agents have (what's done is in Done.tsx). Rows, not
// cards; each column is one Tab stop where ↑/↓ move.
import { useNavigate } from "@tanstack/react-router";
import { type CSSProperties, type ReactNode, type RefObject, useId, useRef } from "react";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useDeskByThread } from "../data/frame.ts";
import { useMinute } from "../frame/clock.ts";
import { useRovingRows } from "../frame/ProjectList.tsx";
import { age } from "../frame/threads.ts";
import { threadPath } from "../routes/nav.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { ItemText } from "./ItemText.tsx";
import {
  type Board,
  type Columns,
  type Group,
  type Item,
  type Link,
  linkLook,
  type Picks,
  pickState,
  type TodoRow,
  togglePick,
} from "./model.ts";
import styles from "./Plan.module.css";

/** Each link's thread as it is now, by task. */
export type Threads = ReadonlyMap<string, Link["thread"]>;

export function Column({
  title,
  count,
  children,
}: {
  title: string;
  count: number;
  children: (titleId: string) => ReactNode;
}) {
  const id = useId();
  return (
    <section className={styles.column} aria-labelledby={id}>
      <h2 className={styles.columnHead} id={id}>
        {title}
        <span className={styles.count}>{count}</span>
      </h2>
      {children(id)}
    </section>
  );
}

// ── To do ────────────────────────────────────────────────────────────────────────────────────────

export function Todo({
  listRef,
  board,
  groups,
  picked,
  blocked,
  onPicks,
}: {
  listRef: RefObject<HTMLDivElement | null>;
  board: Board;
  groups: readonly Group<TodoRow>[];
  picked: readonly Item[];
  /** Nothing here can be sent (the send bar says why): the items are only read. */
  blocked: boolean;
  onPicks: (picks: Picks) => void;
}) {
  const onKey = useRovingRows(listRef);
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <Column title="To do" count={count}>
      {(titleId) => (
        <div
          ref={listRef}
          className={styles.rows}
          role="listbox"
          aria-multiselectable="true"
          aria-labelledby={titleId}
          onKeyDown={onKey}
        >
          {count === 0 && (
            <p className={styles.none}>
              {board.items.every((i) => i.checked)
                ? "Every item is ticked."
                : "Everything that's left is with an agent."}
            </p>
          )}
          {groups.map((g) => (
            <Section key={g.key} group={g} titled={g.section?.title !== board.title}>
              {g.rows.map((row) => {
                const pick = pickState(board, picked, row.item);
                return (
                  <TodoItem
                    key={row.item.key}
                    row={row}
                    state={blocked ? "read" : pick.state}
                    why={row.why ?? pick.why}
                    toggle={() => onPicks(togglePick(board, picked, row.item))}
                  />
                );
              })}
            </Section>
          ))}
        </div>
      )}
    </Column>
  );
}

/** The heading its items are under, and what that part of the plan delivers. */
function Section({
  group,
  titled,
  children,
}: {
  group: Group<TodoRow>;
  /** False when the heading only says the plan's own title again. */
  titled: boolean;
  children: ReactNode;
}) {
  const id = useId();
  const { section } = group;
  const named = section !== null && titled;
  return (
    // biome-ignore lint/a11y/useSemanticElements: a group of options inside a listbox
    <div className={styles.section} role="group" aria-labelledby={named ? id : undefined}>
      {named && (
        <div
          className={styles.heading}
          id={id}
          data-tip={section.path.length > 1 ? section.path.join(" › ") : undefined}
        >
          <ItemText text={section.title} />
        </div>
      )}
      {section?.intro && (
        <p className={styles.intro}>
          <ItemText text={section.intro} />
        </p>
      )}
      {children}
    </div>
  );
}

function TodoItem({
  row,
  state,
  why,
  toggle,
}: {
  row: TodoRow;
  /** `read`: nothing on this board can be picked. */
  state: ReturnType<typeof pickState>["state"] | "read";
  /** Why it can't be picked, or null. */
  why: string | null;
  toggle: () => void;
}) {
  const { item, depth, partOf } = row;
  const facts = [
    ...item.tags,
    ...(item.parallel ? ["parallel"] : []),
    ...(partOf === null ? [] : [`part of ${partOf}`]),
    // Said on the row, not only in a tooltip: it isn't something the user just did.
    ...(row.why === null ? [] : [row.why]),
  ];
  const can = why === null && state !== "read";
  const act = () => {
    if (can) toggle();
  };
  return (
    <div
      role="option"
      aria-selected={state === "picked" || state === "with"}
      aria-disabled={!can || undefined}
      data-row=""
      data-state={state}
      tabIndex={-1}
      className={styles.todo}
      style={{ "--depth": depth } as CSSProperties}
      data-tip={why === row.why ? undefined : (why ?? undefined)}
      onClick={act}
      onKeyDown={(e) => {
        if (e.ctrlKey || e.metaKey || e.altKey || (e.key !== " " && e.key !== "Enter")) return;
        e.preventDefault();
        if (!e.repeat) act();
      }}
    >
      {state !== "read" && (
        <span className={styles.mark}>
          {state === "picked" && <Icon name="check" size={12} />}
          {state === "with" && <span className={styles.along} />}
        </span>
      )}
      <span className={styles.main}>
        <Words item={item} />
        {facts.length > 0 && <span className={styles.facts}>{facts.join(" · ")}</span>}
      </span>
    </div>
  );
}

export function Words({ item }: { item: Pick<Item, "id" | "text"> }) {
  return (
    <span className={styles.words}>
      <ItemText id={item.id} text={item.text} />
    </span>
  );
}

// ── With agents ──────────────────────────────────────────────────────────────────────────────────

export function WithAgents({
  cols,
  threads,
  tick,
}: {
  cols: Columns;
  threads: Threads;
  tick: (link: Link) => void;
}) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = useRovingRows(list);
  const { landed, active } = cols;
  const rows = (links: readonly Link[]) =>
    links.map((l) => (
      <AgentRow
        key={l.taskId}
        link={l}
        thread={threads.get(l.taskId) ?? l.thread}
        tick={() => tick(l)}
      />
    ));
  return (
    <Column title="With agents" count={landed.length + active.length}>
      {(titleId) => (
        // biome-ignore lint/a11y/useSemanticElements: a <fieldset> would bring its own box
        <div
          ref={list}
          className={styles.rows}
          role="group"
          aria-labelledby={titleId}
          onKeyDown={onKey}
        >
          {landed.length + active.length === 0 && (
            <p className={styles.none}>No agent has an item yet.</p>
          )}
          {landed.length > 0 && (
            <div className={styles.section}>
              <div className={styles.heading}>Landed, not ticked</div>
              {rows(landed)}
            </div>
          )}
          {active.length > 0 && (
            <div className={styles.section}>
              {landed.length > 0 && <div className={styles.heading}>Not landed yet</div>}
              {rows(active)}
            </div>
          )}
        </div>
      )}
    </Column>
  );
}

function AgentRow({
  link,
  thread,
  tick,
}: {
  link: Link;
  thread: Link["thread"];
  tick: () => void;
}) {
  const navigate = useNavigate();
  const desk = useDeskByThread();
  const now = useMinute();
  const provider = String(thread.binding.provider);
  const models = useModels([provider]);
  const { glyph, word } = linkLook(link, thread, desk.get(thread.id));
  return (
    <div className={styles.agent}>
      <button
        type="button"
        data-row=""
        tabIndex={-1}
        className={styles.agentRow}
        onClick={() => void navigate(threadPath(thread.projectId, thread.id))}
      >
        <StateGlyph kind={glyph} label="" />
        <span className={styles.main}>
          <Words item={link} />
          <span className={styles.facts}>
            <ProviderLogo provider={{ id: thread.binding.provider }} />
            {agentName(models.get(provider), thread.binding.model)} · {word} ·{" "}
            {age(thread.updatedAt, now)}
            {link.item === null && " · not in the plan any more"}
          </span>
        </span>
      </button>
      {link.state === "landed" && (
        <Button size="sm" data-row-action="" tabIndex={-1} className={styles.tick} onClick={tick}>
          Tick it…
        </Button>
      )}
    </div>
  );
}
