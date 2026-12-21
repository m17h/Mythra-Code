// @mythra/provider-codex: the Codex adapter over `codex app-server` (PLAN §2 "Provider layer"), and
// OpenRouter, which runs on it with its own model provider (decisions/0010), and Codex on the
// user's own OpenAI API key beside their ChatGPT sign-in (decisions/0011).
export {
  accountFromRead,
  billingRefusal,
  type CodexBilling,
  type CodexMode,
  parseRateLimits,
  type RateLimits,
  type RateWindow,
} from "./account.ts";
export { codexAccounts } from "./accounts.ts";
export {
  type CodexAdapter,
  type CodexAdapterOptions,
  codexCapabilities,
  createCodexAdapter,
  MIN_CODEX_VERSION,
} from "./adapter.ts";
export { PERMISSION_MODES } from "./config.ts";
export { DeliveryUnknownError, isDeliveryUnknown } from "./connection.ts";
export { codexCandidates, type FoundCodex, findCodex } from "./discovery.ts";
export { BINDINGS_VERSION } from "./generated/index.ts";
export {
  type CodexBillingOptions,
  createCodexBillingAdapter,
  OPENAI_KEY_ENV,
  OPENAI_KEY_MODEL_PROVIDER,
} from "./openai/adapter.ts";
export {
  createOpenRouterAdapter,
  OPENROUTER_KEY_ENV,
  OPENROUTER_MODEL_PROVIDER,
  type OpenRouterAdapter,
  type OpenRouterAdapterOptions,
  type OpenRouterKey,
} from "./openrouter/adapter.ts";
export {
  type OpenRouterCatalog,
  type OpenRouterModel,
  type OpenRouterPrice,
  parseCatalog,
} from "./openrouter/catalog.ts";
export { CodexParser } from "./parser.ts";
export { CodexSupervisor, type SupervisorOptions, type SupervisorStatus } from "./supervisor.ts";

export const packageName = "@mythra/provider-codex";
