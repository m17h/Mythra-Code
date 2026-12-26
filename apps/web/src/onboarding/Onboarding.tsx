// The first-run setup (screens.md › First run): the welcome, then agents, GitHub, a project, the look
// and how the app works. It covers the window; only the bar at its foot and the steps along its top
// stay put, and the steps slide between them. Enter goes on, Esc leaves, and every step after the
// agents can be skipped. While the welcome's scene plays there are no controls, and no key does anything.
import { ONBOARDING_STEPS, type OnboardingStep } from "@mythra/protocol";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  type CSSProperties,
  type ReactNode,
  type RefObject,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { MythraMark } from "../brand/MythraMark.tsx";
import { userProjects } from "../data/chats.ts";
import { useProjects, useProviders } from "../data/hooks.ts";
import { useFrame } from "../frame/state.tsx";
import { useGitHub } from "../github/GitHubSignIn.tsx";
import { useSettingsNav } from "../routes/nav.ts";
import { motionReduced, readNumber, readToken } from "../theme/tokens.ts";
import { Button, IconButton } from "../ui/Button.tsx";
import { Icon } from "../ui/Icon.tsx";
import { typingTarget } from "../ui/keys.ts";
import { AgentsStep } from "./AgentsStep.tsx";
import { enterApp } from "./enter.ts";
import { FirstThread } from "./FirstThread.tsx";
import { type Flow, FlowContext, STEP_LABEL } from "./flow.ts";
import { GitHubStep } from "./GitHubStep.tsx";
import { LookStep } from "./LookStep.tsx";
import styles from "./Onboarding.module.css";
import { ProjectStep } from "./ProjectStep.tsx";
import type { useOnboarding } from "./progress.ts";
import { Tour } from "./tour/Tour.tsx";
import { Welcome } from "./welcome/Welcome.tsx";

const STEPS: Record<OnboardingStep, (p: { current: boolean }) => ReactNode> = {
  welcome: Welcome,
  agents: AgentsStep,
  github: GitHubStep,
  project: ProjectStep,
  look: LookStep,
  tour: Tour,
};

/** What takes Enter itself. */
const PRESSABLE = 'button, a[href], input, textarea, select, [role="menu"]';
/** Every dialog that is open, the top one last (ui/Dialog.tsx): this one, or one over it. */
const OPEN = '[data-state="open"] > [aria-modal="true"]';
/** The mark's trip from the welcome to the top corner: far, so slower than a step (motion.md). */
const MARK_MS = 560;

/** The step on screen, and the one it came from while that slides away. */
function useSlide(step: OnboardingStep) {
  const [at, setAt] = useState<{ step: OnboardingStep; from: OnboardingStep | null; dir: number }>({
    step,
    from: null,
    dir: 1,
  });
  if (at.step !== step) {
    const back = ONBOARDING_STEPS.indexOf(step) < ONBOARDING_STEPS.indexOf(at.step);
    setAt({ step, from: at.step, dir: back ? -1 : 1 });
  }
  useEffect(() => {
    if (!at.from) return;
    const gone = window.setTimeout(
      () => setAt((now) => ({ ...now, from: null })),
      readNumber("dur-layer-exit"),
    );
    return () => window.clearTimeout(gone);
  }, [at]);
  return at;
}

export function Onboarding({
  flow: at,
  state,
  step,
  kind,
  seen,
  into,
}: {
  flow: ReturnType<typeof useOnboarding>;
  state: "open" | "closed";
  step: OnboardingStep;
  kind: Flow["kind"];
  /** The welcome's scene has played in this window. */
  seen: RefObject<boolean>;
  /** Where the app goes as the setup is left for it, which plays the way in (enter.ts). */
  into: RefObject<Promise<unknown> | null>;
}) {
  const navigate = useNavigate();
  const frame = useFrame();
  const { projects } = useProjects();
  const { providers } = useProviders();
  const cover = useRef<HTMLDivElement>(null);
  // Over the app, which the user was looking at, it fades in. On the app's start it's there whole: a fade
  // would show the app through it first.
  const [fades] = useState(at.asked);
  const box = useRef<HTMLElement>(null);
  const mark = useRef<HTMLSpanElement>(null);
  const [foot, setFoot] = useState<HTMLElement | null>(null);
  const slide = useSlide(step);

  // A build or an engine without the sign-in has no GitHub step.
  const github = useGitHub();
  const noGitHub = !github.served || github.status?.available === false;
  const steps = useMemo(
    () => ONBOARDING_STEPS.filter((s) => s !== "welcome" && !(s === "github" && noGitHub)),
    [noGitHub],
  );
  const index = steps.indexOf(step);
  // What's there already is ticked before its step comes up, and that step only asks to go on.
  const already: Partial<Record<OnboardingStep, boolean>> = {
    agents: [...providers.values()].some((p) => p.status === "ready"),
    github: !!github.status?.account,
    project: userProjects(projects).length > 0,
  };
  // Where the setup leads: the project just added, which is the newest one, or New thread's own welcome.
  const project = userProjects(projects).at(-1);
  const back = () => at.go(steps[index - 1] ?? "welcome");

  // A tour or a setup opened again goes back to what was under it: only its end leads on.
  const leaving = () => {
    if (kind === "first" && !motionReduced()) into.current = Promise.resolve();
    at.leave();
  };
  const done = () => {
    if (kind === "tour") return at.finish();
    const going = navigate({ to: "/new", search: project ? { project: project.id } : {} });
    if (!motionReduced()) into.current = going;
    at.finish();
  };
  const next = () => {
    const to = steps[index + 1];
    if (to) at.go(to);
    else done();
  };
  const [welcomed, setWelcomed] = useState(kind === "first" && seen.current);
  const onWelcomed = () => {
    seen.current = true;
    setWelcomed(true);
  };
  const returning = kind === "first" && at.at?.returning === true;
  const value: Flow = {
    kind,
    returning,
    foot,
    next,
    welcomed,
    onWelcomed,
    leave: leaving,
    done,
  };
  const playing = step === "welcome" && !welcomed;

  // The model picker's "+" opens Settings › Providers: here, that's the step for it.
  const { settings } = useSearch({ strict: false }) as { settings?: string };
  const settingsNav = useSettingsNav();
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when Settings is asked for
  useEffect(() => {
    if (settings !== "providers" || state !== "open" || step !== "look") return;
    settingsNav.close();
    at.go("agents");
  }, [settings]);

  // The big mark becomes the small one: it travels to the corner as the first step comes in.
  useLayoutEffect(() => {
    const to = mark.current;
    if (slide.from !== "welcome" || !to || motionReduced()) return;
    const from = box.current?.querySelector("[data-big-mark]")?.getBoundingClientRect();
    const end = to.getBoundingClientRect();
    if (!from?.width || !end.width) return;
    const x = from.left + from.width / 2 - (end.left + end.width / 2);
    const y = from.top + from.height / 2 - (end.top + end.height / 2);
    to.animate(
      [
        { transform: `translate(${x}px, ${y}px) scale(${from.width / end.width})` },
        { transform: "none" },
      ],
      { duration: MARK_MS, easing: readToken("ease-in-out") || "ease-in-out" },
    );
  }, [slide.from]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: runs once, as the setup closes
  useLayoutEffect(() => {
    const from = box.current?.querySelector("[data-big-mark]") ?? mark.current;
    if (state === "closed" && into.current && cover.current && from)
      enterApp(frame, cover.current, from, into.current);
  }, [state]);

  // Each step is read from its heading, and Tab goes on from there.
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the step changes
  useEffect(() => {
    if (state !== "open") return;
    box.current
      ?.querySelector<HTMLElement>('[data-pane="current"] [data-step-title]')
      ?.focus({ preventScroll: true });
  }, [step, state]);

  const leave = useRef(leaving);
  leave.current = leaving;
  useEffect(() => {
    if (state !== "open" || playing) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || e.repeat) return;
      if (e.ctrlKey || e.altKey || e.metaKey || e.shiftKey) return;
      if ([...document.querySelectorAll(OPEN)].at(-1) !== box.current) return;
      const on = e.target instanceof HTMLElement ? e.target : null;
      if (e.key === "Escape") {
        e.preventDefault();
        if (typingTarget(on)) on?.blur();
        else leave.current();
      } else if (e.key === "Enter" && !on?.closest(PRESSABLE)) {
        e.preventDefault();
        box.current?.querySelector<HTMLElement>("[data-primary]:not(:disabled)")?.click();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [state, playing]);

  const welcome = step === "welcome";
  const panes = [slide.from, step].filter((s) => s !== null);
  return (
    <FlowContext value={value}>
      {kind !== "tour" && <FirstThread project={project ?? null} quiet={step !== "welcome"} />}
      <div
        ref={cover}
        className={styles.cover}
        data-state={state}
        data-fades={fades ? "" : undefined}
        data-into={state === "closed" && into.current ? "" : undefined}
        inert={state === "closed"}
      >
        <section
          ref={box}
          className={styles.box}
          role="dialog"
          aria-modal="true"
          aria-label={kind === "tour" ? "Tour" : "Set up Mythra Code"}
        >
          <header className={styles.head} data-window-drag="">
            <div className={styles.brand} data-hidden={welcome ? "" : undefined}>
              <span ref={mark} className={styles.mark}>
                <MythraMark size={20} />
              </span>
              <span className={styles.name}>Mythra Code</span>
            </div>
            {!welcome && kind !== "tour" && (
              <nav className={styles.steps} aria-label="Setup steps">
                {steps.map((s, i) => (
                  <button
                    key={s}
                    type="button"
                    className={styles.step}
                    aria-label={STEP_LABEL[s]}
                    aria-current={s === step ? "step" : undefined}
                    disabled={i > index}
                    onClick={() => s !== step && at.go(s)}
                  >
                    {i < index || (already[s] && i !== index) ? (
                      <Icon name="check" size={12} />
                    ) : (
                      <span className={styles.dot} aria-hidden="true" />
                    )}
                    <span>{STEP_LABEL[s]}</span>
                  </button>
                ))}
              </nav>
            )}
            <div className={styles.headEnd}>
              {kind !== "first"
                ? !playing && <IconButton icon="x" label="Close" kbd="Esc" onClick={leaving} />
                : !welcome && (
                    <Button variant="ghost" kbd="Esc" tip="Go on any time" onClick={leaving}>
                      Finish later
                    </Button>
                  )}
            </div>
          </header>
          <div className={styles.stage}>
            {panes.map((s) => {
              const Step = STEPS[s];
              const current = s === step;
              return (
                <div
                  key={s}
                  className={styles.pane}
                  data-pane={current ? "current" : "leaving"}
                  data-step={s}
                  style={{ "--dir": slide.dir } as CSSProperties}
                  inert={!current}
                >
                  <Step current={current} />
                </div>
              );
            })}
          </div>
          <footer
            className={styles.foot}
            data-hidden={welcome ? "" : undefined}
            inert={welcome || undefined}
          >
            {kind !== "tour" && (
              <Button variant="ghost" size="lg" icon="arrow-left" onClick={back}>
                Back
              </Button>
            )}
            <div ref={setFoot} className={styles.footEnd} />
          </footer>
        </section>
      </div>
    </FlowContext>
  );
}
