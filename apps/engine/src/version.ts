// The engine's identity. The desktop packaging script bundles the engine with esbuild and defines
// these from the shell's own Tauri config, so the shell and its engine always agree on the version
// (lifecycle.md B2/B3) and the identity. Run from source, the engine is a dev build.
declare const __MYTHRA_ENGINE_VERSION__: string | undefined;
declare const __MYTHRA_APP_ID__: string | undefined;
declare const __MYTHRA_DEV_BUILD__: boolean | undefined;

/** True when running from the esbuild bundle that ships with the desktop app. */
export const BUNDLED = typeof __MYTHRA_ENGINE_VERSION__ === "string";

export const ENGINE_VERSION: string = BUNDLED ? (__MYTHRA_ENGINE_VERSION__ as string) : "0.0.0-dev";

/** The bundle identifier of the app this engine ships in: dev, beta, staging or release. */
export const APP_ID: string = BUNDLED ? (__MYTHRA_APP_ID__ as string) : "com.mythra.code.dev";

/** Dev builds also accept the Vite dev server's Origin (protocol.md §1.1). */
export const DEV_BUILD: boolean =
  typeof __MYTHRA_DEV_BUILD__ === "boolean" ? __MYTHRA_DEV_BUILD__ : !BUNDLED;
