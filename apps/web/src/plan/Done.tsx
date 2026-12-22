// The board's last column: what's ticked, under the plan's headings, which stay folded in a long plan.
import { useNavigate } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useRovingRows } from "../frame/ProjectList.tsx";
import { threadPath } from "../routes/nav.ts";
import { Icon } from "../ui/Icon.tsx";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import { Column, type Threads, Words } from "./Columns.tsx";
import { ItemText } from "./ItemText.tsx";
import type { DoneRow, Group } from "./model.ts";
import styles from "./Plan.module.css";

/** Few enough to show at once; past that, a long plan's finished parts stay folded. */
const SHOWN_DONE = 8;

export function Done({ groups, threads }: { groups: readonly Group<DoneRow>[]; threads: Threads }) {
  const list = useRef<HTMLDivElement>(null);
  const onKey = useRovingRows(list);
  const count = groups.reduce((n, g) => n + g.rows.length, 0);
  return (
    <Column title="Done" count={count}>
      {(titleId) => (
        // biome-ignore lint/a11y/useSemanticElements: a <fieldset> would bring its own box
        <div
          ref={list}
          className={styles.rows}
          role="group"
          aria-labelledby={titleId}
          onKeyDown={onKey}
        >
          {count === 0 && <p className={styles.none}>Nothing is ticked yet.</p>}
          {groups.map((g) => (
            <Fold key={g.key} group={g} threads={threads} open={count <= SHOWN_DONE} />
          ))}
        </div>
      )}
    </Column>
  );
}

function Fold({
  group,
  threads,
  open: first,
}: {
  group: Group<DoneRow>;
  threads: Threads;
  open: boolean;
}) {
  const [asked, setOpen] = useState<boolean>();
  const open = asked ?? first;
  const { section, rows, total } = group;
  return (
    <div className={styles.fold}>
      <button
        type="button"
        data-row=""
        tabIndex={-1}
        className={styles.foldHead}
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        <span className={styles.chevron}>
          <Icon name="chevron-right" size={12} />
        </span>
        <span className={styles.foldTitle} data-tip-overflow="">
          {section ? <ItemText text={section.title} /> : "Before the first heading"}
        </span>
        <span className={styles.foldCount}>
          {rows.length} of {total}
        </span>
      </button>
      {open && rows.map((r) => <DoneItem key={r.item.key} row={r} threads={threads} />)}
    </div>
  );
}

function DoneItem({ row: { item, link }, threads }: { row: DoneRow; threads: Threads }) {
  const navigate = useNavigate();
  const inner = (
    <>
      <StateGlyph kind="done" label="Ticked" />
      <Words item={item} />
    </>
  );
  if (!link) return <div className={styles.doneItem}>{inner}</div>;
  const thread = threads.get(link.taskId) ?? link.thread;
  return (
    <button
      type="button"
      data-row=""
      tabIndex={-1}
      className={styles.doneItem}
      data-tip="Open the thread that did it"
      onClick={() => void navigate(threadPath(thread.projectId, thread.id))}
    >
      {inner}
      <ProviderLogo provider={{ id: thread.binding.provider }} />
    </button>
  );
}
