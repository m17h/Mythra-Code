// Engine, providers, settings (protocol.md §5.2).
import { z } from "zod";
import { HostId } from "../ids.ts";
import { AccessLevel, Billing, Count, ProviderId, Rev } from "../primitives.ts";

export const EngineState = z.enum(["ready", "draining", "stopping"]);

export const EngineStatus = z.object({
  hostId: HostId,
  hostName: z.string(),
  version: z.string(),
  instanceId: z.string(),
  protocol: z.int(),
  state: EngineState,
  background: z.boolean(),
  dispatch: z.enum(["open", "draining", "diskFull"]),
  disk: z.object({
    dataBytes: Count,
    worktreeBytes: Count,
    snapshotRefBytes: Count.optional(),
    freeBytes: Count,
  }),
  clients: Count,
  activeTurns: Count,
  activeRunSessions: Count,
});
export type EngineStatus = z.infer<typeof EngineStatus>;

export const AuthSource = z.object({
  billing: Billing,
  label: z.string(),
  fingerprint: z.string(),
});
export type AuthSource = z.infer<typeof AuthSource>;

export const PermissionMode = z.object({ id: z.string(), label: z.string(), level: AccessLevel });
export type PermissionMode = z.infer<typeof PermissionMode>;

export const Capabilities = z.object({
  steer: z.boolean(),
  interrupt: z.boolean(),
  resume: z.boolean(),
  approvals: z.boolean(),
  questions: z.boolean(),
  images: z.boolean(),
  permissionModes: z.array(PermissionMode),
  efforts: z.array(z.string()).nullable(),
  mythraTools: z.boolean(),
  nativeSubagents: z.boolean(),
  skills: z.enum(["native", "injected", "none"]),
});
export type Capabilities = z.infer<typeof Capabilities>;

export const ProviderInfo = z.object({
  id: ProviderId,
  status: z.enum(["ready", "notInstalled", "tooOld", "signedOut", "billingAmbiguous", "error"]),
  version: z.string().optional(),
  minVersion: z.string(),
  binaryPath: z.string().optional(),
  auth: AuthSource,
  isolated: z.boolean(),
  capabilities: Capabilities,
  error: z.string().optional(),
});
export type ProviderInfo = z.infer<typeof ProviderInfo>;

export const ModelInfo = z.object({
  id: z.string(),
  provider: ProviderId,
  label: z.string(),
  efforts: z.array(z.string()).optional(),
  default: z.boolean().optional(),
  contextWindow: Count.optional(),
  pricingKey: z.string().optional(),
});
export type ModelInfo = z.infer<typeof ModelInfo>;

const ProviderSettings = z.object({
  isolated: z.boolean(),
  defaultModel: z.string().optional(),
  defaultEffort: z.string().optional(),
  defaultPermissionMode: z.string().optional(),
});

const VoiceProvider = z.enum(["openai", "openrouter"]);
export const VoiceProviderId = VoiceProvider;

const settingsShape = {
  providers: z.partialRecord(ProviderId, ProviderSettings),
  engine: z.object({ keepRunningInBackground: z.boolean(), idleExitMinutes: z.literal(10) }),
  editor: z.object({ command: z.string().optional() }),
  terminal: z.object({ shell: z.string().optional() }),
  voice: z.object({
    provider: VoiceProvider.optional(),
    model: z.string().optional(),
    pushToTalkKey: z.string().optional(),
  }),
  relay: z.object({ hintDismissed: z.boolean() }),
  worktrees: z.object({ root: z.string(), diskBudgetBytes: Count.optional() }),
  /** [M6] */
  remote: z.object({ hosts: z.array(z.string()), origins: z.array(z.string()) }),
  /** Native notifications from the desktop shell (M2.12). Absent (older stored settings) = on. */
  notifications: z.object({ enabled: z.boolean() }).optional(),
};

export const Settings = z.object({ rev: Rev, ...settingsShape });
export type Settings = z.infer<typeof Settings>;

/** `DeepPartial<Omit<Settings, "rev">>`, written out so every level is partial. */
export const SettingsPatch = z
  .object({
    providers: z.partialRecord(ProviderId, ProviderSettings.partial()),
    engine: settingsShape.engine.partial(),
    editor: settingsShape.editor.partial(),
    terminal: settingsShape.terminal.partial(),
    voice: settingsShape.voice.partial(),
    relay: settingsShape.relay.partial(),
    worktrees: settingsShape.worktrees.partial(),
    remote: settingsShape.remote.partial(),
    notifications: z.object({ enabled: z.boolean() }).partial(),
  })
  .partial();
export type SettingsPatch = z.infer<typeof SettingsPatch>;
