// @mythra/provider-cursor: the Cursor adapter over the Cursor Agent CLI's ACP server
// (PLAN §2 "Provider layer", decisions/0010).
export {
  type CursorAdapter,
  type CursorAdapterOptions,
  createCursorAdapter,
  cursorCapabilities,
  MIN_CURSOR_VERSION,
} from "./adapter.ts";
export { type CursorInstall, findCursor } from "./install.ts";
export { CursorParser } from "./parser.ts";
export { CURSOR_PERMISSION_MODES } from "./permissions.ts";

export const packageName = "@mythra/provider-cursor";
