# 0022 · Agents across threads, the Inbox, and the macOS floor

- **Status:** accepted
- **Date:** 2026-12-24
- **Decided by:** Morgan, 2026-12-24. The details are the coordinator's and the agents', and Morgan may overrule
  any of them.
- **Changes:** screens.md (the transcript, the Inbox, Settings › Agents and Settings › Agent Relay); the engine's
  tools for agents; the release order in PLAN.md M7

## Decisions

1. **macOS 14.5 or later.** 2.0 needs Safari 17.5's WebKit for its colours. Morgan accepts that a 1.x user on an
   older macOS who updates gets a 2.0 that won't open until they update macOS; the release notes say so. No
   bridge release.
2. **More before release.** Morgan will add or adjust a few more things first. Visual checks and testing happen
   on Windows, as before; the Mac is checked again once, when the release is ready.
3. **I1 · Agent Relay's logo** next to its name in Settings › Agent Relay.
4. **I2 · Agents start threads.** When the user asks, an agent in a thread can start agents in other threads,
   and those can have sub-agents of their own.
5. **I3 · Agents read other threads.** When the user asks about another thread, an agent can find and read it.
6. **I4 · Agents at work in the chat.** The transcript shows the agents working for the thread. Past a certain
   number it shows as many as fit and says how many more are running.
7. **I5 · The Inbox lists what needs the user.** In the spirit of an inbox-style sidebar: a thread shows up when
   it needs the user (a question, an approval) or has finished and the user hasn't seen it, and goes away while
   it's working. Opening a finished thread anywhere, the sidebar included, takes it out. A "Working" section,
   closed by default, lists every working thread. The Inbox entry in the sidebar shows how many items need the
   user and haven't been seen.
8. **I6 · Limits on sub-agents.** Settings set the most sub-agents working at once in one thread and on the whole
   machine; any number, or no limit.
9. **I7 · A small line, not a panel** (Morgan, 2026-12-24, after seeing I4). The agents card took as much room as
   the composer, on top of it. Agents at work show as a small indicator in the chat history instead: that agents
   were started and are working, with the count. The Agents sidebar on the right is where the detail lives. This
   replaces I4's card.
10. **I8 · The sidebar as the inbox, as a setting** (Morgan, 2026-12-24). The Inbox stays as it is. A setting, off
   by default, makes the sidebar itself work like an inbox-style sidebar: threads show up there when they need the
   user or finished unseen, and fold away while they work.

## Follow-up: opened again after Quit › Wait (2026-12-24, an agent's decision)

- **The app waits, and says so.** There's one engine at a time, so a window opened while the last session's engine
  still works says "Finishing the last session's work…" with how many agents or commands are at work, as that engine
  reports it. It goes on by itself when they're done. It used to give up after a minute; now it waits for as long as
  that engine answers.
- **An engine that doesn't answer** is said to be just that, with what to do: retry, or restart the computer. The app
  never ends a process it didn't start.
- **Closing the window just closes it.** The user has already told that engine to finish, so nothing is asked again
  and nothing is stopped. The next window waits again if it has to.
- **Stop them** (added the same day): the banner can end that work, or an agent that asked for something after Quit ›
  Wait would hold the app up until the engine's own limit of an hour. It asks once, then sends that engine what Quit's
  own Stop does. The engine stops its agents, keeps their work so far and exits, and the app goes on. It's never
  killed: if it can't be reached, the dialog says that nothing was stopped.
- **When a question or approval waits**, the banner says so first, in the accent's colour, with a stronger button.
- **Not added:** answering those questions from the waiting window.
11. **I9 · The welcome waits for a click** (Morgan, 2026-12-24). When the app first opens, the welcome scene waits and
   says "Click anywhere to start". Moving the cursor stirs the surface like dragging a stick through a pond. A click
   hits the water where the user clicked, like a drop; its ripples spread outward until they're gone, and then the flower is
   sketched and onboarding begins. The click is also the gesture the soundtrack needs to play (PLATFORM-098).
   - As built: a wave simulation in the scene's own WebGL2, no dependency; 3.8 s from the click to the bare sheet, with a
     recorded water drop on the press (Morgan preferred real water to the synthesized sound). The cursor's wake bends the prompt and the first ring washes it away. Enter and Space work too, and
     Reduced motion gets still water and a short fade (design/system/motion.md).
   - At first a drop fell for 0.3 s before it hit. Morgan, the same day: "it should act like it hit the water right as
     I click instead of me having to wait". So the press itself is the impact, and everything after it is 0.3 s sooner.
