// @vitest-environment happy-dom
// The update row's real risks: a check that failed reading as "You have the latest version", and a
// build that never updates itself (dev, beta) offering to.
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { UpdatesGroup } from "./Updates.tsx";

const shell = vi.hoisted(() => ({
  asked: [] as string[],
  answers: {} as Record<string, () => unknown>,
}));
vi.mock("@tauri-apps/api/core", () => ({
  isTauri: () => true,
  invoke: async (command: string) => {
    shell.asked.push(command);
    return shell.answers[command]?.() ?? null;
  },
}));

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  shell.asked.length = 0;
  shell.answers = {};
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const press = () => act(async () => host.querySelector("button")?.click());

it("shows nothing in a build without an update feed", async () => {
  await act(async () => root.render(<UpdatesGroup />));
  expect(shell.asked).toEqual(["shell_updates"]);
  expect(host.textContent).toBe("");
});

it("says why a check failed, and offers the version a later one finds", async () => {
  const why = "Couldn't check for updates. Check your connection and try again.";
  shell.answers.shell_updates = () => ({ current: "2.0.0", available: null });
  shell.answers.shell_check_for_updates = () => {
    throw why;
  };
  await act(async () => root.render(<UpdatesGroup />));
  await press();
  expect(host.textContent).toContain(why);
  expect(host.textContent).not.toContain("latest version");

  shell.answers.shell_check_for_updates = () => ({ current: "2.0.0", available: null });
  await press();
  expect(host.textContent).toContain("You have the latest version.");
  expect(host.textContent).not.toContain(why);

  shell.answers.shell_check_for_updates = () => ({ current: "2.0.0", available: "2.0.1" });
  await press();
  expect(host.textContent).toContain("Version 2.0.1 is available.");
  await press();
  expect(shell.asked.at(-1)).toBe("shell_update");
});
