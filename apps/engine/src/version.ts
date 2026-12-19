// The engine's identity. The desktop packaging script bundles the engine with esbuild and defines
// these from `apps/desktop/src-tauri/tauri.conf.json`, so the shell and its engine always agree on
// the version (lifecycle.md B2/B3). Run from source, the engine is a dev build.
declare const __MYTHRA_ENGINE_VERSION__: string | undefined;
declare const __MYTHRA_DEV_BUILD__: boolean | undefined;

/** True when running from the esbuild bundle that ships with the desktop app. */
export const BUNDLED = typeof __MYTHRA_ENGINE_VERSION__ === "string";

export const ENGINE_VERSION: string = BUNDLED ? (__MYTHRA_ENGINE_VERSION__ as string) : "0.0.0-dev";

/** Dev builds also accept the Vite dev server's Origin (protocol.md §1.1). */
export const DEV_BUILD: boolean =
  typeof __MYTHRA_DEV_BUILD__ === "boolean" ? __MYTHRA_DEV_BUILD__ : !BUNDLED;
