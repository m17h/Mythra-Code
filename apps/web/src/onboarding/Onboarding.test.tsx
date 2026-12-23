// @vitest-environment happy-dom
// Morgan: nothing skips the welcome scene, not a click, not a key, and there's no Skip button. The
// setup's own Esc, Enter and × wait too, and work from the moment the scene has settled.
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { Onboarding } from "./Onboarding.tsx";
import type { useOnboarding } from "./progress.ts";

const scene = vi.hoisted(() => ({ settle: () => {} }));
vi.mock("../brand/welcome-scene/index.ts", () => ({
  WelcomeScene: ({ onSettled }: { onSettled: () => void }) => {
    scene.settle = onSettled;
    return null;
  },
}));
vi.mock("@tanstack/react-router", () => ({ useNavigate: () => () => {}, useSearch: () => ({}) }));
vi.mock("../routes/nav.ts", () => ({ useSettingsNav: () => ({}) }));
vi.mock("../frame/state.tsx", () => ({ useFrame: () => ({}) }));
vi.mock("../data/chats.ts", () => ({ userProjects: () => [] }));
vi.mock("../data/hooks.ts", () => ({
  useProjects: () => ({ projects: [] }),
  useProviders: () => ({ providers: new Map() }),
}));
vi.mock("../github/GitHubSignIn.tsx", () => ({ useGitHub: () => ({ served: false }) }));
vi.mock("./FirstThread.tsx", () => ({ FirstThread: () => null }));
vi.mock("./AgentsStep.tsx", () => ({ AgentsStep: () => null }));
vi.mock("./GitHubStep.tsx", () => ({ GitHubStep: () => null }));
vi.mock("./LookStep.tsx", () => ({ LookStep: () => null }));
vi.mock("./ProjectStep.tsx", () => ({ ProjectStep: () => null }));
vi.mock("./tour/Tour.tsx", () => ({ Tour: () => null }));

it.each(["first", "setup"] as const)(
  "nothing leaves the welcome while it plays (%s)",
  async (kind) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const [go, leave] = [vi.fn(), vi.fn()];
    const flow = { at: null, rerun: null, step: "welcome", go, leave } as unknown;
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    await act(async () =>
      root.render(
        <Onboarding
          flow={flow as ReturnType<typeof useOnboarding>}
          state="open"
          step="welcome"
          kind={kind}
          seen={{ current: false }}
          into={{ current: null }}
        />,
      ),
    );
    const press = (key: string) =>
      act(() => {
        const on = document.activeElement ?? document.body;
        on.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }));
      });
    const usable = () =>
      [...host.querySelectorAll("button")].filter((b) => !b.closest("[inert]")).length;

    for (const key of ["Enter", " ", "Escape", "x"]) press(key);
    act(() => host.querySelector("header")?.click());
    expect(usable()).toBe(0);
    expect(go).not.toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();

    act(() => scene.settle());
    expect(usable()).toBeGreaterThan(0);
    press("Enter");
    expect(go).toHaveBeenCalledWith("agents");
    press("Escape");
    expect(leave).toHaveBeenCalledOnce();

    await act(async () => root.unmount());
    host.remove();
  },
);
