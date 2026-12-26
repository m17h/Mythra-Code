// The engine's migrations, in order. Never edit or renumber a shipped migration; append a new one.
// Worker-loadable: relative imports only.
import type { Migration } from "../migrate.ts";
import { V1_ENGINE } from "./v1-engine.ts";
import { V1_PROJECTS } from "./v1-projects.ts";
import { V1_THREADS } from "./v1-threads.ts";
import { V2_AGENT_CONFIG } from "./v2-agent-config.ts";
import { V3_FOLLOW_UPS } from "./v3-follow-ups.ts";
import { V4_CHILD_REQUESTS } from "./v4-child-requests.ts";
import { V5_VISUALS } from "./v5-visuals.ts";
import { V6_CHATS } from "./v6-chats.ts";
import { V7_UNDO } from "./v7-undo.ts";
import { V8_LEASE_MEMBERS } from "./v8-lease-members.ts";
import { V9_IMPORTS } from "./v9-imports.ts";
import { V10_DROP_IMPORTS } from "./v10-drop-imports.ts";
import { V11_USAGE_HISTORY } from "./v11-usage-history.ts";
import { V12_LIMITS_AND_BILLING } from "./v12-limits-and-billing.ts";
import { V13_ACCOUNTS } from "./v13-accounts.ts";
import { V14_CRITERIA } from "./v14-criteria.ts";
import { V15_FINDINGS } from "./v15-findings.ts";
import { V16_REVIEWS } from "./v16-reviews.ts";
import { V17_PACKED_HISTORY } from "./v17-packed-history.ts";
import { V18_MESSAGE_SEARCH } from "./v18-message-search.ts";
import { V19_MERGES } from "./v19-merges.ts";
import { V20_OPERATIONS } from "./v20-operations.ts";
import { V21_ATTENTION } from "./v21-attention.ts";
import { V22_SLOT_WAITS } from "./v22-slot-waits.ts";
import { V23_AGENT_SENDS } from "./v23-agent-sends.ts";
import { V24_USAGE_COUNTS } from "./v24-usage-counts.ts";

export const MIGRATIONS: readonly Migration[] = [
  { version: 1, name: "schema_v1", sql: V1_PROJECTS + V1_THREADS + V1_ENGINE },
  { version: 2, name: "agent_config", sql: V2_AGENT_CONFIG },
  { version: 3, name: "follow_ups", sql: V3_FOLLOW_UPS },
  { version: 4, name: "child_requests", sql: V4_CHILD_REQUESTS },
  { version: 5, name: "visuals", sql: V5_VISUALS },
  { version: 6, name: "chats", sql: V6_CHATS },
  { version: 7, name: "undo", sql: V7_UNDO },
  { version: 8, name: "lease_members", sql: V8_LEASE_MEMBERS },
  { version: 9, name: "imports", sql: V9_IMPORTS },
  { version: 10, name: "drop_imports", sql: V10_DROP_IMPORTS },
  { version: 11, name: "usage_history", sql: V11_USAGE_HISTORY },
  { version: 12, name: "limits_and_billing", sql: V12_LIMITS_AND_BILLING },
  { version: 13, name: "accounts", sql: V13_ACCOUNTS },
  { version: 14, name: "criteria", sql: V14_CRITERIA },
  { version: 15, name: "findings", sql: V15_FINDINGS },
  { version: 16, name: "reviews", sql: V16_REVIEWS },
  { version: 17, name: "packed_history", sql: V17_PACKED_HISTORY },
  { version: 18, name: "message_search", sql: V18_MESSAGE_SEARCH },
  { version: 19, name: "merges", sql: V19_MERGES },
  { version: 20, name: "operations", sql: V20_OPERATIONS },
  { version: 21, name: "attention", sql: V21_ATTENTION },
  { version: 22, name: "slot_waits", sql: V22_SLOT_WAITS },
  { version: 23, name: "agent_sends", sql: V23_AGENT_SENDS },
  { version: 24, name: "usage_counts", sql: V24_USAGE_COUNTS },
];
