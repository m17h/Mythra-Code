// Read-only importer for Mythra Code 1.x data (PLAN.md §4, M7.1): finds 1.x's database, copies it
// with SQLite's backup API, and reads its projects, chats, threads and transcripts from the copy.
// Writing them into Mythra's store is the engine's job (core's `import/`).
export const packageName = "@mythra/import-v1";

export type * from "./model.ts";
export { defaultV1Dir, folderKey, V1_DB_NAME, v1ChatsPath, v1DbPath } from "./paths.ts";
export { type OpenV1ReaderOptions, openV1Reader, type V1Reader } from "./reader.ts";
export {
  removeCopy,
  type SnapshotOptions,
  snapshotV1,
  V1SourceError,
  type V1SourceProblem,
} from "./snapshot.ts";
