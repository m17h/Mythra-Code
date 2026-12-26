-- One row per install and UTC day, and one per model it used that day (decisions/0023). Never an address,
-- a header or a time of arrival.
CREATE TABLE reports (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  version TEXT NOT NULL,
  channel TEXT NOT NULL,
  os TEXT NOT NULL,
  os_version INTEGER NOT NULL,
  arch TEXT NOT NULL,
  PRIMARY KEY (install_id, day)
) STRICT, WITHOUT ROWID;
CREATE INDEX reports_day ON reports (day);

CREATE TABLE report_turns (
  install_id TEXT NOT NULL,
  day TEXT NOT NULL,
  provider TEXT NOT NULL,
  model TEXT NOT NULL,
  turns INTEGER NOT NULL,
  PRIMARY KEY (install_id, day, provider, model)
) STRICT, WITHOUT ROWID;
CREATE INDEX report_turns_day ON report_turns (day);
