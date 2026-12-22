// Schema v14 (PLAN M4.1): every version of a done criterion, and every verdict on it.
// - `criterion_versions` is what a criterion said at each version; `criteria` has the current one.
// - `criterion_evaluations` has one row per verdict (lifecycle.md §9.4). A row is written once and
//   never deleted (I-K7); a take-back adds `revokedAt` to its `doc`, which is the protocol entity
//   without `freshness`: that's computed whenever it's served. `evidence_id` is the check run or the
//   report item a verdict came from, and gives at most one verdict per version. It has no foreign
//   key, because `checks.remove` deletes a check's runs while the verdicts stay.
export const V14_CRITERIA = `
CREATE TABLE criterion_versions (
  criterion_id TEXT NOT NULL REFERENCES criteria (id) DEFERRABLE INITIALLY DEFERRED,
  version INTEGER NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc)),
  PRIMARY KEY (criterion_id, version)
) STRICT, WITHOUT ROWID;

CREATE TABLE criterion_evaluations (
  id TEXT PRIMARY KEY,
  criterion_id TEXT NOT NULL REFERENCES criteria (id) DEFERRABLE INITIALLY DEFERRED,
  criterion_version INTEGER NOT NULL,
  thread_id TEXT NOT NULL REFERENCES threads (id) DEFERRABLE INITIALLY DEFERRED,
  evidence_id TEXT,
  at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
CREATE INDEX criterion_evaluations_thread ON criterion_evaluations (thread_id, criterion_id, at);
CREATE INDEX criterion_evaluations_criterion ON criterion_evaluations (criterion_id, at);
CREATE UNIQUE INDEX criterion_evaluations_evidence
  ON criterion_evaluations (criterion_id, criterion_version, evidence_id)
  WHERE evidence_id IS NOT NULL;
`;
