import { wiredPackages } from "./index.ts";

// Placeholder entry point. Runs directly on Node 22.18+ / 24 via built-in type stripping.
console.log(`mythra-engine placeholder: ${wiredPackages().length} packages wired`);
