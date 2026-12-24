// What each `mythra_thread_send` did, written in the transaction that did it (delegation/sends.ts), so a
// retried `clientRequestId` gets the first call's answer and sends nothing. `run_id` is a turn, or the
// queue entry of a queued message. `steer_read` is null until the provider's answer is known.
export const V23_AGENT_SENDS = `
CREATE TABLE agent_sends (
  command_id TEXT PRIMARY KEY,
  digest TEXT NOT NULL,
  caller_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  delivery TEXT NOT NULL CHECK (delivery IN ('started', 'queued', 'steered')),
  run_id TEXT NOT NULL,
  task_id TEXT REFERENCES delegated_tasks (id) DEFERRABLE INITIALLY DEFERRED,
  steer_read INTEGER CHECK (steer_read IN (0, 1)),
  created_at TEXT NOT NULL
) STRICT;
`;
