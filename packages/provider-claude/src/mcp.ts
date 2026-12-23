// The one limit Claude Code puts on the descriptions of Mythra's `/mcp` tools.

/** Claude Code truncates tool descriptions at 4,096 UTF-16 units; keep a margin.
 * quirk: CLAUDE-065 */
export const TOOL_DESCRIPTION_BUDGET = 3_800;

/** Throws when a description would be truncated; JS string length counts UTF-16 units. */
export function checkToolDescription(name: string, description: string): void {
  if (description.length > TOOL_DESCRIPTION_BUDGET) {
    throw new Error(
      `tool ${name}: description is ${description.length} UTF-16 units, over ${TOOL_DESCRIPTION_BUDGET}`,
    );
  }
}
