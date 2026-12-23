// What the composer's chips last showed, so a window that just opened names the model at once. The
// engine finds its providers for a second or more after it starts, and until then can't say what a
// new thread starts with or what a model is called. Only what the engine reported is kept, it's only
// shown until the engine reports again, and nothing is ever sent from it.
import { type AccessLevel, findModel } from "@mythra/protocol";
import type { Settings } from "../settings/data.ts";
import { isLevel, type Model } from "./binding.ts";

const KEY = "mythra.composer.last.v1";
/** The newest of each are kept. */
const MAX = 60;

/** What a new thread in a project (or a chat) last started with. */
export interface LastStart {
  provider: string;
  model: string;
  effort: string | null;
  level: AccessLevel;
  /** The settings that decided it (`startBasis`). */
  basis: string;
}
interface LastModel {
  name: string;
  logo?: string;
}
interface Kept {
  starts: Record<string, LastStart>;
  models: Record<string, LastModel>;
  /** The name of a provider's account, where it has more than one. */
  accounts: Record<string, string>;
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);
const isText = (v: unknown): v is string => typeof v === "string";

function table<T>(raw: unknown, ok: (v: unknown) => boolean): Record<string, T> {
  return isObject(raw)
    ? (Object.fromEntries(Object.entries(raw).filter(([, v]) => ok(v))) as Record<string, T>)
    : {};
}

let memory: { text: string | null; kept: Kept } | undefined;

function read(): Kept {
  let text: string | null = null;
  try {
    text = localStorage.getItem(KEY);
  } catch {
    // Storage blocked: nothing is known until the engine answers.
  }
  if (memory && memory.text === text) return memory.kept;
  let raw: unknown;
  try {
    raw = JSON.parse(text ?? "{}");
  } catch {
    // Not ours, or cut short: as if nothing was kept.
  }
  const o = isObject(raw) ? raw : {};
  const kept: Kept = {
    starts: table(
      o.starts,
      (v) =>
        isObject(v) &&
        [v.provider, v.model, v.basis].every(isText) &&
        (v.effort === null || isText(v.effort)) &&
        isLevel(v.level),
    ),
    models: table(
      o.models,
      (v) => isObject(v) && isText(v.name) && (v.logo === undefined || isText(v.logo)),
    ),
    accounts: table(o.accounts, isText),
  };
  memory = { text, kept };
  return kept;
}

function keep<K extends keyof Kept>(what: K, key: string, value: Kept[K][string] | undefined) {
  const now = read();
  if (JSON.stringify(now[what][key]) === JSON.stringify(value)) return;
  const { [key]: _old, ...rest } = now[what];
  const entries = Object.entries(value === undefined ? rest : { ...rest, [key]: value });
  const next = { ...now, [what]: Object.fromEntries(entries.slice(-MAX)) };
  try {
    localStorage.setItem(KEY, JSON.stringify(next));
  } catch {
    // Storage blocked or full: the next window waits for the engine.
  }
}

/** The settings a new thread's start depends on: another basis, and what was kept no longer holds. */
export function startBasis(s: Settings | null): string | undefined {
  if (!s) return undefined;
  const own = Object.entries(s.providers).map(([id, p]) => [
    id,
    p?.defaultModel ?? null,
    p?.defaultPermissionMode ?? null,
  ]);
  return JSON.stringify([s.favoriteModels ?? [], s.defaultEffort ?? null, own]);
}

/** Undefined when nothing was kept, or the engine's settings say something else since. */
export function lastStart(scope: string, basis: string | undefined): LastStart | undefined {
  const start = read().starts[scope];
  return start && (basis === undefined || basis === start.basis) ? start : undefined;
}
export const keepStart = (scope: string, start: LastStart) => keep("starts", scope, start);

export const lastModel = (provider: string, model: string): LastModel | undefined =>
  read().models[`${provider}/${model}`];
export const keepModel = (provider: string, model: string, value: LastModel) =>
  keep("models", `${provider}/${model}`, value);

/** The model's name: as listed, else (its provider hasn't answered yet) as it was listed last. */
export function modelName(
  models: ReadonlyMap<string, readonly Model[]>,
  provider: string,
  model: string,
): string | undefined {
  const list = models.get(provider);
  return list ? (findModel(list, model)?.label ?? model) : lastModel(provider, model)?.name;
}

/** `account` empty: the provider's default one. */
export const lastAccount = (provider: string, account = ""): string | undefined =>
  read().accounts[`${provider}@${account}`];
export const keepAccount = (provider: string, account = "", name: string | undefined) =>
  keep("accounts", `${provider}@${account}`, name);
