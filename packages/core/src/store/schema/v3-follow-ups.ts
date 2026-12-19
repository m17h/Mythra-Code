// Schema v3: launched threads and follow-ups (followups.md §3, PLAN M3.19). A launched thread is an
// ordinary top-level thread; `thread_launches` only links it to the thread that launched it. A
// follow-up is owned by the launching thread and is delivered through `parent_wakes`, so the
// one-open-wake rule covers child results and follow-ups together. Conventions: v1-projects.ts.
export const V3_FOLLOW_UPS = `
CREATE TABLE thread_launches (
  id TEXT PRIMARY KEY,
  command_id TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  launcher_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  launcher_turn_id TEXT NOT NULL REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT NOT NULL UNIQUE REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  chain INTEGER NOT NULL CHECK (chain >= 1),
  follow_up_id TEXT REFERENCES follow_ups (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL
) STRICT;
CREATE INDEX thread_launches_launcher ON thread_launches (launcher_thread_id, created_at);
CREATE INDEX thread_launches_turn ON thread_launches (launcher_turn_id);

CREATE TABLE follow_ups (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  command_id TEXT NOT NULL UNIQUE,
  digest TEXT NOT NULL,
  project_id TEXT NOT NULL REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  owner_thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  owner_turn_id TEXT NOT NULL REFERENCES turns (id) DEFERRABLE INITIALLY DEFERRED,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  launch_id TEXT REFERENCES thread_launches (id) DEFERRABLE INITIALLY DEFERRED,
  condition TEXT NOT NULL CHECK (condition IN ('finished', 'after_delay', 'checks_passed')),
  after_turn_seq INTEGER CHECK (after_turn_seq IS NULL OR after_turn_seq >= 1),
  due_at TEXT,
  note TEXT CHECK (note IS NULL OR length(note) <= 2000),
  status TEXT NOT NULL CHECK (status IN ('waiting', 'fired', 'done', 'cancelled')),
  cancelled_by TEXT CHECK (cancelled_by IN ('agent', 'user')),
  fired_at TEXT,
  fired_late INTEGER NOT NULL DEFAULT 0 CHECK (fired_late IN (0, 1)),
  outcome_json TEXT CHECK (outcome_json IS NULL OR json_valid(outcome_json)),
  delivery TEXT NOT NULL DEFAULT 'none'
    CHECK (delivery IN ('none', 'pending', 'claimed', 'delivered', 'disposed')),
  wake_id TEXT REFERENCES parent_wakes (id) DEFERRABLE INITIALLY DEFERRED,
  created_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK ((condition = 'after_delay') = (due_at IS NOT NULL)),
  CHECK ((condition = 'finished') = (after_turn_seq IS NOT NULL)),
  CHECK ((status = 'waiting') = (fired_at IS NULL) OR status = 'cancelled'),
  CHECK ((status = 'cancelled') = (cancelled_by IS NOT NULL))
) STRICT;
CREATE INDEX follow_ups_owner ON follow_ups (owner_thread_id, status);
CREATE INDEX follow_ups_thread ON follow_ups (thread_id, status);
CREATE INDEX follow_ups_due ON follow_ups (due_at) WHERE status = 'waiting';

-- A wake now carries child tasks and follow-ups (either list may be empty, never both).
ALTER TABLE parent_wakes ADD COLUMN follow_up_ids TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(follow_up_ids));
`;
