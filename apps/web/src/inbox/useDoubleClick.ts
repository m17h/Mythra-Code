// A double click opens the row it began on. Its first half selects that row, which opens one card and
// closes another, so the rows move under the pointer and its second half lands on something else:
// another row, or an "Allow once" nobody has read. So the second half is never for what's there.
import { useEffect, useRef } from "react";

const ROW = "inbox-row-";

export function useDoubleClick(open: (id: string) => void) {
  const live = useRef(open);
  live.current = open;
  useEffect(() => {
    /** The row the last single click was on, but not on one of its buttons. */
    let first: string | null = null;
    const onClick = (e: MouseEvent) => {
      const at = e.target as Element;
      if (e.detail < 2) {
        const row = at.closest("button") ? null : at.closest(`[id^="${ROW}"]`);
        first = row?.id.slice(ROW.length) ?? null;
      } else if (first !== null) e.stopPropagation();
    };
    const onDoubleClick = () => {
      if (first !== null) live.current(first);
    };
    // Before anything on the page hears it.
    document.addEventListener("click", onClick, true);
    document.addEventListener("dblclick", onDoubleClick, true);
    return () => {
      document.removeEventListener("click", onClick, true);
      document.removeEventListener("dblclick", onDoubleClick, true);
    };
  }, []);
}
