# Information architecture (round 3.2)

Round 3.1's [ia.md](../round3.1/ia.md) still holds: the window, the sidebar, the thread, a sub-agent's
thread, the Agents panel, the drawer, one home per element. This file covers what round 3.2 adds or
changes, and why. Section numbers here are this file's own.

## 1. Visuals in the chat (rule 23, decision 0007 §1)

An agent can show its work as a chart, an HTML page, a screenshot or an image. Each one becomes a
timeline item of its own, between the agent's paragraphs, at the conversation's width. A visual never
appears in a side panel, a tab or a separate window.

### The frame

Every visual has the same frame, whatever its kind:

| Part | Holds |
| --- | --- |
| Head | The kind's icon, the **title** the agent gave it, then the kind and one fact in grey ("Chart · kB gzipped", "Screenshot · 1440 × 900", "Generated image · gpt-image-2 · 1536 × 1024"). On the right: Source (charts and pages), Copy and Save (images), and Full size. |
| Media | The visual itself, keeping its own shape. Charts and pages are drawn at the column's width; images are scaled down, never up. The whole media area is one button: click anywhere to open it full size. |
| Caption | The agent's sentence about it, under the frame, in the conversation's own type. It is optional. |

The frame is quiet: a hairline border, the raised surface and no shadow. The visual is the content, and
the frame only names it.

### The kinds

- **Chart.** The agent sends a spec (rows, series, unit) through `mythra_show`, and Mythra draws it.
  Mythra, not the agent, draws charts, so every chart in every thread has the same type, colours,
  hover tips and dark mode. The prototype's is a dumbbell: before and after, in one hue at two steps,
  with a legend, values on both ends and the change on the right. The dataviz rules apply: one axis,
  thin marks, a recessive grid, and text in text colours.
- **Page.** HTML and CSS the agent wrote. It runs in a sandboxed frame with scripts allowed but no
  network and no access to Mythra. The theme reaches it as CSS variables (`--m-ink`, `--m-bg`,
  `--m-viz`…), so a page written once looks right in light and dark.
- **Screenshot.** An image the agent took. The head gives its size; full size gives its path.
- **Generated image.** The head gives the model and size; the caption is the prompt.

### States

- **Loading:** the frame takes its final size at once, so nothing below it jumps. A skeleton
  shows in the media area, with "Rendering the page…".
- **Blocked:** "Blocked: this page tried to load a script from cdn.jsdelivr.net. Visuals run without
  network access, so nothing outside the page can load." There are two ways out: View source, and
  "Ask Codex to draw it without the CDN", which sends that message. The head says "Page · didn't load"
  and loses its Full size button, because there is nothing to enlarge.
- **Failed:** the same frame, with the error in place of "Blocked". It isn't shot separately, because
  it differs only in its words.

### Full size

One click on a visual grows its stage out of the frame until it fills the window, and Esc shrinks it
back into the same frame. Both are one continuous motion, so you always know where the visual lives.
While it is open, the frame in the conversation is empty, so the visual is never in two places.

- **Top bar:**
  - the kind, title and meta, as in the frame;
  - Preview and Source, for charts and pages;
  - Copy and Save, or Copy source;
  - Close, labelled, with its key.
- **Stage:**
  - The visual is as large as the window allows, keeping its shape. A chart is redrawn larger rather
    than scaled.
  - An image never goes past its own pixels.
  - A page is drawn at the width it was written for and scaled up, so it doesn't reflow into a
    different layout.
- **Footer:** the caption, then where the visual came from ("Drawn by Mythra from Codex's mythra_show
  spec", "Sandboxed: no network, no access to Mythra", or the file path), and a pager, "2 of 5", with
  ← and →.
- **Keys:** Esc closes, and ← and → step through every visual in the thread. Clicking the backdrop
  closes it too.

The full-size view covers the whole window, including the sidebar. A visual worth enlarging is worth
the whole window, and a half-covered sidebar would only be noise. The window's own caption buttons
stay visible and work.

### Why not a panel or a new window

A panel would put the visual beside the conversation, where a second thing competes with the first
(rule 19 again). A new window gets lost behind the app. Growing out of the frame and back keeps a
single place for each visual, and that place is in the conversation.

## 2. Inbox, not Desk

Decision 0008 settled the name. Round 3.2 had proposed it for the same reasons:

- **It explains itself.** Everyone already knows what an inbox is: things arrive there, you deal with
  them, and they leave. "Desk" needed the tooltip to make sense.
- **It takes a count.** "Inbox 3" reads as three things waiting; "Desk 3" doesn't read as anything.
- **It matches what's in it.** Questions and approvals, failed checks, and work ready to review are
  all things that arrive and wait on you. It is not a workspace.

The subtitle says what it collects: "What's waiting on you, from every project: questions and
approvals, failed checks, and work that's ready to review." The empty state says what will arrive:
"Nothing is waiting on you. 3 threads are working. When one asks you something, finishes, or fails a
check, it lands here."

The internal names (`desk` in code, `DeskEntry` in the engine) stay. The URL is `#/inbox`, and `#/desk`
still works.

## 3. Where the new settings sit

The Settings sections are General, Appearance, Providers, Sub-agents, Agent Relay and Keyboard.
Machines is gone (decision 0008 §5). Settings now opens on General.

| Setting | Section | Why there |
| --- | --- | --- |
| When I close the window | General › Window | It's about the app, not about any provider or project. It sits first because it's the one setting that can surprise you. |
| Name new threads for me, Written by | General › Thread titles | It applies to every thread. The model picker sits in General, not Providers, because you choose it for what it does. |
| How and when to use other models as sub-agents | Sub-agents | It's a thing you write, not a switch, so it gets its own section. Access and the per-thread limit sit beside it. |

**When I close the window** has two radio cards rather than a switch, because both answers need a
sentence:

- **Quit Mythra Code** (Default): "Closes the app. If agents are working, Mythra asks before it stops
  them, and they show as interrupted next time."
- **Keep running in the tray**: "Agents keep working with the window closed. Open it again or quit
  from the tray icon."

**Written by** defaults to "Same provider as the thread": Haiku 5.5 for Claude threads and gpt-6.3-mini
for Codex threads. Its menu groups the fixed choices under Claude and Codex with their logos. An
example row shows a real first message and the title it would get.

**Sub-agents.** The box is empty as it ships (decision 0008 §3). Its placeholder is the example:
"Use GPT for code review. Use Haiku for quick searches." Under it:

- "What you say in a chat overrides this.";
- the names you can use, with their logos.

The intro says that sub-agents can't start sub-agents of their own.

## 4. Closing the window with agents at work

With Quit chosen, the window's close button checks for work. If nothing is running, it
quits. If something is, it asks exactly once:

> **12 agents are working. Stop them and quit?**
> They'll show as interrupted when you open Mythra Code again.
>
> - Queue entries survive an engine restart · and 6 sub-agents
> - Hand-off briefing excerpts · and 3 sub-agents
> - Pricing page copy · 1 sub-agent
>
> To keep agents working with the window closed, choose *Keep running in the tray* in Settings.
>
> [Cancel] [Stop and quit]

**What the count includes:**

- each running thread's own agent;
- every sub-agent that is working, waiting or queued, because quitting stops all of them;
- a sub-agent under a thread that is itself waiting on you, which is why "Pricing page copy" is listed.

**The buttons:**

- **Cancel** has focus, so Enter or Esc never stops work by accident.
- **Stop and quit** is soft red, not solid.
- The link opens Settings › General.

With "Keep running in the tray" chosen, closing just hides the window.

## 5. One kind of Back

In round 3.1, Back from a sub-agent went to its thread, while Alt+← retraced your history. Open an agent
from the palette, or from another thread's group, and the two went to different places (3.1 weakness 5).

Now, in a sub-agent, the Back button, Esc and Alt+← all go to the agent's own thread, the one the
button names. The thread opens at the same scroll position, and the row you came from glows. Alt+→
goes forward into the agent again. Outside a sub-agent, Alt+← still retraces your history. Back pops
history when the thread is the page you came from, so the history stays clean either way.

## 6. One level of sub-agents (decision 0008 §2)

A thread's agent can start sub-agents, and a sub-agent can't start its own. So the panel has one level
(thread, then its agents), Back goes up one step, and nothing needs a "for <agent>" line. Settings ›
Sub-agents says so in its first sentence. 3.1 weakness 4 (nested sub-agents) is closed by the decision,
not by design.

## 7. No machine grouping (decision 0008 §5)

The sidebar lists projects under a plain "Projects" label. The Agents panel groups by thread, and each
group shows its project's mark. Nothing says "Studio · this PC" or "MacBook Pro" any more. Usage says
"every run on this PC". Agent Relay keeps its own section, because it syncs your agent setup between
computers, which is a different thing.

## 8. Done when: one place to act

In round 3.1, Done when showed under your message to read and again in About this thread to act on
(3.1 weakness 1). Now:

- **The lines under your message are where you act.** Hovering them shows each line's action and how
  it was shown:
  - for a passed check, Re-run, with "passed 10:44 · 4.1 s";
  - for an unproven statement, Sign off, with "shown by queue-restart.test.ts";
  - a + to add one.
- **About this thread only summarises:** "1 of 2 met", then "Under your first message, where you can
  re-run, sign off or add one", and a Show button that scrolls there and makes the lines glow.

## 9. Agents panel keys

The panel is one Tab stop: the agent on screen, or the first row. Inside it, ↑ and ↓ move between
rows, Home and End jump to the ends, and Enter opens the agent. The finished-agents toggle is a row
like the others. Twelve agents used to be twelve Tab stops; now they are one.

## 10. The drawer on short windows

The drawer's default height is `clamp(176px, 45vh − 140px, 360px)`:

| Window height | Drawer |
| --- | --- |
| 800 px | 220 px, leaving about 535 px for the conversation and composer (it was 500 px) |
| 1080 px | 346 px |

A height you drag to is still remembered.

## 11. Where logos appear (rule 22, decision 0007 §4)

A logo appears wherever a model or provider is named, always before the name and never alone:

- the composer's model chip and its menu;
- each Agents panel row and each sub-agent's title;
- the request card;
- the details' Model row;
- Usage, for each model row and each plan;
- Settings: Providers, API keys, the title-model picker and the sub-agent model names.

Logos are 14 px in rows and menus, and 16 px in Settings' provider rows. Thread titles in the sidebar don't carry a logo:
the sidebar is about work, not about who does it, and twenty small logos would be noise. The logo
always comes from the provider the engine reports.
