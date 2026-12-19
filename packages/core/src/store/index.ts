// The engine's persistence layer (M1.1): DB worker, migrations, command transactions, blobs.
export {
  BlobStore,
  blobRef,
  blobRefCount,
  blobUnref,
  type GcResult,
  gcBlobs,
  type StoredBlob,
} from "./blobs.ts";
export {
  CommandIdReused,
  GuardFailed,
  MigrationFailed,
  SchemaTooNew,
  StorageUnavailable,
  StoreClosed,
  type StoreError,
} from "./errors.ts";
export {
  canonicalJson,
  commandPayloadHash,
  formatWatermark,
  parseWatermark,
  sha256Hex,
} from "./hash.ts";
export type { Row, SqlParams, SqlValue, Write } from "./messages.ts";
export { listBackups, type Migration, type MigrationReport } from "./migrate.ts";
export { MIGRATIONS } from "./schema/index.ts";
export {
  type CellValue,
  deleteRows,
  encodeValue,
  insertRow,
  type RowInput,
  updateRows,
  upsertRow,
} from "./sql.ts";
export {
  type CommandInput,
  openStore,
  type PublishedChange,
  type ReadCursor,
  Store,
  type StoreOptions,
  type TransactionInput,
  type TransactionResult,
} from "./store.ts";
