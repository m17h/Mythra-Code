import { useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { Archive, Bell, Copy, FileText, FolderOpen, GitBranch, Inbox, Pencil, Play, Plus, Search, Settings, Trash2 } from "lucide-react";
import type { Provider, ThemeName } from "../types";
import {
  Badge, Banner, Button, Card, CardRow, Checkbox, Dialog, EmptyState, Field, GitStatusBadge, IconButton, Input, Kbd, ListRow, Menu, MenuItem,
  MenuSection, MenuSeparator, PixelStatus, PixelWorkingMark, ProviderMark, Radio, SearchField, SegmentedControl, Select, Skeleton, Switch, Tabs,
  TextArea, ToastViewport, toast, useWidthBucket, type ButtonVariant, type PixelSize, type PixelState,
} from "../components/ui";

/**
 * Dev-only primitive gallery (02 P14): every primitive in its variants, sizes
 * and states, in one theme. Reached with `?ui-gallery` in a development build
 * (startApplication.tsx guards it with import.meta.env.DEV, so production
 * bundles never include it). `&theme=light-mythra` picks the theme;
 * `&demo=dialog` opens a dialog over the page. Static replicas are used only
 * where a state can't be held open (tooltip).
 */
const THEMES: readonly ThemeName[] = ["mythra", "light-mythra", "legacy-mythra", "legacy-light-mythra", "kiwi", "daylight", "synthwave", "atari"];
const LIGHT = new Set<ThemeName>(["light-mythra", "legacy-light-mythra", "daylight", "atari"]);
const VARIANTS: readonly ButtonVariant[] = ["primary", "secondary", "ghost", "danger", "danger-solid", "inverse", "link"];
const STATES: readonly PixelState[] = ["working", "starting", "queued", "needs-you", "done-unread", "done", "failed", "paused", "stopped", "unknown"];
const SIZES: readonly PixelSize[] = ["xs", "sm", "md", "lg", "xl"];
const PROVIDERS: readonly Provider[] = ["openai", "claude", "cursor", "openrouter", "lmstudio", "openai_custom"];
const SWATCHES = [
  ["surface", ["--surface-canvas", "--surface-base", "--surface-source", "--surface-card", "--surface-raised", "--surface-strong", "--surface-field", "--surface-menu"]],
  ["ink", ["--ink-primary", "--ink-secondary", "--ink-tertiary", "--ink-quaternary", "--accent", "--on-accent"]],
  ["status", ["--success", "--warning", "--danger", "--info"]],
  ["signal", ["--signal-1", "--signal-2", "--signal-3"]],
  ["git", ["--git-modified", "--git-added", "--git-untracked", "--git-deleted", "--git-renamed", "--git-conflict"]],
] as const;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="uig-section"><h2>{title}</h2>{children}</section>;
}
function Row({ label, children }: { label?: string; children: ReactNode }) {
  return <div className="uig-row">{label && <span className="uig-label">{label}</span>}<div className="uig-items">{children}</div></div>;
}

function WidthDemo() {
  const ref = useRef<HTMLDivElement | null>(null);
  const bucket = useWidthBucket(ref);
  return <div ref={ref} className="uig-width">useWidthBucket: <strong>{bucket}</strong> (resize the window)</div>;
}

function Gallery({ theme, demo }: { theme: ThemeName; demo: string | null }) {
  const [segment, setSegment] = useState("files");
  const [tab, setTab] = useState("general");
  const [rail, setRail] = useState("agents");
  const [model, setModel] = useState("gpt-5.4");
  const [on, setOn] = useState(true);
  const [checked, setChecked] = useState(true);
  const [radio, setRadio] = useState("a");
  const [search, setSearch] = useState("retry");
  const [dialog, setDialog] = useState(demo === "dialog");
  useEffect(() => {
    if (demo === "dialog") return;
    toast.show({ kind: "success", title: "Changes committed locally", detail: "main · 4f2a91c", durationMs: 0, actions: [{ label: "Undo", run: () => undefined }] });
    toast.show({ kind: "warning", title: "GitHub didn't answer", detail: "The push will retry when you are back online.", durationMs: 0 });
    toast.show({ kind: "error", title: "Couldn't start Claude Code", durationMs: 0 });
    toast.show({ kind: "info", title: "Theme changed to Aurora", durationMs: 0 });
    return () => toast.clear();
  }, [demo]);
  const scheme = LIGHT.has(theme) ? "light" : "dark";
  return (
    <div className="app-shell uig-shell" data-theme={theme} data-color-scheme={scheme}>
      <main className="uig-page">
        <header className="uig-head">
          <h1>UI primitives</h1>
          <span>{theme} · dev only · docs/design/pro-ui.md</span>
          <nav>{THEMES.map((name) => <a key={name} href={`?ui-gallery&theme=${name}`} aria-current={name === theme ? "page" : undefined}>{name}</a>)}</nav>
        </header>

        <Section title="Tokens">
          {SWATCHES.map(([group, vars]) => <Row key={group} label={group}>
            {vars.map((name) => <span key={name} className="uig-swatch"><i style={{ background: `var(${name})` }} />{name.replace(/^--/, "")}</span>)}
          </Row>)}
          <Row label="type">
            <span style={{ font: "var(--type-display)" }}>Display 28</span>
            <span style={{ font: "var(--type-title)" }}>Title 20</span>
            <span style={{ font: "var(--type-heading)" }}>Heading 16</span>
            <span style={{ font: "var(--type-reading)" }}>Reading 14</span>
            <span style={{ font: "var(--type-ui)" }}>UI 13</span>
            <span style={{ font: "var(--type-small)" }}>Small 12</span>
            <span style={{ font: "var(--type-caption)", color: "var(--ink-tertiary)" }}>Caption 11</span>
            <code style={{ font: "var(--type-code)" }}>code 13</code>
          </Row>
        </Section>

        <Section title="Button">
          {VARIANTS.map((variant) => <Row key={variant} label={variant}>
            <Button variant={variant} size="sm">Small</Button>
            <Button variant={variant}>Medium</Button>
            <Button variant={variant} size="lg">Large</Button>
            <Button variant={variant} icon={Plus}>With icon</Button>
            <Button variant={variant} shortcut="⌘↵">Shortcut</Button>
            <Button variant={variant} busy icon={Play}>Busy</Button>
            <Button variant={variant} disabled>Disabled</Button>
          </Row>)}
          <Row label="states">
            <Button pressed icon={Bell}>Pressed</Button>
            <Button className="uig-hover-target">Hover (harness)</Button>
            <Button autoFocus data-uig-focus>Focused</Button>
            <Button iconAfter={FolderOpen} variant="ghost">Icon after</Button>
          </Row>
          <Row label="full width"><div style={{ width: 320 }}><Button variant="primary" fullWidth>Continue</Button></div></Row>
        </Section>

        <Section title="IconButton">
          {(["ghost", "secondary"] as const).map((variant) => <Row key={variant} label={variant}>
            <IconButton variant={variant} size="sm" label="Copy" icon={Copy} />
            <IconButton variant={variant} label="Edit" icon={Pencil} shortcut="⌘E" />
            <IconButton variant={variant} size="lg" label="Settings" icon={Settings} />
            <IconButton variant={variant} pressed label="Pinned" icon={Archive} />
            <IconButton variant={variant} busy label="Refreshing" icon={Archive} />
            <IconButton variant={variant} disabled label="Delete" icon={Trash2} />
          </Row>)}
        </Section>

        <Section title="Fields">
          <Row label="input">
            <Input placeholder="Placeholder" aria-label="Placeholder" />
            <Input size="lg" defaultValue="Large field" aria-label="Large" />
            <Input icon={GitBranch} defaultValue="ada/sync-retry" aria-label="Branch" />
            <Input invalid defaultValue="not a url" aria-label="Invalid" />
            <Input disabled defaultValue="Disabled" aria-label="Disabled" />
            <Input readOnly defaultValue="Read only" aria-label="Read only" />
          </Row>
          <Row label="search">
            <SearchField value="" onChange={() => undefined} hint="⌘F" label="Search threads" />
            <SearchField value={search} onChange={setSearch} label="Search with value" />
          </Row>
          <Row label="field">
            <Field label="Project name" help="Shown in the sidebar."><Input defaultValue="mythra-web" /></Field>
            <Field label="Remote URL" error="Use an https:// or git@ address."><Input defaultValue="github/mythra" /></Field>
            <Field label="Notes"><TextArea defaultValue={"Multi-line text\nresizes vertically"} /></Field>
          </Row>
        </Section>

        <Section title="Select and Menu">
          <Row label="select">
            <Select label="Model" value={model} onChange={setModel} options={[
              { value: "gpt-5.4", label: "GPT-5.4", detail: "Balanced", group: "OpenAI" },
              { value: "gpt-5.4-mini", label: "GPT-5.4 mini", detail: "Fast", group: "OpenAI" },
              { value: "opus", label: "Claude Opus", detail: "Deep work", group: "Anthropic" },
            ]} />
            <Select label="Empty" value="" onChange={() => undefined} options={[{ value: "x", label: "Option" }]} placeholder="Choose a branch…" />
            <Select label="Disabled" value="a" disabled onChange={() => undefined} options={[{ value: "a", label: "Disabled" }]} />
            <Select label="Detailed" value="opus" detailed size="lg" onChange={() => undefined} options={[{ value: "opus", label: "Claude Opus", detail: "Claude Code · subscription" }]} />
          </Row>
          <div className="uig-menu-host">
            <Menu label="Thread actions" open={demo !== "dialog"} onOpenChange={() => undefined} trigger={(props) => <Button {...props} icon={Inbox}>Open menu</Button>}>
              <MenuSection label="Thread">
                <MenuItem icon={Pencil} shortcut="⌘R">Rename</MenuItem>
                <MenuItem icon={Copy} value="main">Copy branch</MenuItem>
                <MenuItem checked>Pinned</MenuItem>
                <MenuItem checked={false}>Show in Inbox</MenuItem>
                <MenuItem icon={FileText} description="Claude Code · subscription">Two-line item</MenuItem>
                <MenuItem submenu icon={Settings}>Default for new threads</MenuItem>
                <MenuItem disabled reason="Nothing to archive">Disabled item</MenuItem>
              </MenuSection>
              <MenuSeparator />
              <MenuItem danger icon={Trash2}>Delete thread</MenuItem>
            </Menu>
          </div>
        </Section>

        <Section title="SegmentedControl and Tabs">
          <Row label="segmented">
            <SegmentedControl label="View" value={segment} onChange={setSegment} options={[{ value: "files", label: "Files", count: 3 }, { value: "diff", label: "Diff" }, { value: "checkpoints", label: "Checkpoints" }]} />
            <SegmentedControl label="Size" size="sm" value={segment} onChange={setSegment} options={[{ value: "files", label: "Files" }, { value: "diff", label: "Diff" }, { value: "checkpoints", label: "Off", disabled: true }]} />
            <div style={{ width: 300 }}><SegmentedControl label="Fill" fill value={segment} onChange={setSegment} options={[{ value: "files", label: "Files" }, { value: "diff", label: "Diff" }]} /></div>
          </Row>
          <Row label="tabs">
            <Tabs label="Settings sections" value={tab} onChange={setTab} items={[{ value: "general", label: "General" }, { value: "models", label: "Models", count: 4 }, { value: "usage", label: "Usage" }, { value: "off", label: "Disabled", disabled: true }]} />
          </Row>
          <Row label="rail">
            <Tabs label="Tools" variant="rail" value={rail} onChange={setRail} items={[{ value: "agents", label: "Agents", icon: Inbox }, { value: "git", label: "Git", icon: GitBranch }, { value: "files", label: "Files", icon: FolderOpen }]} />
          </Row>
        </Section>

        <Section title="Switch, Checkbox, Radio">
          <Row label="switch">
            <Switch checked={on} onChange={setOn} label="On" />
            <Switch checked={false} onChange={() => undefined} label="Off" />
            <Switch checked size="sm" onChange={() => undefined} label="Small on" />
            <Switch checked={false} size="sm" onChange={() => undefined} label="Small off" />
            <Switch checked disabled onChange={() => undefined} label="Disabled" />
            <Switch checked={false} unavailable onChange={() => undefined} label="Unavailable" />
          </Row>
          <Row label="checkbox">
            <Checkbox checked={checked} onChange={setChecked} label="Checked" />
            <Checkbox checked={false} onChange={() => undefined} label="Unchecked" description="With a description line" />
            <Checkbox checked={false} indeterminate onChange={() => undefined} label="Indeterminate" />
            <Checkbox checked disabled onChange={() => undefined} label="Disabled" />
          </Row>
          <Row label="radio">
            <Radio name="uig-radio" checked={radio === "a"} onChange={() => setRadio("a")} label="Local" />
            <Radio name="uig-radio" checked={radio === "b"} onChange={() => setRadio("b")} label="Worktree" description="An isolated checkout" />
            <Radio name="uig-radio-2" checked={false} disabled onChange={() => undefined} label="Disabled" />
          </Row>
        </Section>

        <Section title="Badge and Kbd">
          {(["count", "status", "tag"] as const).map((kind) => <Row key={kind} label={kind}>
            {(["neutral", "accent", "success", "warning", "danger", "info"] as const).map((tone) => <Badge key={tone} kind={kind} tone={tone} dot={kind === "status"}>{kind === "count" ? "3" : kind === "tag" ? "M" : tone}</Badge>)}
          </Row>)}
          <Row label="outline">
            <Badge outline tone="accent">Fast</Badge><Badge outline tone="warning">Setup needed</Badge><Badge tone="warning">Needs approval</Badge><Badge outline>Default</Badge>
          </Row>
          <Row label="git">{["M", "A", "?", "D", "R", "!"].map((status) => <GitStatusBadge key={status} status={status} />)}</Row>
          <Row label="kbd">
            <span>Inline <Kbd>⌘K</Kbd></span>
            <Kbd variant="boxed">⌘</Kbd><Kbd variant="boxed">⇧</Kbd><Kbd variant="boxed">K</Kbd>
          </Row>
        </Section>

        <Section title="Card and ListRow">
          <div className="uig-grid">
            <Card title="Notifications" description="How Mythra Code tells you about finished work." actions={<IconButton size="sm" label="More" icon={Settings} />}>
              <CardRow title="Sound when a turn finishes" description="Plays only while the app is in the background." control={<Switch checked onChange={() => undefined} label="Sound" />} />
              <CardRow title="Badge the dock icon" control={<Switch checked={false} onChange={() => undefined} label="Badge" />} />
            </Card>
            <Card compact selectable selected title="Selected card" description="Theme tiles use this." tabIndex={0} />
            <Card compact selectable title="Selectable card" description="Hover shows a firmer edge." tabIndex={0} />
          </div>
          <div className="uig-list">
            <ListRow icon={<FileText size={16} />} label="src/sync/client.ts" meta="+42 −7" />
            <ListRow icon={<FileText size={16} />} label="Selected row with a long label that truncates when it runs out of room" meta="2m" selected />
            <ListRow nav current icon={<Inbox size={16} />} label="Current nav row" meta="12" />
            <ListRow variant="double" status={<PixelStatus state="working" size="md" />} label="Add streaming retry to the sync client" context="mythra-web · ada/sync-retry" meta="Working 12s" mark={<ProviderMark provider="claude" />}
              actions={<><IconButton size="sm" label="Archive" icon={Archive} /><IconButton size="sm" label="Delete" icon={Trash2} /></>} />
            <ListRow variant="double" status={<PixelStatus state="needs-you" size="md" />} label="Rotate staging database credentials" context="orbit-api" meta="Needs you" mark={<ProviderMark provider="openai" />} />
            <ListRow variant="double" nav current status={<PixelStatus state="done-unread" size="md" />} label="Fix flaky checkout e2e test" context="mythra-web" meta="Done" mark={<ProviderMark provider="cursor" />} />
          </div>
        </Section>

        <Section title="Tooltip, Banner, EmptyState, Skeleton">
          <Row label="tooltip">
            <div className="ui-tooltip" role="tooltip" style={{ position: "static" }}><span className="ui-tooltip-text">Copy path</span><kbd className="ui-kbd">⌘⇧C</kbd></div>
            <IconButton label="Hover for a live tooltip" icon={Copy} shortcut="⌘⇧C" className="uig-tooltip-target" />
          </Row>
          <div className="uig-stack">
            {(["info", "success", "warning", "danger", "neutral"] as const).map((tone) => <Banner key={tone} tone={tone} title={`${tone[0].toUpperCase()}${tone.slice(1)} banner`} action={tone === "danger" ? <Button size="sm">Retry</Button> : undefined} onDismiss={() => undefined}>
              One short sentence that says what happened and what to do.
            </Banner>)}
          </div>
          <div className="uig-grid">
            <div className="uig-box"><EmptyState size="lg" icon={GitBranch} title="No changes yet" text="Edits the agent makes in mythra-web show up here." action={{ label: "Open files", onClick: () => undefined, primary: true }} /></div>
            <div className="uig-box"><EmptyState icon={Search} title="No matching threads" text="Try another word or clear the filter." action={{ label: "Clear filter", onClick: () => undefined }} /></div>
            <div className="uig-box"><EmptyState tone="danger" title="Couldn't read the diff" text="Git stopped with an error." details="fatal: bad object 4f2a91c" action={{ label: "Retry", onClick: () => undefined }} /></div>
            <div className="uig-box"><EmptyState size="inline" icon={Inbox} title="Nothing waiting for you" /></div>
          </div>
          <div className="uig-grid">
            <div className="uig-box"><Skeleton variant="text" lines={4} delay={0} timeout={0} /></div>
            <div className="uig-box"><Skeleton variant="rows" rows={3} delay={0} timeout={0} /></div>
            <div className="uig-box" style={{ height: 96 }}><Skeleton variant="block" delay={0} timeout={0} /></div>
            <div className="uig-box"><Skeleton variant="text" delay={0} timeout={1} onRetry={() => undefined} /></div>
          </div>
        </Section>

        <Section title="PixelStatus and ProviderMark">
          {SIZES.map((size) => <Row key={size} label={size}>
            {STATES.map((state) => <span key={state} className="uig-pixel"><PixelStatus state={state} size={size} />{size === "md" ? state : null}</span>)}
          </Row>)}
          <Row label="working mark">
            <span className="uig-pixel"><PixelWorkingMark /> currentColor</span>
            <span className="uig-pixel" style={{ color: "var(--accent)" }}><PixelWorkingMark size="md" /> accent</span>
            <span className="uig-pixel"><PixelWorkingMark size="md" signal /> signal</span>
            <span className="uig-pixel"><PixelWorkingMark size="md" live={false} /> held</span>
          </Row>
          {([14, 20, 28] as const).map((size) => <Row key={size} label={`mark ${size}`}>
            {PROVIDERS.map((provider) => <ProviderMark key={provider} provider={provider} size={size} label />)}
          </Row>)}
          <WidthDemo />
        </Section>

        <Section title="Dialog">
          <Row><Button onClick={() => setDialog(true)}>Open dialog</Button><span className="uig-label">The harness captures it with &amp;demo=dialog.</span></Row>
        </Section>
      </main>
      <Dialog open={dialog} onClose={() => setDialog(false)} size="sm" icon={Trash2} tone="danger" title="Delete 3 archived threads?"
        description="Their transcripts are removed from this Mac. This can't be undone."
        footerStart={<Button variant="ghost" size="lg">More choices</Button>}
        footer={<><Button size="lg" autoFocus onClick={() => setDialog(false)}>Cancel</Button><Button size="lg" variant="danger-solid" onClick={() => setDialog(false)}>Delete</Button></>}>
        <Checkbox checked onChange={() => undefined} label="Also delete their worktrees" description="2 worktrees, 140 MB" />
      </Dialog>
      <ToastViewport />
    </div>
  );
}

const GALLERY_CSS = `
html, body, #root { min-height: 100%; height: auto; margin: 0; overflow: visible; }
.uig-shell { display: block; height: auto; min-height: 100%; overflow: visible; }
.uig-page { max-width: 1280px; margin: 0 auto; padding: 24px 32px 120px; }
.uig-head { display: flex; align-items: baseline; flex-wrap: wrap; gap: 12px; margin-bottom: 8px; }
.uig-head h1 { margin: 0; font: var(--type-title); }
.uig-head span { color: var(--ink-tertiary); font: var(--type-small); }
.uig-head nav { display: flex; gap: 10px; margin-left: auto; font: var(--type-small); }
.uig-head nav a { color: var(--ink-tertiary); }
.uig-head nav a[aria-current] { color: var(--accent); }
.uig-section { padding: 20px 0; border-top: 1px solid var(--border); }
.uig-section h2 { margin: 0 0 12px; font: var(--type-heading); }
.uig-row { display: flex; align-items: center; gap: 16px; min-height: 36px; }
.uig-label { flex: none; width: 96px; color: var(--ink-tertiary); font: var(--type-caption); }
.uig-items { display: flex; flex-wrap: wrap; align-items: center; gap: 10px 12px; }
.uig-swatch { display: inline-flex; align-items: center; gap: 6px; color: var(--ink-secondary); font: var(--type-caption); }
.uig-swatch i { width: 20px; height: 20px; border: 1px solid var(--border-strong); border-radius: 4px; }
.uig-menu-host { height: 330px; padding-top: 8px; }
.uig-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); align-items: start; gap: 12px; margin: 12px 0; }
.uig-list { width: 420px; padding: 4px; border-radius: 10px; background: var(--surface-source); }
.uig-stack { display: grid; gap: 8px; max-width: 640px; margin: 12px 0; }
.uig-box { padding: 12px; border: 1px dashed var(--border-strong); border-radius: 8px; }
.uig-pixel { display: inline-flex; align-items: center; gap: 6px; min-width: 24px; color: var(--ink-secondary); font: var(--type-caption); }
.uig-width { margin-top: 12px; color: var(--ink-tertiary); font: var(--type-small); }
`;

/** Mount the gallery in place of the app (development builds only). */
export function mountUiGallery(root: HTMLElement): void {
  const params = new URLSearchParams(window.location.search);
  const requested = params.get("theme") as ThemeName | null;
  const theme = requested && THEMES.includes(requested) ? requested : "mythra";
  document.documentElement.setAttribute("data-input-modality", "keyboard");
  const style = document.createElement("style");
  style.textContent = GALLERY_CSS;
  document.head.appendChild(style);
  document.getElementById("startup-status")?.setAttribute("hidden", "");
  createRoot(root).render(<Gallery theme={theme} demo={params.get("demo")} />);
}
