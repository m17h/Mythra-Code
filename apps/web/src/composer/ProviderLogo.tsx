// A provider's logo and product name, from the metadata its adapter reports
// (`ProviderInfo.displayName` and `logo`), never from its id or a model's name (feedback rule 22,
// decisions/0007 §4, design round 3.2 README "Provider logos"). `logo` picks bundled artwork; the
// rest of the UI reads capabilities. Logos sit next to a model or provider name, so they're
// aria-hidden.
import type { EntityOf } from "@mythra/client";
import { useEffect } from "react";
import { useClient, useSelector } from "../data/hooks.ts";
import {
  CLAUDE_SPARK,
  CODEX_MARK,
  CURSOR_CUBE,
  OPENROUTER_GLYPH,
} from "./logos/marks.generated.ts";

type ProviderRef = Partial<Pick<EntityOf<"provider">, "id" | "displayName" | "logo">>;

interface Mark {
  mark: { viewBox: string; d: string };
  fill: string;
  evenOdd?: boolean;
}

const MARKS: Record<string, Mark> = {
  // The Spark is always Clay, as Anthropic ships it; it reads on light and dark.
  claude: { mark: CLAUDE_SPARK, fill: "var(--logo-claude)" },
  // The Codex mark is one colour, the text ink: black on light, white on dark.
  codex: { mark: CODEX_MARK, fill: "var(--text-1)", evenOdd: true },
  cursor: { mark: CURSOR_CUBE, fill: "var(--logo-cursor)" },
  openrouter: { mark: OPENROUTER_GLYPH, fill: "var(--logo-openrouter)" },
};

/** The provider's product name for group labels ("Claude Code · Claude Max"). */
export function providerName(provider: ProviderRef | undefined): string {
  return provider?.displayName ?? (String(provider?.id ?? "") || "Unknown provider");
}

/** Whether this build bundles the provider's logo; without one, a client says which provider it is. */
export function hasLogo(provider: ProviderRef): boolean {
  return MARKS[provider.logo ?? ""] !== undefined;
}

export function ProviderLogo({
  provider,
  size = 14,
}: {
  provider: ProviderRef | undefined;
  size?: 12 | 14 | 16 | undefined;
}) {
  // Many callers know only the provider's id (an agent's row, a usage group, a role default): the
  // logo then comes from the provider the engine reports under that id.
  const needsLookup = provider?.logo === undefined && provider?.id !== undefined;
  const client = useClient();
  useEffect(
    () => (needsLookup ? client.subscribe("providers").unsubscribe : undefined),
    [client, needsLookup],
  );
  const known = useSelector((s) =>
    needsLookup && provider?.id ? s.entities.provider.get(provider.id) : undefined,
  );
  const logo = provider?.logo ?? known?.logo;
  const brand = MARKS[logo ?? ""];
  if (!brand) {
    // No logo, or one this build doesn't bundle (a newer engine's provider): a neutral tile.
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
      data-logo={logo}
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
