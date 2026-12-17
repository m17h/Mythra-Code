// Live theme previews (Theme library cards and details): a miniature,
// non-interactive copy of the Mythra Code window with the theme applied, its
// effects (ThemeEffectsLayer) and its sanitized customCss included.
//
// Isolation: the copy is drawn inside a shadow root. The app's stylesheets are
// shared into it (replicaSheets.ts), so it looks exactly like the app, but the
// theme on screen can't restyle it (document rules don't cross the shadow
// boundary) and its own theme is compiled for [data-ct-replica] only, so it
// can't restyle the app either.
//
// Cost: nothing is built until the card first comes near the screen
// (IntersectionObserver). Only an animating preview moves: still previews stop
// every animation and transition, and their particle canvas draws one frame.
// Particle canvases are sized for the card, not the 1200px window.
//
// Content is fixed sample text: no user data, no app state, no focusable
// element (the host is inert and aria-hidden, and nothing takes a pointer).

import "./CustomThemePreview.css";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import { ArrowUp, CalendarClock, ChevronDown, Ellipsis, Folder, Gauge, GitBranch, Inbox, MessageSquare, Mic, PanelLeftClose, PanelRight, Paperclip, Play, Plus, Search, Settings, ShieldCheck, Users } from "lucide-react";
import { ProviderLogo } from "./BrandLogos";
import { MythraMark } from "./MythraMark";
import { ThemeEffectsLayer } from "./ThemeEffectsLayer";
import { useMediaQueryMatch } from "../hooks/useMediaQueryMatch";
import { isThemeMotionTransientlyPaused, subscribeThemeMotion } from "../lib/customThemes/motion";
import { REPLICA_SIZE } from "../lib/customThemes/replicaCss";
import { adoptReplicaSheets, appSheet, themeSheet } from "../lib/customThemes/replicaSheets";
import { builtInScheme, type CustomThemeId, type ThemeSpec } from "../lib/customThemes/spec";
import { resolveTheme } from "../lib/customThemes/validate";
import { formatColor } from "../lib/customThemes/color";

/** seen: has come near the screen once (build it); onScreen: visible right now (may animate). */
function useVisibility(ref: RefObject<HTMLElement | null>): { seen: boolean; onScreen: boolean } {
  const [state, setState] = useState({ seen: false, onScreen: false });
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (typeof IntersectionObserver !== "function") { setState({ seen: true, onScreen: true }); return; }
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (!entry) return;
      const near = entry.isIntersecting;
      setState((current) => (current.onScreen === near && (current.seen || !near) ? current : { seen: current.seen || near, onScreen: near }));
    }, { rootMargin: "160px 0px" });
    observer.observe(el);
    return () => observer.disconnect();
  }, [ref]);
  return state;
}

// Building a replica costs a render and a style pass for ~150 nodes. A library
// opening with 20 cards on screen would do them all in one long frame, so
// builds are handed out a couple per frame, the details preview first.
const BUILDS_PER_FRAME = 2;
const buildQueue: Array<() => void> = [];
let buildFrame = 0;
function pumpBuilds() {
  buildFrame = 0;
  for (let i = 0; i < BUILDS_PER_FRAME && buildQueue.length; i++) buildQueue.shift()!();
  if (buildQueue.length) buildFrame = requestAnimationFrame(pumpBuilds);
}
/** Ask for a build slot; returns a cancel function. */
function requestBuild(run: () => void, first: boolean): () => void {
  if (typeof requestAnimationFrame !== "function") { run(); return () => undefined; }
  if (first) buildQueue.unshift(run); else buildQueue.push(run);
  if (!buildFrame) buildFrame = requestAnimationFrame(pumpBuilds);
  return () => {
    const index = buildQueue.indexOf(run);
    if (index >= 0) buildQueue.splice(index, 1);
  };
}

/** True while theme motion is paused for a moment (window hidden or in the background, a pane drag). */
function useTransientPause(): boolean {
  const [paused, setPaused] = useState(isThemeMotionTransientlyPaused);
  useEffect(() => subscribeThemeMotion(setPaused), []);
  return paused;
}

export interface CustomThemePreviewProps {
  id: CustomThemeId;
  spec: ThemeSpec;
  /** The revision drawn (caches the compiled theme); any number works for unsaved specs. */
  revision?: number;
  /** Hovered, focused or the details preview, and motion is allowed. */
  animate: boolean;
  /** False when the app wouldn't run this theme's customCss (safe mode). */
  customCssEnabled?: boolean;
  /** Build before the grid's cards (the details preview). */
  eager?: boolean;
}

export function CustomThemePreview({ id, spec, revision = 0, animate, customCssEnabled = true, eager = false }: CustomThemePreviewProps) {
  const outerRef = useRef<HTMLSpanElement | null>(null);
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const { seen, onScreen } = useVisibility(outerRef);
  const paused = useTransientPause();
  const [mount, setMount] = useState<{ root: ShadowRoot; frame: HTMLDivElement } | null>(null);
  const [granted, setGranted] = useState(false);
  const [pixelRatio, setPixelRatio] = useState(0.5);

  const base = useMemo(() => {
    try {
      const resolved = resolveTheme(spec);
      return { scheme: resolved.scheme, bg: formatColor(resolved.palette.bg) };
    } catch {
      return { scheme: builtInScheme(spec.base), bg: "" };
    }
  }, [spec]);
  const forcedColors = useMediaQueryMatch("(forced-colors: active)");
  const sheet = useMemo(() => (
    granted ? themeSheet(id, revision, spec, customCssEnabled, forcedColors) : null
  ), [granted, id, revision, spec, customCssEnabled, forcedColors]);
  const moving = Boolean(animate && onScreen && !paused && spec.motion?.enabled !== false && sheet?.hasMotion);

  // Build the shadow root the first time the card comes near the screen, when its turn comes.
  useEffect(() => {
    if (!seen || granted) return;
    return requestBuild(() => setGranted(true), eager);
  }, [seen, granted, eager]);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!granted || !host || mount) return;
    host.setAttribute("inert", "");
    let root: ShadowRoot;
    try {
      // Closed: nothing outside (page scripts, automation, the theme tools' inspectors) can reach in.
      root = host.attachShadow({ mode: "closed" });
    } catch {
      return; // no shadow DOM: the card keeps its plain background
    }
    const frame = document.createElement("div");
    frame.className = "ct-replica-frame";
    root.appendChild(frame);
    setMount({ root, frame });
  }, [granted, mount]);

  useLayoutEffect(() => {
    if (!mount || !sheet) return;
    adoptReplicaSheets(mount.root, [appSheet(), sheet]);
  }, [mount, sheet]);

  // Scale the 1200x750 window to cover the card. Written straight to the node (no render).
  useLayoutEffect(() => {
    const outer = outerRef.current;
    if (!mount || !outer) return;
    const fit = () => {
      const width = outer.clientWidth;
      const height = outer.clientHeight;
      if (!width || !height) return;
      const scale = Math.max(width / REPLICA_SIZE.width, height / REPLICA_SIZE.height);
      mount.frame.style.transform = `scale(${scale.toFixed(4)})`;
      // The particle canvas only needs the card's pixels; quarter steps avoid redraws on every resize.
      const ratio = Math.max(0.25, Math.min(1.5, Math.ceil(scale * (window.devicePixelRatio || 1) * 4) / 4));
      setPixelRatio((current) => (current === ratio ? current : ratio));
    };
    fit();
    if (typeof ResizeObserver !== "function") return;
    const observer = new ResizeObserver(fit);
    observer.observe(outer);
    return () => observer.disconnect();
  }, [mount]);

  return (
    <span ref={outerRef} className="ct-preview" data-ct-preview={id} data-built={mount ? "" : undefined} data-animate={moving ? "on" : "off"} data-scheme={base.scheme} aria-hidden="true" style={base.bg ? { backgroundColor: base.bg } : undefined}>
      <span ref={hostRef} className="ct-preview-host" />
      {mount && sheet && createPortal(
        <ReplicaWindow id={id} spec={spec} scheme={base.scheme} moving={moving} pixelRatio={pixelRatio} />,
        mount.frame,
      )}
    </span>
  );
}

// ---- The window ------------------------------------------------------------------
// Real class names from App.tsx, SidebarLists.tsx, ChatTimeline and the composer, with
// fixed sample content. Keep it close to the real markup: the theme's customCss and the
// design kit's region map (designKit.ts) target these selectors.

type Vars = CSSProperties & Record<`--${string}`, string | number>;

const PROJECTS = ["harbor-app", "ledger-api", "field-notes"];
/** `branch`: a thread last worked on another branch than the folder's `main`. */
const THREADS: Array<{ title: string; active?: boolean; branch?: string }> = [
  { title: "Polish the settings page", active: true },
  { title: "Fix flaky checkout test" },
  { title: "Add a dark mode toggle" },
  { title: "Speed up product search", branch: "search-speed" },
  { title: "Write release notes for 2.4" },
];

function ReplicaWindow({ id, spec, scheme, moving, pixelRatio }: { id: CustomThemeId; spec: ThemeSpec; scheme: "light" | "dark"; moving: boolean; pixelRatio: number }) {
  const motion = moving ? "on" : "paused";
  return (
    <div
      className="app-shell"
      data-ct-replica=""
      data-ct-still={moving ? undefined : ""}
      data-theme={spec.base}
      data-color-scheme={scheme}
      data-custom-theme={id}
      data-theme-motion={motion}
      data-model-provider="openai"
      data-effort-slider="studio"
      data-chat-font="system"
      data-openai-logo="openai"
      data-claude-logo="claude"
      data-cursor-logo="cube"
      style={{ "--ui-scale": 1 } as Vars}
    >
      <ThemeEffectsLayer spec={spec} id={id} motion={motion} pixelRatio={pixelRatio} />
      <ReplicaSidebar />
      <ReplicaMain />
    </div>
  );
}

function Row({ children, className }: { children: ReactNode; className: string }) {
  return <button type="button" tabIndex={-1} className={className}>{children}</button>;
}

function ReplicaSidebar() {
  return (
    <aside className="sidebar open" style={{ "--sidebar-width": "260px" } as Vars}>
      <div className="sidebar-brand sidebar-header">
        <span className="brand-mark"><MythraMark /></span>
        <div className="machine-switcher">
          <Row className="machine-switcher-trigger"><span>This Mac</span><ChevronDown size={14} /></Row>
        </div>
        <Row className="icon-button subtle collapse-button"><PanelLeftClose size={16} /></Row>
      </div>
      <div className="sb-primary">
        <Row className="new-thread-button"><Plus size={16} /><span>New thread</span><kbd>⌘N</kbd></Row>
        <Row className="sb-search"><Search size={16} /><span className="sb-search-text">Search</span><kbd>⌘K</kbd></Row>
        <Row className="sb-nav-row sb-inbox"><Inbox size={16} className="sb-nav-icon" /><span className="sb-nav-label">Activity</span><span className="sb-inbox-badges"><span className="sb-attention-pill">1</span></span></Row>
      </div>
      <div className="sidebar-sections">
        <div className="sidebar-machine-lists">
          <div className="sb-scroll"><div className="sb-scroll-content">
            <div className="sb-tree">
              <div className="sb-group workspace-row-wrap"><div className="sb-group-head">
                <Row className="sb-group-row workspace-row chat"><span className="sb-group-icon"><MessageSquare size={16} className="sb-group-glyph" /></span><span className="sb-group-name workspace-name">Chats</span></Row>
              </div></div>
            </div>
            <div className="sb-section-head"><span className="sb-section-label">Projects</span></div>
            <div className="sb-tree">
              {PROJECTS.map((name, index) => (
                <div key={name} className={`sb-group workspace-row-wrap${index === 0 ? " is-open active" : ""}`}>
                  <div className="sb-group-head">
                    <Row className="sb-group-row workspace-row"><span className="sb-group-icon"><Folder size={16} className="sb-group-glyph" /></span><span className="sb-group-name workspace-name">{name}</span></Row>
                  </div>
                  {index === 0 && <div className="sb-group-rows">
                    {THREADS.map((thread) => (
                      <div key={thread.title} className={`thread-row-wrap${thread.active ? " active" : ""}`}>
                        <Row className={`thread-card settled provider-openai${thread.active ? " is-current" : ""}`}>
                          <span className="thread-card-status-slot" />
                          <span className="thread-title thread-card-title" data-state="settled"><span className="thread-title-text">{thread.title}</span></span>
                          <span className="thread-card-mark"><ProviderLogo provider="openai" size={13} /></span>
                          <span className="thread-card-context"><span className="thread-card-part"><span className={`thread-card-workspace thread-card-branch${thread.branch ? " thread-card-drift" : ""}`}><GitBranch size={12} /><span>{thread.branch ?? "main"}</span></span></span></span>
                        </Row>
                      </div>
                    ))}
                  </div>}
                </div>
              ))}
            </div>
          </div></div>
        </div>
      </div>
      <div className="sidebar-footer">
        <Row className="sidebar-settings"><Settings size={16} /><span>Settings</span><kbd>⌘,</kbd></Row>
        <span className="usage-popover-anchor is-meter">
          <Row className="sb-quota openai"><ProviderLogo provider="openai" size={14} /><span className="sb-quota-figure ui-num">62%</span><span className="sb-quota-bar"><span style={{ width: "62%" }} /></span><span className="sb-quota-window">5h</span></Row>
        </span>
      </div>
    </aside>
  );
}

function ReplicaMain() {
  return (
    <main className="main-panel">
      <div className="local-machine-surface">
        <header className="topbar stage-header" data-size="lg">
          <div className="topbar-left">
            <div className="project-heading stage-heading">
              <span className="stage-crumb">{PROJECTS[0]}</span>
              <span className="stage-crumb-sep">/</span>
              <span className="stage-title"><span className="thread-title" data-state="settled"><span className="thread-title-text">{THREADS[0].title}</span></span></span>
            </div>
            <div className="stage-chips">
              <Row className="stage-chip isolation-chip"><span className="stage-chip-icon"><GitBranch size={12} /></span><span className="stage-chip-text mono">ada/sync-retry</span></Row>
            </div>
          </div>
          <div className="topbar-right">
            <div className="project-run-control">
              <Row className="project-run-trigger unset"><Play size={14} /><span>Run</span></Row>
              <Row className="project-run-edit"><ChevronDown size={14} /></Row>
            </div>
            <Row className="icon-button ui-icon-button stage-thread-menu-trigger"><Ellipsis size={16} /></Row>
            <Row className="workspace-tools-trigger studio-toggle stage-tools-toggle"><PanelRight size={16} /><span className="stage-tools-label">Tools</span><span className="stage-tools-badge ui-num">3</span></Row>
          </div>
          <span className="stage-signal" />
        </header>
        <section className="conversation">
          <div className="timeline-shell" data-scroll-mode="following-end">
            <div className="timeline flow-timeline">
              <div className="timeline-top-space" />
              <div className="flow-timeline-list">
                <div className="timeline-entry timeline-entry-message is-user">
                  <article className="message user" aria-label="You">
                    <div className="message-stack">
                      <div className="message-body">
                        <div className="message-bubble-text"><div className="message-text rich-markdown"><p>The settings page feels cramped. Can you tighten the spacing and line up the switches?</p></div></div>
                      </div>
                    </div>
                  </article>
                </div>
                {/* The turn header the transcript draws above each reply (provider, model, time). */}
                <div className="timeline-entry timeline-entry-message is-assistant turn-head">
                  <div className="turn-header">
                    <span className="turn-header-mark"><span className="ui-provider-mark" data-provider="openai" data-size="20" style={{ "--mark-size": "20px", "--mark-glyph": "12px" } as Vars}><ProviderLogo provider="openai" size={12} /></span></span>
                    <span className="turn-header-name">OpenAI</span>
                    <span className="turn-header-meta">GPT-5.5 · High</span>
                    <time className="turn-header-time ui-num">2:14 PM</time>
                  </div>
                  <article className="message assistant is-turn-end">
                    <div className="message-body">
                      <div className="message-text rich-markdown">
                        <p>Done. The rows now share one <strong>8px grid</strong>, and every switch sits on the same edge.</p>
                        <ul>
                          <li>Moved the row spacing into <code>--row-gap</code>.</li>
                          <li>Aligned the controls with <a href="#preview" tabIndex={-1}>the shared layout</a>.</li>
                        </ul>
                        <div className="code-block has-header">
                          <div className="code-block-header"><span className="code-block-language">CSS</span></div>
                          <pre><code><span className="syn-punct">.</span><span className="syn-function">settings-row</span> <span className="syn-punct">{"{"}</span>{"\n"}  <span className="syn-keyword">display</span><span className="syn-punct">:</span> grid<span className="syn-punct">;</span>{"\n"}  <span className="syn-keyword">gap</span><span className="syn-punct">:</span> <span className="syn-string">var(--row-gap)</span><span className="syn-punct">;</span>{"\n"}<span className="syn-punct">{"}"}</span></code></pre>
                        </div>
                        <p>Want me to apply the same spacing to the Tools panel?</p>
                      </div>
                    </div>
                  </article>
                </div>
              </div>
              <div className="timeline-bottom-space" />
            </div>
          </div>
        </section>
        <section className="composer-zone">
          <div className="composer-stack">
          <div className="composer" data-size="lg">
            <div className="composer-input-wrap">
              <textarea tabIndex={-1} readOnly rows={1} aria-hidden="true" defaultValue="Yes, and match the empty states too." style={{ height: 58, overflowY: "hidden" }} />
            </div>
            {/* The composer bar (03 P1): attach, model switcher, reasoning; access, sub-agents, context, voice, send. */}
            <div className="composer-bar">
              <div className="composer-bar-start">
                <Row className="toolbar-button attach-button"><Paperclip size={16} /></Row>
                <Row className="model-switcher-trigger">
                  <span className="ui-provider-mark" data-provider="openai" data-size="14" style={{ "--mark-size": "14px", "--mark-glyph": "9px" } as Vars}><ProviderLogo provider="openai" size={9} /></span>
                  <span className="model-switcher-name">GPT-5.6 Sol</span>
                  <ChevronDown size={12} className="model-switcher-chevron" />
                </Row>
                <div className="reasoning-control compact" style={{ "--reasoning-fill": "25%", "--effort-heat": 0.25 } as Vars}>
                  <div className="reasoning-heading"><Gauge size={14} /><span className="reasoning-word">Reasoning</span><strong>Medium</strong></div>
                  <div className="reasoning-rail" style={{ "--reasoning-fill": "25%", "--effort-heat": 0.25 } as Vars}>
                    <input tabIndex={-1} readOnly min="0" max="4" step="any" type="range" defaultValue="1" />
                    <div className="reasoning-ticks"><i className="reached" /><i className="reached current" /><i /><i /><i /></div>
                  </div>
                </div>
              </div>
              <div className="composer-bar-end">
                <div className="composer-controls">
                  <div className="permission-control"><Row className="toolbar-button composer-pill permission-trigger mode-ask"><ShieldCheck size={16} /><span className="composer-pill-label">Ask to act</span><ChevronDown size={12} className="composer-pill-chevron" /></Row></div>
                  <div className="subagent-control"><Row className="toolbar-button agents-button enabled"><span className="sa-trigger-content"><Users size={16} /><span className="sa-trigger-label">Auto · 1</span></span></Row></div>
                </div>
                <span className="context-ring"><svg width="16" height="16" viewBox="0 0 16 16"><circle className="context-ring-track" cx="8" cy="8" r="6" /><circle className="context-ring-value" cx="8" cy="8" r="6" strokeDasharray="7 38" transform="rotate(-90 8 8)" /></svg></span>
                <Row className="voice-input-button"><Mic size={16} /></Row>
                <Row className="schedule-button"><CalendarClock size={16} /></Row>
                <Row className="send-button"><ArrowUp size={16} /></Row>
              </div>
            </div>
          </div>
          </div>
        </section>
      </div>
    </main>
  );
}

export default CustomThemePreview;
