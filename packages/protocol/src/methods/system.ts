// Commands: Run sessions, terminal, voice, limits, settings, providers, relay, engine and host
// actions; plus the two stream commands (protocol.md §4.3).
import { z } from "zod";
import {
  BudgetInput,
  FILE_LOCATE_LIMITS,
  SettingsPatch,
  VoiceProviderId,
} from "../entities/index.ts";
import {
  CheckoutId,
  OutputId,
  ProjectId,
  RunCommandId,
  RunSessionId,
  TerminalId,
  ThreadId,
} from "../ids.ts";
import { Empty, ProviderId } from "../primitives.ts";
import { base64Max, command, MiB, none, opt, req, stream } from "./define.ts";

const Dimension = z.int().min(1).max(10_000);

export const systemCommands = {
  "runSession.start": command(
    "host",
    none,
    /** The project's default command unless `commandId` names another. */
    z.object({ threadId: ThreadId, commandId: RunCommandId.optional() }),
    z.object({ runSessionId: RunSessionId, outputId: OutputId }),
  ),
  "runSession.stop": command(
    "stop",
    opt("runSession"),
    z.object({ runSessionId: RunSessionId }),
    Empty,
  ),
  "runSession.restart": command(
    "host",
    req("runSession"),
    /** Starts the command the session ran, or `commandId` in its place. */
    z.object({ runSessionId: RunSessionId, commandId: RunCommandId.optional() }),
    z.object({ runSessionId: RunSessionId, outputId: OutputId }),
  ),

  "terminal.open": command(
    "host",
    none,
    z.object({ threadId: ThreadId, cols: Dimension, rows: Dimension }),
    z.object({ terminalId: TerminalId, outputId: OutputId }),
  ),
  "terminal.close": command("host", none, z.object({ terminalId: TerminalId }), Empty),

  "voice.transcribe": command(
    "send",
    none,
    z.object({
      audioBase64: base64Max(6 * MiB),
      mime: z.enum(["audio/webm", "audio/ogg", "audio/wav", "audio/mp4"]),
      durationMs: z.int().positive(),
      language: z.string().optional(),
    }),
    z.object({ text: z.string() }),
  ),
  "voice.setKey": command(
    "host",
    none,
    z.object({ provider: VoiceProviderId, key: z.string().min(1) }),
    Empty,
  ),
  "voice.clearKey": command("host", none, Empty, Empty),

  "limits.set": command(
    "host",
    req("settings"),
    z.object({ budgets: z.array(BudgetInput) }),
    Empty,
  ),

  "settings.update": command("host", req("settings"), z.object({ patch: SettingsPatch }), Empty),
  "providers.refresh": command("host", none, z.object({ provider: ProviderId.optional() }), Empty),
  /**
   * Saves the API key of a provider whose `ProviderInfo.apiKey` is set, in the OS keychain, then
   * re-detects it. The key is never echoed, logged or put in an event.
   */
  "providers.setKey": command(
    "host",
    none,
    z.object({ provider: ProviderId, key: z.string().min(1) }),
    Empty,
  ),
  "providers.clearKey": command("host", none, z.object({ provider: ProviderId }), Empty),
  /**
   * Asks each ready provider whose `capabilities.credits` is true for the credits left on its key,
   * now (M3.34). The answers arrive as `providerCredits` on the usage topic; the reply waits for none.
   */
  "usage.refreshCredits": command("host", none, Empty, Empty),
  /**
   * Reads the plan limits of each signed-in provider whose last read is a minute old or more, now
   * (M3.37): the Usage page and Settings send it when they open. The answers arrive as
   * `providerLimit` on the usage topic; the reply waits for none.
   */
  "usage.refreshLimits": command("host", none, Empty, Empty),
  "relay.syncNow": command(
    "host",
    none,
    Empty,
    z.object({ exitCode: z.int(), report: z.string() }),
  ),
  "relay.dismissHint": command("host", opt("settings"), Empty, Empty),
  "engine.drain": command("host", none, z.object({ mode: z.enum(["wait", "stop"]) }), Empty),
  "engine.setBackground": command(
    "host",
    opt("settings"),
    z.object({ enabled: z.boolean() }),
    Empty,
  ),

  // Host actions: local principal only (scope `host` is never granted to a device).
  "host.openUrl": command("host", none, z.object({ url: z.url({ protocol: /^https?$/ }) }), Empty),
  /**
   * Opens a file or folder in the user's editor (else the OS default app). Its real path, links
   * and junctions resolved, must lie inside a known project or checkout; a relative `path`
   * resolves against `checkoutId`.
   */
  "host.openInEditor": command(
    "host",
    none,
    z.object({
      path: z.string().min(1),
      line: z.int().positive().optional(),
      column: z.int().positive().optional(),
      checkoutId: CheckoutId.optional(),
    }),
    Empty,
  ),
  /**
   * Shows a file in its folder, selected, in File Explorer or Finder, or opens a folder there. Never
   * opens or runs a file. With `threadId`, a path in that thread's checkout or project folder
   * (`files.locate`'s rules); with `projectId`, the project's folder.
   */
  "host.reveal": command(
    "host",
    none,
    z.union([
      z.object({
        threadId: ThreadId,
        path: z.string().min(1).max(FILE_LOCATE_LIMITS.pathChars),
      }),
      z.object({ projectId: ProjectId }),
    ]),
    Empty,
  ),
  /** Launches the user's own terminal app. */
  "host.openTerminal": command("host", none, z.object({ checkoutId: CheckoutId }), Empty),
} as const;

/** No cmd envelope, no receipt, no revision; ordered per connection. */
export const streamCommands = {
  "terminal.input": stream("host", z.object({ terminalId: TerminalId, data: z.string() })),
  "terminal.resize": stream(
    "host",
    z.object({ terminalId: TerminalId, cols: Dimension, rows: Dimension }),
  ),
} as const;
