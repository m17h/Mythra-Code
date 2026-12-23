// Finding a saved model in the list a provider reports now.
import type { ModelInfo } from "./entities/index.ts";

/**
 * The model saved as `id`: the row with that id, else the row that stands for it. A provider's program
 * can start listing under its alias a model that was saved by its full name (Claude Code's "opus",
 * once it lists what "claude-opus-5-6" names), and what was saved keeps working.
 */
export function findModel<M extends Pick<ModelInfo, "id" | "pricingKey">>(
  models: readonly M[] | undefined,
  id: string | null | undefined,
): M | undefined {
  if (!id) return undefined;
  return models?.find((m) => m.id === id) ?? models?.find((m) => m.pricingKey === id);
}
