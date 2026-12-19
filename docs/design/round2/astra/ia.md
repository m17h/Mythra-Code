# One thread, one place beside it

M0.12 · Second exploration · Astra

## Diagnosis from the first round

I reviewed the seven light/dark pairs for each proposal.

- Alloy spent three edges on orientation. The selected thread appeared in a sidebar, among tabs mixed with Desk, and in a title. At 900 px tall the combined console began around y=540, after another 136 px of chrome and before accounting for the composer. The approval vanished. A taller window would only postpone the problem.
- Folio gave the request a useful sequence (why, command, choice, scope) and kept the editing surface quiet. Keep those. The rail hid the names Morgan switches between and put Run in both the rail and the title bar. The output page then hid the task entirely. The decorative wave explained nothing.
- Signal moved the navigation targets each time work changed state. The blue wall, orange New button, bright selection, orange rules, uppercase labels and boxes fought the one genuinely urgent decision. The detailed comparison was useful. Its hierarchy was buried.

## Navigation contract

Home is Desk. For a specific piece of work, go directly to a thread in the left navigator. For something that needs attention, open Desk and move down its list. These solve different problems. A thread has a stable address under a project while the Desk order can change by the second. No list of tabs to maintain.

```
+---------------------------+--------------------------------------------------------+
| Mythra Code        Search | [navigator] Gecko Studio / branch / machine    Run  >_ |
| New thread             ^N |                                                        |
| Desk                    2 |       Anchor timeline zoom                             |
|                           |       Pin  Done when ...                               |
| Desktop  ZEDS-PC          |                                                        |
|   Gecko Studio            |                    [ Morgan's message ]                 |
|     Anchor timeline zoom  |       Agent name    time                               |
|       > 2 children        |       Work log >  duration / edits / commands          |
|     ...                   |       Sub-agents >  name / scope / progress            |
|   Mythra Code             |                     name / scope / progress            |
|     Prevent double sends  |       Agent response                                   |
|     ...                   |       [ Request from child / reason / command ]        |
| Laptop  MacBook Pro       |       [ Allow once     Deny                Scope ]     |
|   Dustwake                |                                                        |
|     ...                   |       Queued    follow-up                    edit / x  |
|                           |       +----------------------------------------+       |
| Usage                     |       | Draft                                  |       |
| Settings                  |       | +  model  access  effort  mic stop send|       |
+---------------------------+-------+----------------------------------------+-------+
```

- Machine headings contain projects. Collapse either level to shorten the list. The device glyph and name distinguish local and remote work. A disconnected host retains its history and blocks writes. Never pick a different host on failure.
- A project opens or closes its threads. New thread uses the current project, with a project/host selector and base branch before the first send. The composer can start immediately. No setup form. The checkout in the toolbar identifies where the command will run, especially with navigation hidden.
- Each thread is an attempt. An ordinary single attempt uses the task title. Siblings gain A/B labels in a task disclosure. Selecting an attempt opens its own conversation. The title and pinned Done when line are part of that conversation. Pin from a message or edit the line to version the condition. Work log expands in place for commands, reads, edits, delegation briefs and returned results. Native agent tools stay there.
- The bottom edge belongs to the author. One queue line immediately above the composer can be edited or removed. Typing reveals Steer and Queue on busy threads. Enter sends or queues, Shift+Enter inserts a line break, Ctrl+Enter steers when supported. The mic puts words at the cursor. Stop names the affected children. Queued drafts stay bound to their dispatch context. A changed context needs explicit release.
- Application destinations stay at the foot of the navigator. Usage separates API estimates from subscription headroom. Settings contains provider identity and isolation, Relay health and the resolved files and skills for a particular project/provider. “What this agent sees” in a new thread opens that same inspection view scoped to the current selection. Back restores the unsent draft. A context change must never quietly start a paid turn.

## The second surface

```
+----------------------------------------------------+----------------------------+
| [navigator] Desk 2  project / machine       Run  >_ | Output · checkout     ... x|
|                                                    |                            |
|                 Parent thread                      | Live command output        |
|                 and pinned goal                    | http://localhost:5173      |
|                                                    |                            |
|                 Conversation                       | or                         |
|                                                    |                            |
|                 Request                            | Terminal · PowerShell      |
|                                                    | shell in same checkout     |
|                                                    |                            |
|                                                    | or                         |
|                                                    |                            |
|                 Queue                              | Parent > Child             |
|                 Composer                           | Brief, chat, own composer  |
+----------------------------------------------------+----------------------------+
```

Exactly one **Run** control, in the active thread's toolbar. Desk, Settings, Usage, Receipts and an uncreated checkout have none. Clicking starts the saved project command here and opens its output. While alive the same control shows output again, with a state indicator. Session actions (Stop, Restart, command configuration) belong to that output. Closing it hides the view and leaves the process running. An agent asking to start it gets an ordinary approval.

The adjacent terminal glyph opens the user's optional shell. This replaces the content on the right. It never adds a floor under the chat. Run output, shell and child inspection share one full-height space with a draggable boundary, independent scrolling and a close affordance. Files and URLs are links. Agent shell output belongs to the Work log. Esc returns focus and the original navigation width. Keep the draft, scroll anchor and hidden process.

The parent's roster sticks when scrolling. Each row gives the task, provider and model, elapsed time, state, isolation, access and billing. Open it for the brief and conversation. Use its menu for Stop and launch details. A launch needing consent shows the price source, budget, scope and exact checkout before dispatch. The same children nest under a collapsed count in the navigator and under their parent on Desk. Ctrl+click promotes a child to the main view for prolonged work. Inside the child, follow “Delegated by” back to the parent. Its own composer steers or queues independently. Stopping a parent stops its descendants.

## Attention and evidence

```
Desk · all machines                       Receipt / Prevent double sends
  Needs you                                base main @ hash    A       B
    question / task / host / age           provider and model   ...     ...
    approval / task / host / age           reproduction         pass    stale
  Failed checks                            changed tests        no      yes
    failing command -> Receipt             manual criterion     open    open
  Ready to review                          files, risk, outputs [inspect either]
    one task -> compare A and B            Agent says           ...     ...
  Running                                  Acting on A
    parent -> thread                       Keep / Request changes / Try another
      child -> child thread                approach / Hand off / Discard
```

- When elsewhere, the count beside Desk counts unanswered requests and holds. A thread's status glyph identifies its blocker. No floating interruption. A child request is attributed inline in both conversations and opens from Desk. All three reference one request. Answer once and advance when triaging. Merely opening changes nothing.
- Desk orders by urgency then oldest first within a group. Host is explicit in each row and the machine selector narrows the queue. The worktree disk budget lives here. Failed and review rows open evidence directly. Running rows open conversations.
- A finished turn leaves a Receipt link in its timeline. The latest Receipt owns the comparison. One shared base, aligned attempts with named providers, the same reproduction and criteria in each column, changed tests and stale reasons before summaries. Open the relevant hash-bound output or diff. Agent statements are separate. Select A or B to retarget the **single** action row. Stale Keep needs explicit confirmation. Keep commits to the selected branch only. Request changes returns feedback to that attempt, trying another starts at the original base, handing off starts with an editable brief, and discarding leaves siblings alone.

## Keyboard and sizing

Ctrl means Command on macOS. Ctrl+K searches destinations and thread names across hosts, including collapsed children. Ctrl+N creates, Ctrl+1 opens Desk, Ctrl+B toggles navigation, Ctrl+backtick opens the shell. j/k or arrows move through Desk and within the focused roster, Enter opens, Tab reaches row actions. Esc closes the innermost menu, inspection or detail first. No letter shortcuts while composing.

| Window | Navigator | Conversation | With the second surface |
| --- | --- | --- | --- |
| 1280 × 800 | 252 | Centered, up to 820 | Retract navigator, reserve 440 on the right, 839 left. Tighten vertical gaps. |
| 1440 × 900 | 272 | Centered, up to 820 | Retract navigator, reserve about 520 on the right, 920 left. Same reading width and full-height chat. |
| 1920 × 1080 | 288 | Cap reading width at 880 | Keep navigator and about 600 on the right. The spare width goes to margins. |

Below 1620 the navigator reopens over the leading edge while inspecting, then retreats on selection. Desk stays reachable with its count. Resizing protects at least 740 px for the main pane at these sizes. Narrower windows can replace the body temporarily, preserving a one-step return. Nothing stacks two consoles or squeezes a parent into a narrow column. Long transcripts scroll between the toolbar and queue. Nothing about the viewport changes which machine a command targets.

## Project and personal setup · Morgan's second brief

The workflow reference is [the T3 Code audit](../../../research/t3-audit.md), especially ``2.3 and 3.6. Keep direct project switching, a composer that stays alive during work, an expandable activity record and a steerable child on the right. Add a visible obligation between *independent* threads and a comparison that can be judged without reading either chat.

```
New thread                       Project setup                    Project settings
Desk                  2          1 Folder and trust               Gecko Studio / ZEDS-PC
Add project                      2 Instructions                    Instructions / Agents / Commands
                                 3 Agents and skills               Global · Agent Relay [read only]
ZEDS-PC                          4 Checks and startup              Project · AGENTS.md [edit]
  Gecko Studio    gear v                                            Project · CLAUDE.md [edit]
    Anchor timeline zoom         Previous   Continue                Local overrides
    > 2 children                                                    Keep files in sync [ ]
    Check proxy playback         Finish -> new thread               Rerun setup
```

- Add project sits with creation and Desk. Choose a machine, existing folder, new folder or Git source, confirm trust, inspect the proposed instructions, choose a preset or set model and permissions by role, enable skills and approve commands. A visible step list permits going back without losing input. Finish creates the project in the selected machine group. Untrusted folders cannot execute commands.
- Each project has a settings glyph on its own line. The project name still expands the list. Instructions, agent roles and commands share the same editor controls with setup. Open the file layer to edit it or choose the global read-only Relay layer to see the inherited rules. Linked project files require explicit opt-in. Agents owns role models, permission ceilings, skills, limits, follow-up policy and reusable presets. Commands owns the check list, saved command and optional preflight. No launch control in configuration.
- Settings is for the whole app. Open Appearance from its header to adjust theme, accent, interface font, code font and density with live feedback. The chrome updates at the same time. Appearance is the one home for these preferences. Return with Esc.

```
Launching thread                     Desk · Running           Independent target
Anchor timeline zoom                 Anchor timeline zoom     Check proxy playback
  > 2 children                         > 2 children             Started by Anchor timeline zoom
  Follow-up -> Check proxy playback   Check proxy playback      Follow-up when checks pass
  When checks pass · verify drift       Follow-up -> Anchor      Report drift at 150%
```

A launch records a commitment. A rule names the other top-level thread, what the launcher will verify and the wake condition (finish, elapsed time or checks passing). Follow the title in either direction. Desk shows the rule beside the work in progress. The rule expands in place to reveal the exact question and change the condition. A check result can wake the launcher with the target's status. A blocked delivery goes to Needs you. Stop includes managed descendants only. A typed queue entry is a separate send to this conversation.

The small satisfying moments come from the work. When a check turns current its checkmark draws once. When an answer lands the decision condenses into a single line. A new thread joins its project exactly where the eye will look for it. All reduce to instant changes with reduced motion.

## Prototype review route

Open [index.html](index.html) directly. Start at Desk. Use the machine filter and j/k, then open **Prevent duplicate sends**. Choose B to inspect its stale result. Recheck it and compare the remaining risk. Esc returns to Desk.

Choose **Anchor timeline zoom** under Gecko Studio. Open **Test trackpad zoom**, type in the child, then try Steer. Close it and open **Check proxy playback**. Check playback and follow the launcher link back to see the result. Try the toolbar's Run and terminal controls in turn.

Select **Add project** for all four steps or a project's gear to change its rules. **Settings** opens provider and Relay inspection, with Appearance at the top. Preferences persist locally. Work and project state reset on reload.

Useful direct entries are [new thread](index.html#new), [running](index.html#thread), [output](index.html#run), [terminal](index.html#terminal), [child](index.html#child), [Desk](index.html#desk), [Receipt](index.html#receipt), [Settings](index.html#settings), [Usage](index.html#usage), [setup](index.html#setup), [project](index.html#project), [appearance](index.html#appearance), [follow-up](index.html#follow) and [target](index.html#proxies). The [critique](critique.md) distinguishes the intended product behavior from the simulated interactions.
