# 0005: Engine feature wiring choices

- Status: accepted (settled by the engine feature-ports item; open for Morgan to overrule)
- Date: 2026-12-19
- Context: wiring Run, terminal, voice, usage and spending limits, Agent Relay and the project agent
  config (decisions/0004) into the engine through `apps/engine/src/features`.

## Decisions

- **`Project.defaultProvider` / `defaultModel` are the base of the personal layer's `roles.main`.**
  Both fields already exist on the wire (`project.update`) and are stored per user in the engine
  database, which is exactly what the personal layer is. The engine lays them under the stored
  personal override before `resolveAgentConfig`, so an explicit `roles.main` in the override wins and
  the resolved config reports them with origin `personal`. Retiring them waits for the next protocol
  major; until then the UI should edit `roles.main` through `projectConfig.setPersonal` and leave the
  two fields alone.
- **What the engine injects into a session is resolved again at every session open, never cached.**
  The Relay feature builds "What this agent sees" from the folders as they are now, and the session
  key includes a digest of the injected text, so a skill or global instruction file that Relay changed
  reaches the next turn: the provider session is reopened (resumed) with the new context. The Relay
  watcher only keeps the `relay` topic's status current.
- **A disabled skill (`skills.disabled`) is left out of the injected skills index and named in one
  injected line telling the agent not to use it,** because a provider still finds a disabled skill in a
  folder it scans by itself (decisions/0004). `relay.preview` shows it as `hidden`.
- **Process output goes through the store's change log in 50 ms batches** (`output` ops routed to
  `output:<id>`), so output deltas carry watermarks like every other change and a resubscribe never
  loses or repeats bytes. The bytes themselves live in the Run spill file or the terminal's scrollback;
  the change log holds only the batches.
- **Spending holds also cover a new thread's first message.** `thread.create` with a message on an
  `apiKey` binding over a `reached` budget creates a held queue entry (Q1b) and returns
  `turnId: null`, the same as `turn.send`; otherwise a new thread would be a way around the limit.

## Rules out

- Caching the injected context between turns and invalidating it from the Relay watcher (a missed
  file event would leave a stale context in every later turn).
- Writing `Project.defaultProvider` / `defaultModel` from the agent config screens.
