import type { OpenAiCustomModelEntry } from "../types";
import { DEFAULT_OPENAI_CUSTOM_BASE_URL } from "./appConfig";
import { listOpenAiCustomModels } from "./codex";
import { safeErrorText } from "./errors";

export const OPENAI_CUSTOM_NAME = "Experiential Labs";
const MAX_MODELS = 64;
/** The shortest limit among everything that takes a model ID (sub-agents). */
const MAX_ADDED_MODEL_ID = 128;
/** Native trims the endpoint's list to the same length. */
const MAX_LISTED_MODEL_ID = 160;

export interface OpenAiCustomModel {
  id: string;
  /** Typed by hand in Settings, so it works even when the endpoint never lists it. */
  added: boolean;
  ownedBy?: string;
  contextWindow?: number;
}

export type OpenAiCustomBaseUrl = { ok: true; url: string } | { ok: false; error: string };

function privateHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "::1") return true;
  if (host.includes(":")) return /^f[cd]|^fe[89ab]/.test(host);
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some((part) => !Number.isInteger(part))) return false;
  const [a, b] = parts;
  return a === 127 || a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254);
}

function parseBaseUrl(value: string): OpenAiCustomBaseUrl {
  const typed = value.trim().replace(/\/+$/, "");
  if (!typed) return { ok: true, url: DEFAULT_OPENAI_CUSTOM_BASE_URL };
  let url: URL;
  try { url = new URL(typed); } catch { return { ok: false, error: `Enter a full URL, such as ${DEFAULT_OPENAI_CUSTOM_BASE_URL}.` }; }
  if (url.protocol !== "https:" && url.protocol !== "http:") return { ok: false, error: "The URL must start with https://." };
  if (url.username || url.password) return { ok: false, error: "Remove the username or password from the URL." };
  if (typed.includes("?") || typed.includes("#")) return { ok: false, error: "Remove everything after ? or # in the URL." };
  if (url.protocol === "http:" && !privateHost(url.hostname)) {
    return { ok: false, error: "Use https://. Plain http:// only works for this device or your local network." };
  }
  const path = url.pathname.replace(/\/+$/, "").replace(/\/(?:responses|chat\/completions|models)$/, "").replace(/\/+$/, "");
  return { ok: true, url: `${url.origin}${path || "/v1"}` };
}

/** The same rules native applies before it sends a key anywhere. */
export function normalizeOpenAiCustomBaseUrl(value: string): OpenAiCustomBaseUrl {
  const parsed = parseBaseUrl(value);
  if (parsed.ok && new URL(parsed.url).hostname.replace(/\.+$/, "") === "api.openai.com") {
    return { ok: false, error: `OpenAI keys go in the OpenAI section. Use an ${OPENAI_CUSTOM_NAME} address here.` };
  }
  return parsed;
}

/** The default that 1.36.0 wrote into settings, before this provider had its own address. */
const OLD_DEFAULT_BASE_URL = "https://api.openai.com/v1";

/** Reads the saved URL. 1.36.0's default becomes the current one, as in native. */
export function sanitizeOpenAiCustomBaseUrl(value: unknown): string {
  const saved = typeof value === "string" ? value.trim() : "";
  const parsed = parseBaseUrl(saved);
  return !saved || (parsed.ok && parsed.url === OLD_DEFAULT_BASE_URL) ? DEFAULT_OPENAI_CUSTOM_BASE_URL : saved;
}

function contextWindow(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 1 ? Math.floor(value) : undefined;
}

export function sanitizeOpenAiCustomModels(value: unknown): OpenAiCustomModelEntry[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  return value.flatMap((entry): OpenAiCustomModelEntry[] => {
    const id = typeof entry?.id === "string" ? entry.id.trim() : "";
    if (!id || /\s/.test(id) || id.length > MAX_ADDED_MODEL_ID || seen.has(id)) return [];
    seen.add(id);
    const window = contextWindow(entry.contextWindow);
    return [{ id, ...(window ? { contextWindow: window } : {}) }];
  }).slice(0, MAX_MODELS);
}

/** Why a typed model can't be added, or null. */
export function openAiCustomModelError(id: string, models: readonly OpenAiCustomModelEntry[]): string | null {
  const model = id.trim();
  if (!model) return "Enter a model ID.";
  if (/\s/.test(model)) return "A model ID can't contain spaces.";
  if (model.length > MAX_ADDED_MODEL_ID) return `A model ID can have up to ${MAX_ADDED_MODEL_ID} characters.`;
  if (models.some((entry) => entry.id === model)) return "That model is already added.";
  if (models.length >= MAX_MODELS) return `You can add up to ${MAX_MODELS} models.`;
  return null;
}

// Endpoints list everything they serve. These can't hold a text conversation.
const NON_TEXT_MODEL = /embedding|(?:^|[-_/])(?:tts|whisper|transcribe|dall-e|image|moderation|realtime|sora)(?:$|[-_.\d])/i;

export function isTextModelId(id: string): boolean {
  return !NON_TEXT_MODEL.test(id);
}

/** What the endpoint lists, without models that can't chat. Rejects with native's plain message. */
export async function fetchOpenAiCustomModels(baseUrl: string): Promise<OpenAiCustomModel[]> {
  const result = await listOpenAiCustomModels(baseUrl);
  const seen = new Set<string>();
  return (Array.isArray(result?.data) ? result.data : []).flatMap((model): OpenAiCustomModel[] => {
    const id = typeof model?.id === "string" ? model.id.trim() : "";
    if (!id || id.length > MAX_LISTED_MODEL_ID || seen.has(id) || !isTextModelId(id)) return [];
    seen.add(id);
    const window = contextWindow(model.context_length);
    const ownedBy = typeof model.owned_by === "string" ? model.owned_by.trim() : "";
    return [{ id, added: false, ...(ownedBy ? { ownedBy } : {}), ...(window ? { contextWindow: window } : {}) }];
  }).sort((left, right) => left.id.localeCompare(right.id));
}

/** Native already words these for the person reading them, so they are shown as they are. */
export function openAiCustomErrorText(reason: unknown): string {
  return safeErrorText(reason).replace(/^Error:\s*/i, "");
}

/** Added models come first and win over the endpoint's entry for the same ID. */
export function mergeOpenAiCustomModels(added: readonly OpenAiCustomModelEntry[], listed: readonly OpenAiCustomModel[]): OpenAiCustomModel[] {
  const listedById = new Map(listed.map((model) => [model.id, model]));
  const ids = new Set(added.map((model) => model.id));
  return [
    ...added.map((model) => ({ ...listedById.get(model.id), ...model, added: true })),
    ...listed.filter((model) => !ids.has(model.id)),
  ];
}

export const OPENAI_CUSTOM_NO_MODEL = `Choose a model for ${OPENAI_CUSTOM_NAME} first. You can add one by ID in Settings → Models & accounts.`;
export const OPENAI_CUSTOM_NO_MODELS = "No models yet. Add one by ID in Models & accounts.";
export const OPENAI_CUSTOM_NOT_READY = `Add an API key for ${OPENAI_CUSTOM_NAME} in Settings → Models & accounts.`;

/** The second line of a picker row. */
export function openAiCustomModelDetail(model: OpenAiCustomModel): string {
  const context = model.contextWindow ? `${model.contextWindow.toLocaleString("en-US")} token context` : "";
  return [model.added ? "Added by you" : model.ownedBy ?? "", context].filter(Boolean).join(" · ") || OPENAI_CUSTOM_NAME;
}
