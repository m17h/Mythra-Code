// Anonymous usage counts (decisions/0023). `usage_install` is one row: the random install ID, since when
// turns count (null where 2.0.0 had sharing turned off, until the next pass), and the day sending was last tried. `usage_days` are the UTC
// days the app was used. How many turns ran is read from `turns` when a day is sent.
export const V24_USAGE_COUNTS = `
CREATE TABLE usage_install (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  install_id TEXT NOT NULL,
  since TEXT,
  tried_day TEXT
) STRICT;
CREATE TABLE usage_days (
  day TEXT PRIMARY KEY,
  version TEXT NOT NULL,
  sent INTEGER NOT NULL DEFAULT 0 CHECK (sent IN (0, 1))
) STRICT;
CREATE INDEX turns_started ON turns (started_at);
`;
