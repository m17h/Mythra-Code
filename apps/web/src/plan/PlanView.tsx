// The plan on screen: its head, the three columns, the send bar and the tick dialog.
import type { EntityOf } from "@mythra/client";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useRef, useState } from "react";
import { useCommand } from "../data/commands.ts";
import { Button } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { matches } from "../ui/keys.ts";
import { Menu, MenuItem } from "../ui/Menu.tsx";
import { Todo, WithAgents } from "./Columns.tsx";
import { Done } from "./Done.tsx";
import { useKept } from "./kept.ts";
import { type Board, columns, type Link, type Picks, pickedItems } from "./model.ts";
import { nameOf } from "./names.ts";
import { planPath } from "./nav.ts";
import styles from "./Plan.module.css";
import { SendBar } from "./SendBar.tsx";
import { TickDialog, type Ticking } from "./TickDialog.tsx";
import { useSend } from "./useSend.ts";

type PlanFile = Pick<Board, "path" | "title"> & { items: number; checked: number };

export function PlanView({
  project,
  board,
  plans,
  threads,
  refresh,
  problem,
}: {
  project: EntityOf<"project">;
  board: Board;
  plans: readonly PlanFile[];
  /** Each link's thread as it is now, by task. */
  threads: ReadonlyMap<string, Link["thread"]>;
  refresh: () => void;
  /** Why the plan couldn't be read again; what's shown is what it said before. */
  problem: string | undefined;
}) {
  const cols = useMemo(() => columns(board), [board]);
  const [picks, setPicks] = useKept<Picks>(`${project.id} ${board.path} picks`, new Map());
  const picked = useMemo(() => pickedItems(cols, picks), [cols, picks]);
  const [ticking, setTicking] = useState<Ticking | null>(null);
  const todo = useRef<HTMLDivElement>(null);
  const bar = useRef<HTMLDivElement>(null);

  const send = useSend({
    project,
    board,
    picked,
    refresh,
    onSent: () => {
      moveOn(todo.current, bar.current);
      setPicks(new Map());
    },
  });

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+Enter sends from anywhere on the page, as in a composer
    <div
      className={styles.page}
      data-flip="page"
      data-flip-x="center"
      onKeyDown={(e) => {
        if (e.defaultPrevented || e.repeat || !matches(e.nativeEvent, "Ctrl+Enter")) return;
        // Events of a dialog or a menu reach here through React, not through the page.
        if (!e.currentTarget.contains(e.target as Node)) return;
        e.preventDefault();
        send.send();
      }}
    >
      <Head project={project} board={board} plans={plans} problem={problem} />
      <div className={styles.board}>
        <Todo
          listRef={todo}
          board={board}
          groups={cols.todo}
          picked={picked}
          blocked={board.blocked !== null}
          onPicks={(next) => {
            setPicks(next);
            send.dismiss();
          }}
        />
        <div className={styles.side}>
          <WithAgents
            cols={cols}
            threads={threads}
            tick={(link) => setTicking({ taskId: link.taskId, name: nameOf(link) })}
          />
          <Done groups={cols.done} threads={threads} />
        </div>
      </div>
      <SendBar
        ref={bar}
        send={send}
        board={board}
        picked={picked}
        nothing={cols.todo.length === 0}
        clear={() => {
          setPicks(new Map());
          todo.current?.querySelector<HTMLElement>('[data-row][tabindex="0"]')?.focus();
        }}
      />
      <TickDialog item={ticking} onClose={() => setTicking(null)} onSettled={refresh} />
    </div>
  );
}

/**
 * What was sent is about to leave the list, and the send bar goes with it: a keyboard that's on either
 * lands on the item that comes next.
 */
function moveOn(list: HTMLElement | null, bar: HTMLElement | null) {
  const rows = [...(list?.querySelectorAll<HTMLElement>("[data-row]") ?? [])];
  const leaves = (row: HTMLElement) => row.ariaSelected === "true";
  const on = document.activeElement;
  if (!bar?.contains(on) && !rows.some((row) => row === on && leaves(row))) return;
  const next =
    rows.slice(rows.findLastIndex(leaves) + 1).find((row) => !leaves(row)) ??
    rows.findLast((row) => !leaves(row));
  if (!next) return;
  for (const row of rows) row.tabIndex = row === next ? 0 : -1;
  next.focus();
}

/** The plan's own title, its file (a menu when there are several plans) and how far it is. */
function Head({
  project,
  board,
  plans,
  problem,
}: {
  project: EntityOf<"project">;
  board: Board;
  plans: readonly PlanFile[];
  problem: string | undefined;
}) {
  const navigate = useNavigate();
  const editor = useCommand("host.openInEditor");
  const done = board.items.filter((i) => i.checked).length;
  return (
    <header className={styles.head}>
      <div className={styles.titles}>
        <h1 className={styles.title}>{board.title ?? board.path.split("/").at(-1)}</h1>
        <p className={styles.sub}>
          {plans.length > 1 ? (
            <Menu
              label="Plans in this project"
              wide
              trigger={(p) => (
                <button {...p} type="button" className={styles.file} data-tip="Another plan">
                  {board.path}
                  <Icon name="chevron-down" size={12} />
                </button>
              )}
            >
              {plans.map((p) => (
                <MenuItem
                  key={p.path}
                  checked={p.path === board.path}
                  sub={`${p.checked} of ${p.items}`}
                  onSelect={() => void navigate({ ...planPath(project.id, p.path), replace: true })}
                >
                  {p.path}
                </MenuItem>
              ))}
            </Menu>
          ) : (
            <span className={styles.file}>{board.path}</span>
          )}
          <span>
            {done} of {board.items.length} done
          </span>
        </p>
      </div>
      <Button
        size="sm"
        variant="ghost"
        icon="pencil"
        disabled={editor.disabled}
        tip={`Open ${board.path} in your editor`}
        onClick={() => void editor.run({ path: `${project.path}/${board.path}` })}
      >
        Edit the plan
      </Button>
      {(problem ?? editor.error) && (
        <p className={styles.problem} role="status">
          {problem ?? editor.error}
        </p>
      )}
    </header>
  );
}
