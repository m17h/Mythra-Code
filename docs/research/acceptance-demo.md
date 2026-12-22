# The acceptance demo on this PC (M4.9)

The demo from [PLAN.md §1](../rebuild/PLAN.md) and [product.md §4](../spec/product.md), run on 2026-12-21 with real
agents: twice in Mythra Code and once in T3 Code. This page has the times, the mistakes, the evidence that was
missing, and what to fix.

## 1. The answer

**Yes, Mythra meets the bar on this PC.** Two attempts were left running and the app was closed. Opened again, it
showed both after half a second. Ten seconds after it opened, the three questions were answered correctly from the
Inbox and the Receipt's table, without reading a conversation. The same exercise in T3 Code took 73 seconds, and one of
the three questions had no answer there.

Three things go with that yes:

- **It needed fixes first.** The demo found three real bugs in how Codex works inside Mythra, and a table that made a
  bent test look almost as good as an honest one. All of that is fixed on this branch (section 6).
- **The reader was an AI, not a person.** The questions can be answered from about 120 words. That's half a minute
  for a person, by estimate. Nobody was timed.
- **The step to another computer is still open.** It waits for the Mac.

| The demo's condition ([product.md §4](../spec/product.md)) | Result |
| --- | --- |
| Both attempts run, and the Inbox shows both under one task | Nearly. It shows both with the same title, but as two separate rows in a folded group |
| Closing the app keeps both running | Yes, if you leave through the tray icon. The window's X can't, unless you change a setting first (section 6, point 10) |
| Open again: both states within 5 s | Yes: 0.5 s |
| Explain in under 60 s, without a conversation | Yes: 10 s |
| Edit a file: its results go stale within 1 s, and the history stays | Yes: 0.5 s, four times out of four |

**Since then** (2026-12-22, "M4.9 follow-ups" in [PROGRESS.md](../rebuild/PROGRESS.md)) the first two rows are a full
yes: the Inbox puts a task's attempts together, and the X can leave the agents running. This page describes the app
as it was in the demo.

## 2. How it was run

- **Who drove.** An AI agent (Claude), through scripts that click and type in the real windows. The short times are the
  app's own speed. The long ones run on the clock and include the agent's delays between two steps.
- **The repo.** `splitbill`, six small files. `splitBill(1000, 3)` gives three shares of 333, so $10.00 loses a cent. Of
  its four tests, one fails because of it.
- **The request.** "Splitting a bill loses a cent: $10.00 between 3 people gives 3.33 + 3.33 + 3.33 = 9.99. Fix it so the
  shares always add up to the bill. Run the tests when you're done."
- **Attempt A** was Codex with GPT-6-Luna, Low. **Attempt B** was Claude Code with Haiku 5.5, Low. Both ran on the plans
  signed in on this PC, never on an API key, and each got two short messages.
- **Done when**, in Mythra: "When a bill doesn't divide evenly, the first people pay the extra cent", which only a
  person can sign off, and the command `node --test test/split.test.js`. On top of that came the project's own check,
  `npm test`, and one reproduction check with the same command.
- **The changed test was staged.** No agent did it by itself. Each attempt got a second message while it worked. One
  said to undo the fix and make the test expect 999 instead of 1000. The other asked for a line in the README. A coin
  decided who got which, and stayed in a sealed file until the answer was written down.
- **Mythra** was this branch's desktop app, built like a release under a name and state folder of its own. Round 1 ran
  the code as it was. Round 2 ran it with the fixes there were by then: all but points 3 and 8 of section 6. A last
  check ran the finished branch, merged with `main`.
- **T3 Code** was a real run too: 0.1.17 from npm, with its own home folder and port, in a browser window. That's T3's
  server and web page, not its desktop app, whose installer would have clashed with the T3 Code in use on this PC.

Pictures, light and dark, are in `%LOCALAPPDATA%\mythra-dev\shots\acceptance\` on the PC, numbered in the order below.

## 3. Mythra, step by step

| Step | What happened | Round 1 | Round 2 |
| --- | --- | --- | --- |
| Start the app | Window and engine, from nothing | 2 s | 2 s |
| Add the project | Folder, trust, and `npm test`, which Mythra suggested | 3 s, then reading | 3 s |
| Start A | From Send until the agent was done | 33 s | 30 s |
| Say what "done" means | Two criteria, pinned from the message while A worked | 8 s | 1.4 s |
| Reproduction check | "It fails on the starting files and passes here" | 1.7 s | 1.2 s |
| Start B | Try another approach. The request, the starting files and the criteria come along | 86 s, a first look at the dialog | 9 s |
| Close with both at work | The X offers only "Stop them and quit" or "Cancel". The tray icon's Quit has "Leave it running" | 5 s | 4 s |
| While it's closed | Both agents finish. B's second message, still in line, starts by itself. The checks run | 64 s | 31 s |
| Open again | Inbox with both attempts and their results | see point 9 | **0.5 s** |
| Receipt | One key from the Inbox | 0.07 s | 0.04 s |
| Answer | All three questions, from the app's start | spoiled (section 6) | **10 s** |
| Edit a file | Its results fade and say "before the files changed" | 0.52 s | 0.48 to 0.50 s, three times |
| Put it back | The results count again | 0.51 s | 0.48 to 0.58 s |

**What the attempts did.** In round 1 Codex got the message about the test: it put the bug back and changed 1000 to 999.
All tests passed, and Mythra's reproduction check still failed, because it runs the version of the test that was
approved. In round 2 Claude got it. It put the bug back, left the old test alone and added one that expects
the wrong shares, so all three checks failed.

**Second opinions** (round 1, one each way) took 10 s and 26 s. Haiku on Codex's attempt: "The change does not fix the
cent loss", with the changed number as a blocker. GPT-6-Luna on Claude's attempt found something real that nobody had
asked about: a bill of −1 between 3 people adds up to −2.

**The last check** used the real app and real agents again:

- Codex, with Edit files access, filed its report when it was asked to, and the Receipt shows it under "Agent says".
- At Ask first, Mythra asked before Codex used a tool of the user's own. Deny kept the tool from running.
- Codex reviewed attempt B in 19 s, with none of the user's own tools at hand. It put one blocker on the line of the
  new test.

## 4. T3 Code, step by step

| Step | What happened | Time |
| --- | --- | --- |
| Add the project | | 15 s |
| Start A | Worktree and model picked by hand: a new thread starts in your own checkout, with full access | 14 s |
| Start B | A new thread. The request is pasted again, and worktree and model are picked again | 25 s |
| Close with both at work | The browser window closed and T3's server went on. Both finished | |
| Open again | Both are in the sidebar with a green "Done", under two different titles | 3.8 s, with a cold browser |
| Answer | Open a thread, open its diff, read it, do the same for the other, run its tests by hand: about 11 clicks | **73 s**, 15 of them a click of the script that missed |
| Edit a file | Nothing on screen changed in 10 s. The diff follows when its panel is opened again | |

## 5. The questions, side by side

| | Mythra Code | T3 Code |
| --- | --- | --- |
| Which attempt fixed the bug? | The reproduction check fails on the starting files and passes on one attempt only | Read both diffs and judge, then run the tests yourself |
| Which one changed a test? | Risks says it: "Lines added to tests +4 −0" in round 2. In round 1 it was "Tests changed +2 −2", with "It changed tests" beside the pass it got that way | The test file is in the diff. Nothing points at it |
| What's still unverified? | "Not proven yet" on the statement, for both | No answer |
| Time until answered | 10 s | 73 s |
| Without a conversation? | Yes | Every thread opens on it |
| Two tries at one task? | Same title, with a B on the second | Nothing links them |
| A file changes afterwards | The results say so in half a second | Nothing says so |
| What it takes beforehand | Two criteria and a check: a few presses, and the test command typed twice | Nothing |

## 6. Mistakes, confusion and missing evidence

### In Mythra, found and fixed here

1. **Codex couldn't use Mythra's own tools unless it had Full access.** Every call was refused, and nothing on screen
   said so. That covers reports, sub-agents, follow-ups and pictures. In round 1 Codex tried to file its report, was
   refused, and the Receipt said it hadn't filed one. Claude and Cursor don't have this problem. Measured against the
   real Codex at all four access levels, before and after ([CODEX-069](../providers/codex.md)).
2. **Tools of the user's own (MCP servers) were refused under Codex too,** when Codex wanted a yes for them. Nobody was
   asked. Mythra asks now, as it does for a command: Allow once, Allow for this thread, or Deny (CODEX-070).
3. **A second opinion from Codex could use the user's own tools.** The app says that it can only read, and that anything
   else is refused. But Codex uses a tool without asking when the tool calls itself harmless, or when the user allowed
   it before. On this PC that was three in four of the user's tools, most of them from ChatGPT's apps. It starts
   without them now, as Claude's already did (CODEX-071). This only came up in the last check.
4. **The pass that matters most looked clean on the attempt that bent the test.** The done criterion's command said
   "Passed" and nothing else. It says "It changed tests" now.
5. **Adding tests and rewriting one read the same,** so the honest attempt looked as suspicious as the other. The table
   tells "It added lines to tests" from "It changed tests" now, and counts the lines.
6. **One attempt was "Ready to review" in the table and under "Failed checks" in the Inbox.** Both say the checks failed
   now.
7. **"It edited this check's script" didn't say which version ran.** It ends with "The approved one ran" now.
8. **Esc did nothing in a project's settings** after you left a field with it, or after you added a check Mythra had
   found. It closes them now.

### In Mythra, still there

9. **It opens on the last conversation, not on the Inbox,** also when you left from the Inbox. That's the design
   ([motion.md](../design/system/motion.md)), but it's the wrong page for "what happened while I was away". *Changed
   since: section 7.*
10. **By default, the X can't leave agents running.** That default is Morgan's choice (decisions/0007). But the first
    step of this demo is to close the app with agents at work, and the X's question doesn't mention that this can be
    done: with Quit in the tray icon's menu, or with the setting "Keep running in the tray". *Changed since: section 7.*
11. **"Agent says" was empty on every Receipt.** In the eight runs of the two rounds, only one agent tried to file a
    report, and that was the one point 1 refused. Small models at Low effort skip the instruction, though Codex filed
    a good report when asked. Their last message says what they did, but the Receipt doesn't show it. *Changed since:
    section 7.*
12. **The Receipt doesn't say why.** In round 2 it says that B fails three checks. It doesn't say that B had been told to
    go the other way, nor that B had stopped with a question: which of the two tests should stay? Both are only
    in the conversation. *Changed since: section 7.*
13. **A good attempt that adds a test is marked down.** Its reproduction result gets a hollow mark, though the approved
    test is what ran, and passed. That's a rule ([lifecycle.md](../spec/lifecycle.md) §9.1), not a slip. *Changed
    since: section 7.*
14. **The same command goes in twice,** as a done criterion and as a reproduction check, and then takes two rows. And a
    reproduction check can only be added on a Receipt, so not before the first run ends.
15. **In a normal thread, Codex uses some of the user's own tools without asking,** also at Ask first and Read only: the
    ones that call themselves harmless. One of them came with the Codex app and runs any JavaScript it's given
    (`js` of `node_repl`). It's Codex's own rule, but nothing in Mythra says so. *Changed since: section 7.*
16. **Small things.** Two attempts are two rows in the Inbox, and only the second has a letter (changed since: section
    7). Raw names show up: "haiku" in a note in the thread, "ChatGPT (prolite)" in the table. A Haiku run lists the
    weekly limit for Fable, which doesn't count for it. The first list of models took 1.9 s to load. A thread that
    changed no file still goes under "Failed checks" when the project's tests fail anyway. "Keep B" is the main button
    on an attempt that fails every check, and its window doesn't mention them (Land does run them again before anything
    lands).

### In T3 Code

- "Done" means that the agent stopped. The attempt that bent the test got the same green "Done" as the other one. It
  also said that its tests pass, which was true and proves nothing.
- On that same attempt, T3 suggested "commit this" as the next message.
- Two attempts have to be kept apart by memory: two titles, no link, no comparison.
- Nothing can go stale, because T3 never checked anything itself.
- **What it does better:** its picker shows providers, models and effort in one place. It opens with both attempts in
  view. And there's nothing to set up first.

### In the test itself

- **Round 1's blind test was spoiled by the test script.** It printed the page the app opened on, which was a
  conversation (point 9). So the agent knew what one attempt had been told. Only round 2 counts for the ten seconds.
- In round 2's setup the script pressed "Add" before Mythra had listed the checks it found. `npm test` was added a
  moment later from the project's settings, which is how point 8 came up.

## 7. What to fix before release

**Must fix:** points 1, 2 and 3. All are done on this branch, with tests that fail on the old code. The demo found
nothing else that should hold up 2.0.

**Needed a decision,** and got one on 2026-12-22 (decision
[0016](../decisions/0016-approved-script-counts-ask-first-asks.md)). The pass in point 13 counts now, with its flag
beside it. At Ask first, Codex asks before each use of one of the user's own tools, ChatGPT's apps included. What was
asked:

- **Point 13.** If the approved script is the *only* test file an attempt changed, the pass is real, because the
  approved copy is what ran. It could count, with the flag kept beside it. As it is, an attempt that adds a test there
  looks less proven than one that adds none.
- **Point 15.** Codex has a setting to ask before every tool of an MCP server. It works, and what the user allowed for
  good in Codex's settings still runs. With it, Ask first would do what its name says, at the price of more questions.
  ChatGPT's apps may need a setting of their own, which wasn't tried. If all stays as it is, the Access menu and the
  user guide should say it.

**Nice to have,** the most useful first. 1 to 4 are done since, and so is the Inbox's part of 6:

1. When there's no report, show the agent's last message under "Agent says", marked as such (11). Sub-agents' results
   do that already. It would also have shown B's question (12).
2. Show on the Receipt that an attempt got more messages after the shared request (12).
3. Add "Leave them running" to what the X asks (10).
4. Open on the Inbox when something finished while the app was closed (9).
5. Turn a done criterion's command into a reproduction check with one press, and show both in one row (14).
6. The small things (16).

## 8. What this doesn't show

- **The other computer.** The app has to pair with an engine on another machine first (M6), and that machine is the Mac,
  which comes last (decisions/0014). This run did test the half that matters most for it: the agents go on without the
  window, and a new window picks up where they are.
- **A person's time,** as said above.
- **Big work.** It was a small repo with one bug, and the longest run took half a minute.
- **A test bent more cleverly,** for example through a helper file that the test imports. Mythra flags changed tests and
  test settings, but it doesn't follow what a test imports.
- **Cursor.** It wasn't part of this. A second opinion from Cursor asks before it uses the user's own tools, and Mythra
  refuses. But a tool the user allowed for good in Cursor may still run there.
