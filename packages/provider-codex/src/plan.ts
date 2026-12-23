// The ChatGPT plan's name, as Codex shows it in its own `/status`.

/**
 * Codex reports a plan as an id only, and the ids don't read like the plans: `prolite` is the $100
 * Pro. An id that isn't here gets no name rather than a wrong one. `business` is left out on purpose:
 * Codex has used it for more than one plan. quirk: CODEX-077
 */
const PLAN_NAMES: ReadonlyMap<string, string> = new Map([
  ["free", "Free"],
  ["go", "Go"],
  ["plus", "Plus"],
  ["pro", "Pro 200"],
  ["prolite", "Pro 100"],
  ["promax", "Pro 500"],
  ["team", "Business"],
  ["self_serve_business_usage_based", "Business"],
  ["self_serve_business_prolite", "Business Premium"],
  ["enterprise", "Enterprise"],
  ["edu", "Edu"],
  ["edu_plus", "Edu Plus"],
  ["edu_pro", "Edu Pro"],
]);

/** Who pays, for the user: "ChatGPT Pro 100", or just "ChatGPT" for a plan we don't know. */
export function chatgptLabel(planType: string | null): string {
  const name = planType === null ? undefined : PLAN_NAMES.get(planType);
  return name ? `ChatGPT ${name}` : "ChatGPT";
}
