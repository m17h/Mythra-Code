import { type KeyboardEvent, type ReactNode, useEffect, useRef } from "react";
import { useFrame } from "../frame/state.tsx";
import { initials } from "../frame/threads.ts";
import { IconButton } from "../ui/Button.tsx";
import { typingTarget } from "../ui/keys.ts";
import { usePresence } from "../ui/presence.ts";
import styles from "./Layer.module.css";

/**
 * A layer over the main area (layout.md › Layers, motion.md › Layer), like Settings: Back on the
 * left (away from the window's close button), a section list, the content, an optional footer.
 * Focus moves in when it opens and back where it was when it closes; Esc closes it, but in a field
 * the first Esc only leaves the field.
 */
export function LayerShell({
  open,
  label,
  title,
  meta,
  actions,
  nav,
  contentKey,
  wide,
  foot,
  onClose,
  children,
}: {
  open: boolean;
  label: string;
  title: ReactNode;
  meta?: ReactNode;
  actions?: ReactNode;
  nav: ReactNode;
  /** A change fades the content in and scrolls it to the top. */
  contentKey: string;
  wide?: boolean;
  foot?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}) {
  const frame = useFrame();
  const { mounted, state } = usePresence(open, "dur-layer-exit");
  const layer = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!open) return;
    const before = document.activeElement as HTMLElement | null;
    layer.current
      ?.querySelector<HTMLElement>('[aria-selected="true"], [aria-current="step"], input')
      ?.focus();
    return () => {
      if (before?.isConnected && !before.closest("[inert]")) before.focus({ preventScroll: true });
    };
  }, [open]);

  const main = useRef<HTMLDivElement>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the content changes
  useEffect(() => {
    main.current?.scrollTo({ top: 0 });
  }, [contentKey]);

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented || e.ctrlKey || e.altKey || e.metaKey) return;
    // The sidebar peeking over it closes first (frame/keys.ts).
    if (frame.layout.sidebar === "peek") return;
    e.preventDefault();
    if (typingTarget(e.target)) (e.target as HTMLElement).blur();
    else onClose();
  };

  if (!mounted) return null;
  const { sidebar } = frame.layout;
  return (
    <section
      ref={layer}
      className={styles.layer}
      data-state={state}
      role="dialog"
      aria-label={label}
      inert={!open}
      onKeyDown={onKey}
    >
      <header
        className={styles.head}
        data-window-drag
        data-sidebar-away={sidebar !== "open" || undefined}
      >
        {sidebar !== "open" && (
          <IconButton
            icon="sidebar"
            label={sidebar === "peek" ? "Hide sidebar" : "Show sidebar"}
            kbd="Ctrl+B"
            data-sidebar-toggle=""
            onClick={frame.toggleSidebar}
          />
        )}
        <IconButton icon="arrow-left" label="Back" kbd="Esc" onClick={onClose} />
        <h1 className={styles.title}>
          {title}
          {meta && (
            <span className={styles.titleMeta} data-tip-overflow="">
              {meta}
            </span>
          )}
        </h1>
        {actions}
      </header>
      <div className={styles.body}>
        <nav className={styles.nav} aria-label={`${label} sections`}>
          {nav}
        </nav>
        <div ref={main} className={styles.main}>
          <div key={contentKey} className={wide ? `${styles.in} ${styles.wide}` : styles.in}>
            {children}
          </div>
        </div>
      </div>
      {foot && <footer className={styles.foot}>{foot}</footer>}
    </section>
  );
}

export function ProjectTile({ name }: { name: string }) {
  return (
    <span className={styles.tile} aria-hidden="true">
      {initials(name)}
    </span>
  );
}
