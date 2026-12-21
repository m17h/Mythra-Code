// @ file mentions (decisions/0010, PLAN M3.29): the files a message can point the agent at, found by
// `files.search` in the folder the thread works in.
import { z } from "zod";

export const FILE_SEARCH_LIMITS = {
  /** Most results one `files.search` returns; the default is `defaultResults`. */
  results: 100,
  defaultResults: 50,
  /** Longest query. */
  queryChars: 256,
};

/**
 * One file, by its path relative to the folder the thread works in: `/`-separated, never absolute
 * and never with a `..` segment. Its real path, every link and junction resolved, was inside that
 * folder when the engine answered.
 */
export const FileMatch = z.object({ path: z.string().min(1) });
export type FileMatch = z.infer<typeof FileMatch>;

export const FileSearchResult = z.object({
  /** Best match first. With an empty query: the folder's top-level files first, then by name. */
  files: z.array(FileMatch),
  /** The folder holds more files than the engine reads; files past the cap aren't searched. */
  truncated: z.boolean(),
});
export type FileSearchResult = z.infer<typeof FileSearchResult>;
