// What a new thread starts with (decisions/0017, F13 and F14). Gone wrong, every new thread quietly runs
// on another model than the one marked "Default", or on one whose provider can't run.
import { expect, it } from "vitest";
import type { Model, Provider } from "../composer/binding.ts";
import { effortOn, startingAccess, startingModel, topFavorite } from "./defaults.ts";
import { arranged, type ModelRef } from "./favorites.ts";
import { favoriteRows } from "./rows.ts";

const provider = (id: string, status = "ready") =>
  ({
    id,
    status,
    minVersion: "1",
    capabilities: { efforts: ["low", "high"] },
  }) as unknown as Provider;
const model = (on: string, id: string, o: Partial<Model> = {}) =>
  ({ id, provider: on, label: id, ...o }) as Model;
const ref = (key: string): ModelRef => {
  const [on = "", id = ""] = key.split("/");
  return { provider: on, model: id };
};

const providers = [provider("codex"), provider("claude"), provider("openrouter", "needsSetup")];
const models = new Map([
  ["codex", [model("codex", "gpt-mini"), model("codex", "gpt", { default: true })]],
  ["claude", [model("claude", "opus"), model("claude", "haiku")]],
  ["openrouter", []],
]);
const start = (favorites: string[], project?: { provider?: string; model?: string }) =>
  startingModel({ project, favorites: favorites.map(ref), providers, models, settings: null });

it("starts on the project's model, else the top favorite, else the first provider's default", () => {
  expect(start(["claude/haiku"], ref("claude/opus"))).toEqual(ref("claude/opus"));
  expect(start(["claude/haiku", "codex/gpt"])).toEqual(ref("claude/haiku"));
  expect(start([])).toEqual(ref("codex/gpt"));
  // A project whose provider was signed out keeps it: the composer says why it can't send.
  expect(start(["codex/gpt"], ref("openrouter/x"))).toEqual(ref("openrouter/x"));
});

it("skips a favorite that can't run: its provider isn't set up, or dropped the model", () => {
  expect(start(["openrouter/x", "claude/retired", "claude/opus"])).toEqual(ref("claude/opus"));
  expect(start(["openrouter/x"])).toEqual(ref("codex/gpt"));
  // Set up again, it's first again.
  const ready = [...providers.slice(0, 2), provider("openrouter")];
  const listed = new Map([...models, ["openrouter", [model("openrouter", "x")]]]);
  const favorites = ["openrouter/x", "claude/opus"].map(ref);
  expect(topFavorite(favorites, ready, listed)).toEqual(ref("openrouter/x"));
});

it("keeps a favorite saved by its full name once the provider lists it under an alias (CLAUDE-085)", () => {
  const updated = new Map([
    ["claude", [model("claude", "opus", { label: "Opus 9", pricingKey: "claude-opus-9" })]],
  ]);
  const starred = ref("claude/claude-opus-9");
  expect(topFavorite([starred], providers, updated)).toEqual(starred);
  expect(favoriteRows([starred], providers, updated).rows).toMatchObject([
    { id: "claude-opus-9", label: "Opus 9", why: undefined },
  ]);
});

it("moves to a newer default model by itself, unless the user starred one", () => {
  const claude = [provider("claude")];
  const opus = (id: string, version: string, o: Partial<Model> = {}) =>
    model("claude", id, { pricingKey: `claude-opus-${version}`, ...o });
  const on = (list: Model[], ...favorites: string[]) =>
    startingModel({
      ...{ project: undefined, favorites: favorites.map(ref), providers: claude, settings: null },
      models: new Map([["claude", list]]),
    }).model;
  const old = [opus("opus", "5-5"), opus("claude-opus-5-6", "5-6", { default: true })];
  const updated = [opus("opus", "5-7", { default: true }), opus("claude-opus-5-6", "5-6")];
  expect([on(old), on(updated)]).toEqual(["claude-opus-5-6", "opus"]);
  const starred = "claude/claude-opus-5-6";
  expect([on(old, starred), on(updated, starred)]).toEqual(["claude-opus-5-6", "claude-opus-5-6"]);
});

it("reorders what's shown, and leaves a hidden favorite in its place", () => {
  const list = ["openrouter/x", "claude/opus", "cursor/y", "codex/gpt"].map(ref);
  expect(arranged(list, ["codex/gpt", "claude/opus"].map(ref))).toEqual(
    ["openrouter/x", "codex/gpt", "cursor/y", "claude/opus"].map(ref),
  );
});

it("starts on Medium until the user sets a default effort, as near as the model has it", () => {
  const [codex] = providers;
  const three = model("codex", "gpt", { efforts: ["low", "medium", "high"] });
  expect(effortOn(three, codex, undefined, null)).toBe("medium");
  expect(effortOn(three, codex, undefined, { defaultEffort: "max" } as never)).toBe("high");
  expect(effortOn(three, codex, "low", { defaultEffort: "high" } as never)).toBe("low");
  // A model without a list takes its provider's; one with none has no effort.
  expect(effortOn(model("codex", "m"), codex, undefined, null)).toBe("low");
  expect(effortOn(model("codex", "m", { efforts: [] }), codex, undefined, null)).toBeNull();
});

it("starts on the project's access, else the user's default, else Ask first", () => {
  const modes = (...levels: string[]) =>
    ({
      id: "claude",
      capabilities: { permissionModes: levels.map((level) => ({ id: `m-${level}`, level })) },
    }) as unknown as Provider;
  const all = modes("readOnly", "ask", "autoEdit", "full");
  const config = (access: string, source: string) =>
    ({ effective: { access }, origins: { access: { source } } }) as never;
  const set = { providers: { claude: { defaultPermissionMode: "m-readOnly" } } } as never;

  expect(startingAccess(config("full", "project"), all, null)).toBe("m-full");
  expect(startingAccess(config("readOnly", "preset"), all, null)).toBe("m-readOnly");
  expect(startingAccess(config("full", "personal"), all, set)).toBe("m-full");
  expect(startingAccess(config("ask", "builtin"), all, set)).toBe("m-readOnly");
  expect(startingAccess(config("ask", "builtin"), all, null)).toBe("m-ask");
  expect(startingAccess(undefined, all, null)).toBe("m-ask");
  // A provider without the level never gets a wider one instead.
  expect(startingAccess(config("full", "project"), modes("readOnly", "ask"), null)).toBe("m-ask");
  expect(startingAccess(undefined, modes("readOnly", "autoEdit"), null)).toBe("m-readOnly");
});
