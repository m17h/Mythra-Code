// What a picker's content knows about the picker around it.
import { createContext, useContext } from "react";

interface PickerContextValue {
  close: (returnFocus?: boolean) => void;
  panel: boolean;
  /** The picker was opened in a modal dialog. */
  inDialog: boolean;
}
export const PickerContext = createContext<PickerContextValue>({
  close: () => {},
  panel: false,
  inDialog: false,
});

/** Whether the picker is in a modal dialog, which nothing else opens over. */
export function usePickerInDialog(): boolean {
  return useContext(PickerContext).inDialog;
}

/** Closes the picker around it; focus returns to the opener. */
export function usePickerClose(): () => void {
  const { close } = useContext(PickerContext);
  return close;
}
