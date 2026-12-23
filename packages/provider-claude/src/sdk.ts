// The Agent SDK is 1 MB of code, two fifths of the engine's bundle. This file is loaded with
// `import()` when Claude is first used (its first probe, or a session), so the engine opens its port
// without waiting for it. Anywhere else, import only types from the package, or it's back in the
// engine's start.
export { query } from "@anthropic-ai/claude-agent-sdk";
