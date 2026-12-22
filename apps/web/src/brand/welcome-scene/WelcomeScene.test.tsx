// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import { WelcomeScene } from "./index.ts";

// The host waits for `onSettled` before it moves on, so a computer without WebGL2 (as here) must get
// the plain mark and the call, once. Otherwise the first screen of the app never ends.
test("without WebGL2 it shows the app's own mark and still settles, once", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  let settled = 0;
  await act(async () => root.render(<WelcomeScene onSettled={() => settled++} />));
  while (!host.querySelector("svg"))
    await act(async () => void (await new Promise((resolve) => setTimeout(resolve))));
  expect(settled).toBe(1);
  await act(async () => root.unmount());
  host.remove();
});
