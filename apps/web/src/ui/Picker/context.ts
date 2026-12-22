// What a picker's content knows about the picker around it.
import { createContext, useContext } from "react";

interface PickerContextValue {
  close: (returnFocus?: boolean) => void;
  panel: boolean;
}
export const PickerContext = createContext<PickerContextValue>({ close: () => {}, panel: false });

/** Closes the picker around it; focus returns to the opener. */
export function usePickerClose(): () => void {
  const { close } = useContext(PickerContext);
  return close;
}
