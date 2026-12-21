// Schema v10: the 1.x import is gone (decisions/0011, PLAN M3.33). v9 stays in the list, so a
// database the import ran on (the Alpha 1 beta) is never ahead of the code; this removes what only
// the import used: the `importedFrom` key it wrote into project and thread documents (a doc holds
// its entity as the protocol schema shapes it, and that field is gone), v9's index on it, and the
// `imports` and `import_map` tables from v1. The projects, threads and history it brought in stay:
// they're the user's now, and bulk cleanup removes them like any other.
export const V10_DROP_IMPORTS = `
UPDATE projects SET doc = json_remove(doc, '$.importedFrom')
  WHERE json_extract(doc, '$.importedFrom') IS NOT NULL;
UPDATE threads SET doc = json_remove(doc, '$.importedFrom')
  WHERE json_extract(doc, '$.importedFrom') IS NOT NULL;
DROP INDEX IF EXISTS threads_imported_from;
DROP TABLE IF EXISTS import_map;
DROP TABLE IF EXISTS imports;
`;
