// Schema v6: chats without a project (decisions/0010, PLAN M3.27). The engine keeps one project of
// its own per host that holds every chat; `builtin` marks it, and the unique index keeps it to one.
// Purely additive: no table is rebuilt. Conventions: v1-projects.ts.
export const V6_CHATS = `
ALTER TABLE projects ADD COLUMN builtin TEXT CHECK (builtin IS NULL OR builtin IN ('chats'));
CREATE UNIQUE INDEX projects_builtin ON projects (host_id, builtin) WHERE builtin IS NOT NULL;
`;
