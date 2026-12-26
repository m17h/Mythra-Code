// @vitest-environment happy-dom
// The app's first frames. On a first start the whole app showed for a moment before "Click anywhere to
// start" (Morgan, 2026-12-26): the setup faded in over it once the engine had said there is one, and a first
// connection that failed showed the app until the next. And whoever is past the setup waits for nothing.
import type { MythraClient } from "@mythra/client";
import { connectToFake, FakeEngine, makeSettings } from "@mythra/client/test-support";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EngineContext } from "../data/hooks.ts";
import { until } from "../testing/until.ts";
import styles from "./Onboarding.module.css";
import css from "./Onboarding.module.css?raw";
import { OnboardingHost } from "./OnboardingHost.tsx";
import { openTour } from "./progress.ts";

vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useSearch: () => ({}) }));
vi.mock("../routes/nav.ts", () => ({ useSettingsNav: () => ({}) }));
vi.mock("../frame/state.tsx", () => ({ useFrame: () => ({ layout: { sidebar: "open" } }) }));
vi.mock("../github/GitHubSignIn.tsx", () => ({ useGitHub: () => ({ served: false }) }));
vi.mock("./FirstThread.tsx", () => ({ FirstThread: () => null }));
vi.mock("./AgentsStep.tsx", () => ({ AgentsStep: () => null }));
vi.mock("./GitHubStep.tsx", () => ({ GitHubStep: () => null }));
vi.mock("./LookStep.tsx", () => ({ LookStep: () => null }));
vi.mock("./ProjectStep.tsx", () => ({ ProjectStep: () => null }));
vi.mock("./tour/Tour.tsx", () => ({ Tour: () => null }));
vi.mock("./welcome/Welcome.tsx", () => ({ Welcome: () => null }));

/** What in the style sheet moves or fades something, on the cover itself. */
const animated = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .filter(([, , body]) => /animation:(?!\s*none)|transition:|opacity:/.test(body ?? ""))
  .flatMap(([, selector]) => (selector ?? "").trim().split(/,\s*/))
  .filter((selector) => /^\.cover(\[[^\]]*\])*$/.test(selector))
  .map((selector) => selector.replace(".cover", `.${CSS.escape(styles.cover ?? "")}`));

let engine: FakeEngine;
let client: MythraClient;
let root: Root;
let host: HTMLDivElement;
let watch: MutationObserver;
/** How the app was covered each time the page changed, without repeats. */
let seen: string[];

const cover = () => {
  const over = host.querySelector(`.${CSS.escape(styles.cover ?? "")}`);
  if (over) return animated.some((s) => over.matches(s)) ? "setup, fading" : "setup";
  return host.querySelector(`.${CSS.escape(styles.hold ?? "")}`) ? "background" : "app";
};
const look = () => {
  const now = cover();
  if (seen.at(-1) !== now) seen.push(now);
};
const says = (state: "active" | "finished") =>
  engine.put("settings", makeSettings({ rev: 2, onboarding: { state, step: "welcome" } }));
const settled = () => act(() => new Promise((r) => setTimeout(r, 5)));

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  host = document.body.appendChild(document.createElement("div"));
  engine = new FakeEngine();
  seen = [];
  watch = new MutationObserver(look);
  watch.observe(host, { childList: true, subtree: true, attributes: true });
});
afterEach(async () => {
  await act(async () => root.unmount());
  watch.disconnect();
  client.close();
  host.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function open(createSocket = engine.createSocket) {
  client = connectToFake(engine, { createSocket }).client;
  root = createRoot(host);
  await act(async () =>
    root.render(
      <EngineContext value={client}>
        <OnboardingHost />
      </EngineContext>,
    ),
  );
  look();
}

it("a first start goes from the background to the welcome, also when it connects late", async () => {
  says("active");
  let answers = false;
  await open((url) => {
    if (!answers) throw new Error("no engine yet");
    return engine.createSocket(url);
  });
  await until(() => client.store.getSnapshot().connection.attempt > 0);
  await settled();
  expect(seen).toEqual(["background"]);
  answers = true;
  await until(() => cover().startsWith("setup"));
  await settled();
  expect(seen).toEqual(["background", "setup"]);
});

it("someone past the setup has the app at once, and only what they open fades in over it", async () => {
  localStorage.setItem("mythra.setup-seen.v1", "1");
  says("finished");
  await open();
  await until(() => client.store.getSnapshot().connection.phase === "ready");
  await settled();
  expect(seen).toEqual(["app"]);
  await act(async () => openTour());
  await until(() => cover().startsWith("setup"));
  expect(seen).toEqual(["app", "setup, fading"]);
});
