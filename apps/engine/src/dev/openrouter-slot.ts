// The UI dev harness's OpenRouter: the scripted fake provider, gated like the real one on the key it
// shares with dictation (the harness's in-memory keychain), with a long model list, so Settings and
// the model picker show what they will with OpenRouter's hundreds of models. The models are sample
// data in OpenRouter's style, not its list. The saved key's text picks what OpenRouter would say,
// without any real call (M3.34): one that starts with "bad" is refused ("Key rejected"); for the
// Usage page's credits, one with "limit" in it has a key limit, one with "down" fails the read, and
// any other has an account balance.
import {
  createFakeAdapter,
  type FakeScript,
  type ProviderAdapter,
  type ProviderModel,
} from "@mythra/provider-kit";
import type { SecretBackend } from "@mythra/voice";
import { openRouterKey } from "../openrouter.ts";

const EFFORTS = ["low", "medium", "high"];
const SAMPLE: [id: string, label: string, reasoning?: true][] = [
  ["anthropic/claude-opus-4.5", "Anthropic: Claude Opus 4.5", true],
  ["anthropic/claude-sonnet-4.5", "Anthropic: Claude Sonnet 4.5", true],
  ["anthropic/claude-haiku-4.5", "Anthropic: Claude Haiku 4.5", true],
  ["openai/gpt-5.1", "OpenAI: GPT-5.1", true],
  ["openai/gpt-5.1-codex", "OpenAI: GPT-5.1-Codex", true],
  ["openai/gpt-5-mini", "OpenAI: GPT-5 Mini", true],
  ["openai/gpt-5-nano", "OpenAI: GPT-5 Nano", true],
  ["openai/gpt-oss-120b", "OpenAI: gpt-oss-120b", true],
  ["openai/gpt-oss-20b", "OpenAI: gpt-oss-20b", true],
  ["google/gemini-3-pro-preview", "Google: Gemini 3 Pro Preview", true],
  ["google/gemini-2.5-pro", "Google: Gemini 2.5 Pro", true],
  ["google/gemini-2.5-flash", "Google: Gemini 2.5 Flash", true],
  ["google/gemini-2.5-flash-lite", "Google: Gemini 2.5 Flash Lite"],
  ["x-ai/grok-4", "xAI: Grok 4", true],
  ["x-ai/grok-4-fast", "xAI: Grok 4 Fast", true],
  ["x-ai/grok-code-fast-1", "xAI: Grok Code Fast 1", true],
  ["deepseek/deepseek-v3.2", "DeepSeek: DeepSeek V3.2", true],
  ["deepseek/deepseek-chat-v3.1", "DeepSeek: DeepSeek V3.1"],
  ["deepseek/deepseek-r1-0528", "DeepSeek: R1 0528", true],
  ["qwen/qwen3-coder", "Qwen: Qwen3 Coder 480B A35B"],
  ["qwen/qwen3-coder-flash", "Qwen: Qwen3 Coder Flash"],
  ["qwen/qwen3-max", "Qwen: Qwen3 Max"],
  ["qwen/qwen3-235b-a22b-2507", "Qwen: Qwen3 235B A22B Instruct 2507"],
  ["qwen/qwen3-next-80b-a3b-instruct", "Qwen: Qwen3 Next 80B A3B Instruct"],
  ["moonshotai/kimi-k2-thinking", "MoonshotAI: Kimi K2 Thinking", true],
  ["moonshotai/kimi-k2-0905", "MoonshotAI: Kimi K2 0905"],
  ["z-ai/glm-4.6", "Z.AI: GLM 4.6", true],
  ["z-ai/glm-4.5-air", "Z.AI: GLM 4.5 Air", true],
  ["minimax/minimax-m2", "MiniMax: MiniMax M2", true],
  ["mistralai/devstral-medium", "Mistral: Devstral Medium"],
  ["mistralai/codestral-2508", "Mistral: Codestral 2508"],
  ["mistralai/mistral-medium-3.1", "Mistral: Mistral Medium 3.1"],
  ["meta-llama/llama-4-maverick", "Meta: Llama 4 Maverick"],
  ["meta-llama/llama-4-scout", "Meta: Llama 4 Scout"],
  ["meta-llama/llama-3.3-70b-instruct", "Meta: Llama 3.3 70B Instruct"],
  ["nvidia/nemotron-nano-9b-v2", "NVIDIA: Nemotron Nano 9B V2", true],
  ["amazon/nova-pro-v1", "Amazon: Nova Pro 1.0"],
  ["cohere/command-a", "Cohere: Command A"],
  ["inception/mercury-coder", "Inception: Mercury Coder"],
  ["baidu/ernie-4.5-300b-a47b", "Baidu: ERNIE 4.5 300B A47B"],
  ["arcee-ai/coder-large", "Arcee AI: Coder Large"],
  ["ai21/jamba-large-1.7", "AI21: Jamba Large 1.7"],
  ["microsoft/phi-4-reasoning-plus", "Microsoft: Phi 4 Reasoning Plus", true],
];

export const OPENROUTER_SAMPLE_MODELS: ProviderModel[] = SAMPLE.map(([id, label, reasoning]) => ({
  id,
  label,
  ...(reasoning ? { efforts: EFFORTS } : {}),
}));

const LABEL = "OpenRouter API key";

export function openRouterDevAdapter(base: FakeScript, keyStore: SecretBackend): ProviderAdapter {
  const fake = createFakeAdapter({
    script: base,
    models: OPENROUTER_SAMPLE_MODELS,
    closeGraceMs: 300,
  });
  return {
    ...fake,
    displayName: "OpenRouter",
    logo: "openrouter",
    async detect(ctx) {
      const saved = await openRouterKey(keyStore);
      const apiKey = {
        label: LABEL,
        saved: saved.key !== null,
        getKeyUrl: "https://openrouter.ai/settings/keys",
        ...(saved.note ? { note: saved.note } : {}),
      };
      if (!saved.key) {
        const auth = { billing: "apiKey" as const, label: "API key", fingerprint: "" };
        return { status: "needsSetup", auth, apiKey };
      }
      const auth = { billing: "apiKey" as const, label: "API key", fingerprint: "openrouter:dev" };
      const found = await fake.detect(ctx);
      if (!saved.key.startsWith("bad")) return { ...found, auth, apiKey };
      const error =
        "OpenRouter didn't accept the saved key (HTTP 401). Replace it in Settings › Providers.";
      return { ...found, status: "error", error, auth, apiKey: { ...apiKey, rejected: true } };
    },
    credits: {
      async read() {
        const { key } = await openRouterKey(keyStore);
        if (!key) return null;
        if (key.includes("down"))
          throw new Error("OpenRouter's key details didn't load (HTTP 502)");
        if (key.includes("limit")) {
          return { remainingUsd: 4.25, totalUsd: 5, bound: "key", resets: "monthly" };
        }
        return { remainingUsd: 12.5, totalUsd: 20, bound: "account" };
      },
    },
  };
}
