// The tour's pictures: small pieces of the app, drawn with its own type, colours and glyphs so they
// follow the theme. Each plays once, in beats (`at`), and rests on a frame that says it all; with
// reduced motion it's that frame from the start. They're pictures: hidden from assistive tech, inert.
import type { EntityOf } from "@mythra/client";
import type { CSSProperties, ReactNode } from "react";
import { ProviderLogo } from "../../composer/ProviderLogo.tsx";
import { useModels } from "../../composer/useModels.ts";
import { useProviders } from "../../data/hooks.ts";
import { Icon, type IconName } from "../../ui/Icon.tsx";
import { type GlyphKind, StateGlyph } from "../../ui/StateGlyph.tsx";
import s from "./Scenes.module.css";

/** When something arrives, in beats from the start. */
const beat = (at: number) => ({ "--at": at }) as CSSProperties;

interface Agent {
  provider: EntityOf<"provider"> | undefined;
  model: string;
}

/** Up to three models from the user's own agents, the default of each first; else no names at all. */
function useAgents(): [Agent, Agent, Agent] {
  const { providers } = useProviders();
  const ready = [...providers.values()].filter((p) => p.status === "ready");
  const models = useModels(ready.map((p) => String(p.id)));
  const lists = ready.map((provider) => {
    const all = models.get(String(provider.id)) ?? [];
    const first = all.filter((m) => m.default);
    return [...first, ...all.filter((m) => !m.default)].map((m) => ({ provider, model: m.label }));
  });
  // One from each agent in turn, so two agents show as two.
  const found = [0, 1, 2].flatMap((i) => lists.flatMap((l) => l[i] ?? []));
  const or = (i: number, model: string): Agent => found[i] ?? { provider: undefined, model };
  return [or(0, "Your model"), or(1, "Another model"), or(2, "A small, fast one")];
}

const Chip = ({ children }: { children: ReactNode }) => <span className={s.chip}>{children}</span>;

function Model({ agent }: { agent: Agent }) {
  return (
    <>
      <ProviderLogo provider={agent.provider} size={12} />
      {agent.model}
    </>
  );
}

/** A pointer that comes in, and the press of what it's on. */
function Press({ at, children }: { at: number; children: ReactNode }) {
  return (
    <span className={s.press} style={beat(at)}>
      <span className={s.pressed}>{children}</span>
      <svg className={s.pointer} width="20" height="20" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M4 2.5 16 9.2l-5.3 1.5-2.6 5z" />
      </svg>
    </span>
  );
}

const Btn = ({ main, children }: { main?: boolean; children: ReactNode }) => (
  <span className={main ? `${s.btn} ${s.main}` : s.btn}>{children}</span>
);

function Composer({ children, foot }: { children: ReactNode; foot: ReactNode }) {
  return (
    <div className={s.composer}>
      {children}
      <div className={s.composerFoot}>
        {foot}
        <span className={s.send}>
          <Icon name="arrow-up" size={14} />
        </span>
      </div>
    </div>
  );
}

/** Words that arrive one after another, as if typed. */
function Typed({ text, at }: { text: string; at: number }) {
  return (
    <p className={s.typed}>
      {text.split(" ").map((w, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: the words never change
        <span key={i} style={beat(at + i * 0.22)}>
          {w}{" "}
        </span>
      ))}
    </p>
  );
}

export function Start() {
  const agents = useAgents();
  const [first] = agents;
  return (
    <div className={s.scene}>
      <p className={s.ask}>What should we build?</p>
      <div className={s.stack}>
        <Composer
          foot={
            <>
              <Chip>
                <Model agent={first} />
                <Icon name="chevron-down" size={12} />
              </Chip>
              <Chip>Ask first</Chip>
            </>
          }
        >
          <Typed at={1} text="Add a dark mode toggle to the settings page" />
        </Composer>
        <div className={`${s.menu} ${s.arrive}`} style={beat(4)}>
          <p className={s.menuTitle}>Favorites</p>
          {agents.map((a, i) => (
            <div
              key={`${a.provider?.id}:${a.model}`}
              className={s.menuRow}
              data-on={i ? undefined : ""}
            >
              <ProviderLogo provider={a.provider} size={14} />
              <span>{a.model}</span>
              {i === 0 && <small>Default</small>}
              <span className={s.star} style={beat(4.8 + i * 0.4)}>
                <Icon name={i < 2 ? "star-filled" : "star"} size={14} />
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

const LEVELS = [
  ["Ask first", "Checks with you"],
  ["Edit files", "Edits on its own"],
  ["Full access", "Never asks"],
] as const;

export function Access() {
  const [agent] = useAgents();
  return (
    <div className={s.scene}>
      <div className={`${s.levels} ${s.arrive}`} style={beat(0.5)}>
        {LEVELS.map(([name, what], i) => (
          <div key={name} className={s.level} data-on={i ? undefined : ""}>
            <b>{name}</b>
            <span>{what}</span>
          </div>
        ))}
      </div>
      <div className={`${s.request} ${s.arrive}`} style={beat(2)}>
        <p className={s.requestHead}>
          <span className={s.needs} />
          <b>{agent.model}</b> wants to run a command
        </p>
        <code className={s.command}>npm install zod</code>
        <div className={s.row}>
          <Press at={4}>
            <Btn main>Allow once</Btn>
          </Press>
          <Btn>Allow for this thread</Btn>
          <Btn>Deny</Btn>
        </div>
      </div>
      <p className={`${s.record} ${s.arrive}`} style={beat(6.4)}>
        <Icon name="check" size={12} />
        Allowed once: <code>npm install zod</code>
      </p>
    </div>
  );
}

const JOBS = [
  "Check the sign-in flow",
  "Write the missing tests",
  "Read through the docs",
] as const;

export function Subagents() {
  const agents = useAgents();
  return (
    <div className={s.scene}>
      <p className={`${s.bubble} ${s.arrive}`} style={beat(0.4)}>
        Get the release ready, and split it up.
      </p>
      <p className={`${s.prose} ${s.arrive}`} style={beat(1.6)}>
        Three agents can work on this at once.
      </p>
      <div className={`${s.panel} ${s.arrive}`} style={beat(2.6)}>
        <p className={s.panelHead}>
          Agents
          <small className={s.arrive} style={beat(8.6)}>
            3 done
          </small>
        </p>
        {JOBS.map((job, i) => (
          <div key={job} className={`${s.agent} ${s.arrive}`} style={beat(3.2 + i * 0.6)}>
            <span className={s.swap} style={beat(6 + i * 0.9)}>
              <span className={s.before}>
                <Icon name="circle" size={14} />
              </span>
              <span className={s.after}>
                <Icon name="check" size={14} />
              </span>
            </span>
            <span className={s.agentText}>
              {job}
              <small>
                <Model agent={agents[i] ?? agents[0]} />
              </small>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}

export function Feedback() {
  const [agent] = useAgents();
  return (
    <div className={s.scene}>
      <p className={s.prose}>
        Prices are rounded in three places now.{" "}
        <span className={s.picked} style={beat(1)}>
          I added a small helper for it in the cart
        </span>{" "}
        and left the other two as they were.
        <span className={`${s.quote} ${s.arrive}`} style={beat(2.2)}>
          <Press at={3}>
            <span className={s.quoteBtn}>
              <Icon name="quote" size={14} />
              Feedback
            </span>
          </Press>
        </span>
      </p>
      <Composer
        foot={
          <Chip>
            <Model agent={agent} />
          </Chip>
        }
      >
        <div className={`${s.passage} ${s.arrive}`} style={beat(5)}>
          <Icon name="quote" size={14} />
          <span>
            I added a small helper for it in the cart
            <small>From {agent.model}</small>
          </span>
        </div>
        <Typed at={6} text="Move this somewhere all three can use it" />
      </Composer>
    </div>
  );
}

export function Land() {
  return (
    <div className={s.scene}>
      <svg className={s.graph} viewBox="0 0 440 132" aria-hidden="true">
        <path className={s.trunk} d="M10 104H430" />
        <path className={s.branch} d="M70 104C104 104 96 36 134 36H300C344 36 336 104 370 104" />
        {[30, 70].map((x) => (
          <circle key={x} className={s.commit} cx={x} cy="104" r="5" />
        ))}
        {[150, 205, 260].map((x, i) => (
          <circle
            key={x}
            className={`${s.work} ${s.pop}`}
            style={beat(1 + i * 0.7)}
            cx={x}
            cy="36"
            r="5"
          />
        ))}
        <circle className={`${s.landed} ${s.pop}`} style={beat(8.4)} cx="370" cy="104" r="7" />
        <text x="10" y="128">
          Your project
        </text>
        <text x="134" y="18">
          The thread's own copy
        </text>
      </svg>
      <div className={`${s.panel} ${s.arrive}`} style={beat(3)}>
        <p className={s.panelHead}>
          Ready to review <small>4 files changed</small>
        </p>
        <p className={s.check}>
          <StateGlyph kind="passed" label="" />
          pnpm test
        </p>
        <p className={s.check}>
          <StateGlyph kind="passed" label="" />
          pnpm lint
        </p>
        <div className={s.row}>
          <Press at={4.8}>
            <Btn main>
              <Icon name="land" size={12} />
              Land…
            </Btn>
          </Press>
          <span className={`${s.kept} ${s.arrive}`} style={beat(4)}>
            <Icon name="check" size={12} />
            Kept
          </span>
        </div>
      </div>
    </div>
  );
}

export function Inbox() {
  const [first, second] = useAgents();
  const rows: [string, GlyphKind | IconName, string, string][] = [
    ["Needs you", "needs", "Pick a chart library", `${first.model} has a question`],
    ["Ready to review", "review", "Add a dark mode toggle", "4 files changed, 2 checks passed"],
    ["Ready to land", "land", "Fix the flaky login test", `Kept from ${second.model}`],
  ];
  return (
    <div className={s.scene}>
      <div className={s.nav}>
        <Icon name="inbox" size={16} />
        Inbox
        <span className={`${s.count} ${s.pop}`} style={beat(1.4)}>
          1
        </span>
      </div>
      {rows.map(([section, glyph, title, what], i) => (
        <div key={section} className={s.arrive} style={beat(1.2 + i * 1.1)}>
          <p className={s.section}>{section}</p>
          <div className={s.item}>
            <span className={s.glyph}>
              {glyph === "land" ? (
                <Icon name="land" size={14} />
              ) : (
                <StateGlyph kind={glyph as GlyphKind} label="" />
              )}
            </span>
            <span className={s.agentText}>
              {title}
              <small>{what}</small>
            </span>
          </div>
        </div>
      ))}
    </div>
  );
}
