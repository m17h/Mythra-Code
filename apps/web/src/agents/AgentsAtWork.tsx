// The agents at work for the thread, in its conversation (decisions/0022, I4; screens.md › Agents at
// work): a card on the bottom edge of the transcript, so it's in view wherever you read. As many as fit,
// oldest first, then "+7 more running", which opens the Agents panel. It lies over the conversation and
// never scrolls it (decisions/0021). Which agents there are, and how each is doing, is the engine's word;
// the one timer here only leaves the last tick up long enough to see.
import { type EntityOf, selectThread } from "@mythra/client";
import type { ThreadId } from "@mythra/protocol";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";
import { agentName } from "../composer/binding.ts";
import { ProviderLogo } from "../composer/ProviderLogo.tsx";
import { useModels } from "../composer/useModels.ts";
import { useSelector } from "../data/hooks.ts";
import { StateGlyph } from "../ui/StateGlyph.tsx";
import styles from "./AgentsAtWork.module.css";
import { useAgentNames, useAgentNow, useAgentsLoaded, useLatestAgents, useRunBy } from "./data.ts";
import {
  AGENT_GLYPH,
  type AgentState,
  atWork,
  type Child,
  type Listed,
  moreLabel,
  type Native,
  waitsForSlot,
} from "./model.ts";
import { useTilesGlide } from "./tilesGlide.ts";

type Provider = Pick<EntityOf<"provider">, "id">;

/** A place narrower than this cuts most names. */
const MIN_TILE = 200;
const TILE_GAP = 4;
const CARD_PAD = 4;
const MEASURE = 720;
/** A conversation lower than this keeps more of itself in view. */
const LOW = 360;
/** Between the card and what's above it. */
const GAP = 8;
/** All done: how long the last ticks stay, and the card's fade (its CSS). */
const DONE_MS = 1_200;
const OUT_MS = 120;

interface Places {
  cols: number;
  rows: number;
}

export function placesIn(width: number, height: number): Places {
  const inside = Math.min(MEASURE, width) - 2 * CARD_PAD;
  const cols = Math.min(3, Math.max(1, Math.floor((inside + TILE_GAP) / (MIN_TILE + TILE_GAP))));
  // One under the other they need a row more to show anything beside the count.
  return { cols, rows: (cols === 1 ? 3 : 2) - (height < LOW ? 1 : 0) };
}

/** How many places the conversation's box, which the anchor lies in, has room for. */
function usePlaces(anchor: RefObject<HTMLElement | null>): Places | null {
  const [places, setPlaces] = useState<Places | null>(null);
  useLayoutEffect(() => {
    const el = anchor.current?.parentElement;
    if (!el) return;
    const measure = () => {
      const next = placesIn(el.clientWidth, el.clientHeight);
      setPlaces((p) => (p?.cols === next.cols && p.rows === next.rows ? p : next));
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [anchor]);
  return places;
}

/** Up while any agent is at work, then a moment longer, then on its way out. */
function useUp(working: boolean): "up" | "leaving" | null {
  const [state, setState] = useState<"up" | "leaving" | null>(working ? "up" : null);
  if (working && state !== "up") setState("up");
  useEffect(() => {
    if (working || !state) return;
    const next = state === "up" ? "leaving" : null;
    const timer = window.setTimeout(() => setState(next), next ? DONE_MS : OUT_MS);
    return () => window.clearTimeout(timer);
  }, [working, state]);
  return working ? "up" : state;
}

export function AgentsAtWork({
  threadId,
  jump,
  onRoom,
  onOpen,
  onMore,
}: {
  threadId: ThreadId;
  jump: RefObject<HTMLElement | null>;
  /** How much of the bottom of the view the card takes; `opened`: it was there from the start. */
  onRoom: (px: number, opened: boolean) => void;
  onOpen: (agentThreadId: string) => void;
  onMore?: (() => void) | undefined;
}) {
  const agents = useLatestAgents(threadId);
  const loaded = useAgentsLoaded(threadId);
  const thread = useSelector((s) => selectThread(s, threadId));
  const parentAgent = useAgentNames([thread])(thread);
  const anchor = useRef<HTMLDivElement>(null);
  const places = usePlaces(anchor);
  const { cols, rows } = places ?? { cols: 3, rows: 2 };
  // Before it's measured, the card isn't as high as it will be drawn.
  const ready = loaded && places !== null;
  const up = useUp(agents.active.length > 0);
  const { shown, hidden } = atWork(agents, cols, rows);

  const card = useRef<HTMLDivElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const ghosts = useRef<HTMLDivElement>(null);
  const room = useRef<number>(undefined);
  useLayoutEffect(() => {
    if (!ready) return;
    const px = card.current ? card.current.offsetHeight + GAP : 0;
    if (px === room.current) return;
    const opened = room.current === undefined;
    room.current = px;
    anchor.current?.parentElement?.style.setProperty("--agents-room", `${px}px`);
    onRoom(px, opened);
  });
  useTilesGlide({ card, surface, ghosts, jump }, ready, GAP);

  const { more, what } = moreLabel(hidden);
  return (
    // It rides with the conversation when something at the composer takes room (composerGlide.ts).
    <div ref={anchor} className={styles.anchor} data-glide-part="ride">
      {up && (
        <section
          className={styles.place}
          aria-label="Agents working for this thread"
          data-leaving={up === "leaving" || undefined}
          inert={up === "leaving"}
        >
          <div ref={card} className={styles.card}>
            <div ref={surface} className={styles.surface} />
            <div className={styles.tiles} style={{ gridTemplateColumns: `repeat(${cols}, 1fr)` }}>
              {shown.map((a) =>
                a.native ? (
                  <NativeTile key={a.id} agent={a.native} state={a.state} threadId={threadId} />
                ) : (
                  <Tile
                    key={a.id}
                    child={a.child}
                    state={a.state}
                    parentAgent={parentAgent}
                    onOpen={() => onOpen(a.child.childThreadId)}
                  />
                ),
              )}
              {hidden.length > 0 && (
                <button
                  type="button"
                  data-glide-row="more"
                  className={`${styles.tile} ${styles.more}`}
                  aria-label={`${more}. Show all agents`}
                  onClick={onMore}
                >
                  <span className={styles.moreCount}>{more}</span>
                  <span className={styles.moreWhat}>{what}</span>
                </button>
              )}
            </div>
            <div ref={ghosts} className={styles.ghosts} aria-hidden="true" inert />
          </div>
        </section>
      )}
    </div>
  );
}

const isOver = (s: AgentState) => s === "done" || s === "stopped" || s === "failed";
const OVER: Partial<Record<AgentState, string>> = {
  done: "Finished",
  stopped: "Stopped",
  failed: "Failed",
};

function Tile({
  child,
  state,
  parentAgent,
  onOpen,
}: {
  child: Child;
  state: Listed["state"];
  parentAgent: string;
  onOpen: () => void;
}) {
  const now = useAgentNow(child, parentAgent, true);
  const doing = OVER[state] ?? now;
  const models = useModels([String(child.provider)]);
  const model = agentName(models.get(String(child.provider)), child.executedModel ?? child.model);
  return (
    <button
      type="button"
      data-glide-row={child.id}
      data-agent-tile={child.childThreadId}
      data-over={isOver(state) || undefined}
      className={styles.tile}
      aria-label={`${child.title}: ${doing}, ${model}. Open its thread`}
      onClick={onOpen}
    >
      <span className={styles.name}>
        <StateGlyph
          kind={AGENT_GLYPH[state]}
          {...(state === "waiting" ? { label: "Waiting" } : {})}
        />
        <span className={styles.cut} data-tip-overflow="">
          <span data-truncate="">{child.title}</span>
        </span>
      </span>
      <span className={styles.facts}>
        <ProviderLogo provider={{ id: child.provider } as Provider} size={12} />
        {!waitsForSlot(child) && (
          <>
            <span className={styles.model}>{model}</span>
            <span className={styles.dot} aria-hidden="true" />
          </>
        )}
        <span className={styles.cut} data-tip-overflow="">
          <span data-truncate="">{doing}</span>
        </span>
      </span>
    </button>
  );
}

/** One the provider started itself: it has no thread, so there's nothing to open. */
function NativeTile({
  agent,
  state,
  threadId,
}: {
  agent: Native;
  state: AgentState;
  threadId: string;
}) {
  const { provider, name } = useRunBy(threadId);
  return (
    <div
      className={`${styles.tile} ${styles.native}`}
      data-glide-row={agent.id}
      data-over={isOver(state) || undefined}
      data-tip={`${name} started this one itself, not through Mythra. It has no thread to open.`}
    >
      <span className={styles.name}>
        <StateGlyph kind={AGENT_GLYPH[state]} />
        <span className={styles.cut} data-tip-overflow="">
          <span data-truncate="">{agent.title}</span>
        </span>
      </span>
      <span className={styles.facts}>
        <ProviderLogo provider={provider} size={12} />
        <span className={styles.cut}>{OVER[state] ?? `Run by ${name} itself`}</span>
      </span>
    </div>
  );
}
