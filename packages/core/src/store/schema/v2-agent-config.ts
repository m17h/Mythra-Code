// Schema v2: the engine-side layers of per-project agent configuration (decisions/0004). The shared
// layer lives in the project's `.mythra/project.json`; the personal override and user presets live
// here, so a `git add .` can never share them. Conventions: v1-projects.ts.
export const V2_AGENT_CONFIG = `
-- One personal override per project: an AgentSettingsLayer. rev is a compare-and-set counter.
CREATE TABLE personal_agent_config (
  project_id TEXT PRIMARY KEY REFERENCES projects (id) DEFERRABLE INITIALLY DEFERRED,
  rev INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;

-- User presets (AgentPreset with builtin = false). Built-in presets live in code.
CREATE TABLE agent_presets (
  id TEXT PRIMARY KEY,
  rev INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  doc TEXT NOT NULL CHECK (json_valid(doc))
) STRICT;
`;
