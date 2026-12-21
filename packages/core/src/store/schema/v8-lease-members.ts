// Schema v8: a turn group's members are stored with its lease (lifecycle.md §6, PLAN M3.31). The
// group is a thread's turns plus its `shared` sub-agents' turns; `members` only counted them, so the
// engine could rebuild the ids of the turn ending and nothing else, and the lease read free once the
// parent's own turn ended while a sub-agent still wrote there. `member_ids` is the JSON array of the
// member turn ids, `[]` for any other writer (a check run or Git op is its one holder, `writer_ref`).
// Purely additive. A lease held when this runs keeps `[]`: recovery (§10.4) frees or quarantines
// every held lease before the engine is ready, so no such row is ever read as a group.
// Conventions: v1-projects.ts.
export const V8_LEASE_MEMBERS = `
ALTER TABLE checkout_leases ADD COLUMN member_ids TEXT NOT NULL DEFAULT '[]'
  CHECK (json_valid(member_ids) AND json_type(member_ids) = 'array');
`;
