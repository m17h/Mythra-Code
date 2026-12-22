// Who writes thread titles while the user hasn't chosen (decisions/0017, 9): the newest GPT Luna
// when Codex is ready, else the newest Claude Haiku when Claude Code is, else nobody. Worked out from
// what the providers report each time it's asked, never stored, so it follows them by itself.
import type { ModelInfo, ProviderId } from "@mythra/protocol";

export interface TitleModel {
  provider: ProviderId;
  model: string;
}

/** Best first. */
const DEFAULTS: readonly { provider: ProviderId; family: string }[] = [
  { provider: "codex", family: "luna" },
  { provider: "claude", family: "haiku" },
];

/**
 * A model's version when it belongs to `family`, null when it doesn't. No provider reports a
 * family, so it's read from the names: "gpt-6-luna" and "GPT-6.3-Luna" are Luna 6 and 6.3,
 * "claude-haiku-4-5-20251001" is Haiku 4.5 and "claude-3-5-haiku-20241022" is 3.5. A number has at
 * most two digits, so a date is never a version. Claude Code lists plain "haiku" and says what it
 * stands for in `pricingKey`; one that doesn't say is the provider's own "latest", newer than any
 * numbered one.
 */
export function familyVersion(m: ModelInfo, family: string): readonly number[] | null {
  const names = [m.pricingKey, m.id, m.label].filter((n) => n !== undefined);
  const member = new RegExp(`(?<![a-z])${family}(?![a-z])`, "i");
  if (!names.some((n) => member.test(n))) return null;
  const v = String.raw`(?<![\d.])(\d{1,2}(?:[.-]\d{1,2})*)(?!\d)`;
  const version = new RegExp(`${v}[ -]${family}(?![a-z])|(?<![a-z])${family}[ -]${v}`, "i");
  for (const n of names) {
    const found = version.exec(n);
    const text = found?.[1] ?? found?.[2];
    if (text) return text.split(/[.-]/).map(Number);
  }
  return [Number.POSITIVE_INFINITY];
}

/** The newest model of a family; of two with the same version, the one the provider lists first. */
export function newestOf(family: string, models: readonly ModelInfo[]): ModelInfo | null {
  let best: { model: ModelInfo; version: readonly number[] } | null = null;
  for (const model of models) {
    const version = familyVersion(model, family);
    if (version && (!best || newer(version, best.version))) best = { model, version };
  }
  return best?.model ?? null;
}

/** 6.10 is newer than 6.9, and 6.1 than 6. */
function newer(a: readonly number[], b: readonly number[]): boolean {
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return false;
}

/** `modelsOf` answers null for a provider that can't write titles right now. */
export async function automaticTitleModel(
  modelsOf: (provider: ProviderId) => Promise<readonly ModelInfo[] | null>,
): Promise<TitleModel | null> {
  for (const { provider, family } of DEFAULTS) {
    const model = newestOf(family, (await modelsOf(provider)) ?? []);
    if (model) return { provider, model: model.id };
  }
  return null;
}
