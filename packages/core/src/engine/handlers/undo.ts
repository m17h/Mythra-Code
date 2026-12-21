// Undo this turn and its redo (decisions/0010); the work is in src/undo.
import { redoUndo } from "../../undo/redo.ts";
import { undoTurn } from "../../undo/undo.ts";
import type { HandlerTable } from "./context.ts";

export const undoHandlers: HandlerTable = {
  "turn.undo": undoTurn,
  "turn.redo": redoUndo,
};
