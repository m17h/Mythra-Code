// @vitest-environment happy-dom
// A part loaded after the app opened logged a React error on every start (ui/later.ts).
import { type ReactNode, StrictMode, Suspense, startTransition, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { later } from "./later.ts";

const waited = vi.fn(() => "waiting");
const Waiting = () => waited();

let show = (_: ReactNode) => {};
function App() {
  const [part, set] = useState<ReactNode>("none");
  show = set;
  return <Suspense fallback={<Waiting />}>{part}</Suspense>;
}

it("logs nothing when the code arrives while React waits for it, and draws preloaded code at once", async () => {
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  let arrive = (_: () => ReactNode) => {};
  const load = vi.fn(() => new Promise<() => ReactNode>((r) => (arrive = r)));
  const Part = later(load);
  const Ready = later(async () => () => <p>ready</p>);
  await Ready.preload();

  const host = document.createElement("div");
  const root = createRoot(host);
  // No `act`: it would render some other way than the app does.
  root.render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
  await vi.waitUntil(() => host.textContent === "none");
  show(<Ready />);
  await vi.waitUntil(() => host.textContent === "ready");
  expect(waited).not.toHaveBeenCalled();

  // As a transition, React stops in the middle of the render and goes on from there once the code is in.
  startTransition(() => show(<Part />));
  await vi.waitUntil(() => load.mock.calls.length > 0);
  arrive(() => <p>there</p>);
  await vi.waitUntil(() => host.textContent === "there");
  expect(logged).not.toHaveBeenCalled();
  root.unmount();
});
