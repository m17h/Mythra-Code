import { useLayoutEffect, useState, type RefObject } from "react";

export type WidthBucket = "sm" | "md" | "lg";

/**
 * Width-responsive components (layout pixels, border box) without container queries (the build targets
 * Safari 13). Observes the element and writes `data-size="sm|md|lg"` on it:
 * below `breakpoints[0]` is sm, below `breakpoints[1]` is md, else lg. CSS
 * keys off the attribute (`.x[data-size="sm"] …`); the bucket is also
 * returned for components that change markup.
 *
 * Only the bucket changes state, never the raw width, so a drag that resizes
 * a pane re-renders nothing until a breakpoint is crossed (and the attribute
 * is written directly, so even then React work is one small render).
 */
export function useWidthBucket(ref: RefObject<HTMLElement | null>, breakpoints: readonly [number, number] = [480, 720]): WidthBucket {
  const [bucket, setBucket] = useState<WidthBucket>("lg");
  const [small, large] = breakpoints;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) return;
    const apply = (width: number) => {
      const next: WidthBucket = width < small ? "sm" : width < large ? "md" : "lg";
      if (element.getAttribute("data-size") !== next) element.setAttribute("data-size", next);
      setBucket((current) => (current === next ? current : next));
    };
    apply(element.offsetWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[entries.length - 1];
      apply(entry.borderBoxSize?.[0]?.inlineSize ?? (entry.target as HTMLElement).offsetWidth);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [large, ref, small]);
  return bucket;
}
