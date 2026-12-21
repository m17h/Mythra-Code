// Schema v9: the 1.x import (PLAN M7.1). Each thread an import makes records where it came from
// (`importedFrom` in its doc), and the importer looks that up before every thread it brings in:
// to never import one twice, and through `removedBefore` (protocol.md §5.3b) to never bring back
// one the user removed. This index keeps those lookups from reading every thread's document.
export const V9_IMPORTS = `
CREATE INDEX threads_imported_from ON threads (json_extract(doc, '$.importedFrom'));
`;
