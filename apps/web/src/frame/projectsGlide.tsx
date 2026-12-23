import { Component, createRef, type ReactNode } from "react";
import { changes } from "./agentsGlide.ts";
import { offsetOf, slide } from "./flip.ts";
import { GLIDE_EASE } from "./glide.ts";
import styles from "./Sidebar.module.css";

/**
 * A project leaving the sidebar (motion.md › Moments inside a thread): its rows slip away to the
 * left from the last one up, and what's below glides up behind them. It plays when the engine
 * reports the project gone, and never otherwise.
 *
 * It plays the same whatever the motion setting says, like the other glides, so its times stand here
 * and not in the motion tokens (decisions/0017, decisions 5 and 6).
 */
const OUT_MS = 170;
/** From the last row's start to the first's, however many there are; at most STEP_MS apart. */
const SPREAD_MS = 90;
const STEP_MS = 30;
const OUT_PX = 20;
const MOVE_DELAY_MS = 80;
const MOVE_MS = 300;

/** What moves as one: a project, a section's label, the chats. Its value names it. */
const BLOCK = "data-glide-block";
export const FIRST_BLOCK = "projects";
export const LAST_BLOCK = "chats";
export const EMPTY_BLOCK = "empty";
export const glideBlock = (name: string) => ({ [BLOCK]: name });

interface Block {
  el: HTMLElement;
  /** Its place from the list's top edge, whatever is still moving. */
  top: number;
  /** How far a running move has it from there. */
  drift: number;
}

interface Row {
  el: HTMLElement;
  top: number;
  left: number;
  width: number;
}

interface Before {
  blocks: Map<string, Block>;
  /** Per project that's leaving, its rows on screen. */
  leaving: Row[][];
}

interface Props {
  /** The projects shown, as the engine reports them; null while it isn't answering. */
  ids: readonly string[] | null;
  className?: string | undefined;
  children: ReactNode;
}

function blocksIn(box: HTMLElement): Map<string, Block> {
  const from = box.getBoundingClientRect().top;
  const blocks = new Map<string, Block>();
  for (const el of box.querySelectorAll<HTMLElement>(`[${BLOCK}]`)) {
    const drift = offsetOf(el).y;
    const top = el.getBoundingClientRect().top - from - drift;
    blocks.set(el.getAttribute(BLOCK) ?? "", { el, top, drift });
  }
  return blocks;
}

function rowsOnScreen(box: HTMLElement, group: HTMLElement): Row[] {
  const at = box.getBoundingClientRect();
  return [...group.children].flatMap((el) => {
    const r = el.getBoundingClientRect();
    if (r.bottom <= at.top || r.top >= at.bottom) return [];
    const place = { top: r.top - at.top, left: r.left - at.left, width: r.width };
    return [{ el: el as HTMLElement, ...place }];
  });
}

/** Copies of a project's rows, where they were, on their way out, one after another. */
function leave(ghosts: HTMLElement, rows: readonly Row[], layerTop: number, firstDown: boolean) {
  const step = Math.min(STEP_MS, SPREAD_MS / Math.max(1, rows.length - 1));
  rows.forEach(({ el, top, left, width }, i) => {
    const copy = el.cloneNode(true) as HTMLElement;
    Object.assign(copy.style, {
      position: "absolute",
      top: `${top - layerTop}px`,
      left: `${left}px`,
      width: `${width}px`,
      transformOrigin: "left center",
    });
    ghosts.append(copy);
    const timing = {
      duration: OUT_MS,
      delay: (firstDown ? i : rows.length - 1 - i) * step,
      fill: "both",
    } as const;
    copy.animate([{ opacity: 1 }, { opacity: 0 }], timing);
    copy.animate([{ transform: "none" }, { transform: `translateX(${-OUT_PX}px) scale(0.96)` }], {
      ...timing,
      easing: "ease-in",
    }).onfinish = () => copy.remove();
  });
}

/**
 * The sidebar's scrolling list. A class, because only getSnapshotBeforeUpdate sees where things are
 * at the last moment before they change; it measures only when a project goes.
 */
export class ProjectsGlide extends Component<Props> {
  private readonly box = createRef<HTMLDivElement>();
  private readonly ghosts = createRef<HTMLDivElement>();

  override getSnapshotBeforeUpdate(prev: Props): Before | null {
    const box = this.box.current;
    const { ids } = this.props;
    if (!box || !ids || !prev.ids || ids === prev.ids) return null;
    const gone = prev.ids.filter((id) => !ids.includes(id));
    if (gone.length === 0) return null;
    const blocks = blocksIn(box);
    const leaving = gone.flatMap((id) => {
      const block = blocks.get(id);
      return block ? [rowsOnScreen(box, block.el)] : [];
    });
    return { blocks, leaving };
  }

  override componentDidUpdate(_props: Props, _state: unknown, before: Before | null) {
    const box = this.box.current;
    const ghosts = this.ghosts.current;
    if (!before || !box || !ghosts) return;
    const after = blocksIn(box);
    const layerTop = ghosts.getBoundingClientRect().top - box.getBoundingClientRect().top;
    const drift = (key: string) => before.blocks.get(key)?.drift ?? 0;
    const { moved } = changes(before.blocks, after, drift);
    // The rows nearest what's coming clear first. That's the last ones, unless the list was scrolled
    // to its end: then it's what's above that comes down.
    const firstDown = Math.abs(moved.get(FIRST_BLOCK) ?? 0) > Math.abs(moved.get(LAST_BLOCK) ?? 0);
    for (const rows of before.leaving) leave(ghosts, rows, layerTop, firstDown);
    for (const [key, dy] of moved) {
      // One already on its way carries on; the rest wait for the rows in their way to clear.
      const delay = drift(key) ? 0 : MOVE_DELAY_MS;
      slide((after.get(key) as Block).el, 0, dy, MOVE_MS, GLIDE_EASE, delay);
    }
    if (!before.blocks.has(EMPTY_BLOCK))
      after.get(EMPTY_BLOCK)?.el.animate([{ opacity: 0 }, {}], {
        duration: OUT_MS,
        delay: OUT_MS,
        fill: "backwards",
      });
  }

  override render() {
    return (
      <div
        ref={this.box}
        className={this.props.className}
        onScroll={(e) =>
          e.currentTarget.toggleAttribute("data-scrolled", e.currentTarget.scrollTop > 0)
        }
      >
        {this.props.children}
        <div ref={this.ghosts} className={styles.ghosts} aria-hidden="true" inert />
      </div>
    );
  }
}
