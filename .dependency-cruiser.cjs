// Package boundaries from PLAN.md section 6. Workspace imports resolve through the pnpm
// symlinks to real paths (apps/<name>/..., packages/<name>/...), so rules match on those.
/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "web-imports-only-client-and-protocol",
      comment: "apps/web may import only @mythra/client and @mythra/protocol from the workspace.",
      severity: "error",
      from: { path: "^apps/web/" },
      to: { path: "^(apps/(?!web/)|packages/(?!client/|protocol/))" },
    },
    {
      name: "web-no-node-builtins",
      comment: "apps/web runs in a webview and the phone browser; Node built-ins never work there.",
      severity: "error",
      from: { path: "^apps/web/src/" },
      to: { dependencyTypes: ["core"] },
    },
    {
      name: "core-never-imports-a-provider",
      comment: "Core may use the adapter interface (provider-kit), never a concrete adapter.",
      severity: "error",
      from: { path: "^packages/core/" },
      to: { path: "^packages/provider-(?!kit/)" },
    },
    {
      name: "providers-import-only-kit-and-protocol",
      comment: "Provider adapters import only @mythra/provider-kit and @mythra/protocol.",
      severity: "error",
      from: { path: "^packages/(provider-(?!kit/)[^/]+)/" },
      to: { path: "^(apps/|packages/(?!provider-kit/|protocol/))", pathNot: "^packages/$1/" },
    },
    {
      name: "provider-kit-imports-only-protocol",
      comment: "The adapter contract can't depend on the engine's internals or on an adapter.",
      severity: "error",
      from: { path: "^packages/provider-kit/" },
      to: { path: "^(apps/|packages/(?!provider-kit/|protocol/))" },
    },
    {
      name: "voice-imports-only-protocol",
      comment: "Voice holds the one stored secret; it stays a leaf next to protocol.",
      severity: "error",
      from: { path: "^packages/voice/" },
      to: { path: "^(apps/|packages/(?!voice/|protocol/))" },
    },
    {
      name: "usage-imports-only-protocol",
      severity: "error",
      from: { path: "^packages/usage/" },
      to: { path: "^(apps/|packages/(?!usage/|protocol/))" },
    },
    {
      name: "only-core-and-engine-import-voice-and-usage",
      severity: "error",
      from: { pathNot: "^(packages/(core|voice|usage)/|apps/engine/)" },
      to: { path: "^packages/(voice|usage)/" },
    },
    {
      name: "plans-is-a-leaf",
      comment: "The plan parser is pure text in, items out; reading, linking and ticks are core's.",
      severity: "error",
      from: { path: "^packages/plans/" },
      to: { path: "^(apps/|packages/(?!plans/))" },
    },
    {
      name: "packages-never-import-apps",
      comment:
        "Covers 'git, relay and plans don't import the engine', and the same for every package.",
      severity: "error",
      from: { path: "^packages/" },
      to: { path: "^apps/" },
    },
    {
      name: "exec-imports-only-git-and-protocol",
      comment: "Run, terminal and checks are a library: no engine (core) and no provider imports.",
      severity: "error",
      from: { path: "^packages/exec/" },
      to: { path: "^(apps/|packages/(?!exec/|git/|protocol/))" },
    },
    {
      name: "project-config-imports-only-protocol-and-relay",
      comment:
        "Instructions and agent config are a library the engine calls: no engine (core), git or providers.",
      severity: "error",
      from: { path: "^packages/project-config/" },
      to: { path: "^(apps/|packages/(?!project-config/|protocol/|relay/))" },
    },
    {
      name: "client-imports-only-protocol",
      comment:
        "The client runs in the browser next to apps/web; it talks to the engine over the wire.",
      severity: "error",
      from: { path: "^packages/client/" },
      to: { path: "^packages/(?!client/|protocol/)" },
    },
    {
      name: "protocol-is-a-leaf",
      comment: "Everything depends on protocol, so protocol depends on no workspace package.",
      severity: "error",
      from: { path: "^packages/protocol/" },
      to: { path: "^(apps/|packages/(?!protocol/))" },
    },
    {
      name: "services-import-only-protocol",
      comment:
        "A service runs on a server of its own and shares only the wire contract with the app.",
      severity: "error",
      from: { path: "^services/([^/]+)/" },
      to: { path: "^(apps|packages|services)/", pathNot: "^(packages/protocol/|services/$1/)" },
    },
    {
      name: "nothing-imports-a-service",
      severity: "error",
      from: { path: "^(apps|packages)/" },
      to: { path: "^services/" },
    },
    {
      name: "no-circular",
      severity: "error",
      from: {},
      to: { circular: true },
    },
    {
      name: "not-to-unresolvable",
      severity: "error",
      from: {},
      to: { couldNotResolve: true },
    },
    {
      name: "not-to-dev-dep",
      comment: "Shipped source must not import a devDependency (tests and configs may).",
      severity: "error",
      from: { path: "^(apps|packages|services)/[^/]+/src/", pathNot: "\\.test\\.tsx?$" },
      to: { dependencyTypes: ["npm-dev"], dependencyTypesNot: ["type-only"] },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)(dist|target|node_modules)/" },
    tsPreCompilationDeps: true,
    combinedDependencies: false,
    preserveSymlinks: false,
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "types", "default", "node"],
      extensions: [".ts", ".tsx", ".js", ".mjs", ".cjs", ".json"],
      mainFields: ["module", "main", "types"],
    },
    tsConfig: { fileName: "tsconfig.base.json" },
    progress: { type: "none" },
    reporterOptions: {
      text: { highlightFocused: true },
    },
  },
};
