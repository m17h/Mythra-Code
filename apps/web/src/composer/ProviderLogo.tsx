// A provider's logo and product name, chosen from the provider metadata the engine reports
// (`ProviderInfo.id`), never from a model's name (feedback rule 22, decisions/0007 §4, design round
// 3.2 README "Provider logos"). This is the only file that knows which provider is which; the rest
// of the UI reads capabilities. Logos sit next to a model or provider name, so they're aria-hidden.
import type { EntityOf } from "@mythra/client";
import { CLAUDE_SPARK, CODEX_MARK } from "./logos/marks.generated.ts";

type ProviderRef = Pick<EntityOf<"provider">, "id">;

interface Brand {
  name: string;
  mark: { viewBox: string; d: string };
  fill: string;
  evenOdd?: boolean;
}

const BRANDS: Record<string, Brand> = {
  // The Spark is always Clay, as Anthropic ships it; it reads on light and dark.
  claude: { name: "Claude Code", mark: CLAUDE_SPARK, fill: "var(--logo-claude)" },
  // The Codex mark is one colour, the text ink: black on light, white on dark.
  codex: { name: "Codex", mark: CODEX_MARK, fill: "var(--text-1)", evenOdd: true },
};

/** The provider's product name for group labels ("Claude Code · Claude Max"). */
export function providerName(provider: ProviderRef | undefined): string {
  const id = String(provider?.id ?? "");
  return BRANDS[id]?.name ?? (id || "Unknown provider");
}

export function ProviderLogo({
  provider,
  size = 14,
}: {
  provider: ProviderRef | undefined;
  size?: 12 | 14 | 16 | undefined;
}) {
  const brand = BRANDS[String(provider?.id ?? "")];
  if (!brand) {
    // An engine newer than this build may report a provider it doesn't know: a neutral tile.
    return (
      <svg
        width={size}
        height={size}
        viewBox="0 0 16 16"
        aria-hidden="true"
        style={{ flex: "none" }}
      >
        <rect
          x="2.25"
          y="2.25"
          width="11.5"
          height="11.5"
          rx="3"
          fill="none"
          stroke="var(--text-3)"
          strokeWidth="1.5"
        />
      </svg>
    );
  }
  return (
    <svg
      width={size}
      height={size}
      viewBox={brand.mark.viewBox}
      aria-hidden="true"
      data-logo={String(provider?.id)}
      style={{ flex: "none", display: "block" }}
    >
      <path
        fill={brand.fill}
        d={brand.mark.d}
        {...(brand.evenOdd ? { fillRule: "evenodd", clipRule: "evenodd" } : {})}
      />
    </svg>
  );
}
