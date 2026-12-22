// Import-direction rules for src/, checked by `bun run lint`:
//   depcruise src --config .dependency-cruiser.cjs --output-type err-long
// Each rule's `comment` says what to do when it fires.
// Exception lists only shrink. Remove an exception when its import is gone.
const exact = (paths) => paths.map((p) => `^${p.replace(/[.]/g, "\\.")}$`);
const HOSTS = "^src/(cli\\.ts|cli/|output/|workspace/|workspace\\.ts|api\\.ts)|-cli\\.ts$";
const OPERATIONS = "^src/(commands|setup|migrate)/";
const DOMAIN = "^src/(core/(adapter|assets)/|(sources|registry|indexer|llm|integrations|execution|tasks|judges|workflows)/)";
const CLI_COMPOSITION = "^src/(cli\\.ts|cli/)|-cli\\.ts$";

module.exports = {
  forbidden: [
    {
      name: "proposals-remain-a-leaf",
      comment: "Keep shared proposal types and legacy decoding independent of operations, storage, and host policy.",
      severity: "error",
      from: { path: "^src/proposals/" },
      to: { path: [HOSTS, OPERATIONS, DOMAIN, "^src/storage/"], reachable: true },
    },
    {
      name: "R1-storage-points-down",
      comment: "src/storage imports nothing above it (hosts, operations, domain). Move the shared type down into src/core.",
      severity: "error",
      from: {
        path: "^src/storage/",
        pathNot: exact([
          "src/storage/repositories/index-entries-repository.ts",
          "src/storage/repositories/index-fts-repository.ts",
          "src/storage/repositories/index-layout-repository.ts",
          "src/storage/repositories/index-links-repository.ts",
          "src/storage/repositories/index-vec-repository.ts",
          "src/storage/repositories/workflow-runs-repository.ts",
        ]),
      },
      to: { path: [HOSTS, OPERATIONS, DOMAIN] },
    },
    {
      name: "R2-cli-files-only-from-cli",
      comment: "Only CLI composition (src/cli.ts, src/cli/**, other *-cli.ts) may import a *-cli.ts file.",
      severity: "error",
      from: {
        pathNot: [
          CLI_COMPOSITION,
          ...exact([
            "src/commands/doctor-aliases.ts",
          ]),
        ],
      },
      to: { path: "-cli\\.ts$" },
    },
    {
      name: "R3-domain-not-commands",
      comment: "Domain modules do not import src/commands.",
      severity: "error",
      from: {
        path: DOMAIN,
        pathNot: exact([
          "src/judges/registry.ts",
          "src/sources/types.ts",
        ]),
      },
      to: { path: "^src/commands/" },
    },
    {
      name: "R4-nothing-below-hosts-imports-workspace",
      comment: "Only host code may import src/workspace.",
      severity: "error",
      from: {
        pathNot: HOSTS,
      },
      to: { path: "^src/workspace(/|\\.ts$)" },
    },
    {
      name: "R5-upward-import",
      comment: "The adapter layer (src/core/adapter, src/core/assets) depends on core only: no src/commands, src/tasks, src/indexer.",
      severity: "error",
      from: { path: "^src/core/(adapter|assets)/" },
      to: {
        path: "^src/(commands|tasks|indexer)/",
        pathNot: exact([
          "src/indexer/index-readiness.ts",
          "src/indexer/index-rows.ts",
          "src/indexer/materialize-embeddings.ts",
          "src/indexer/passes/metadata.ts",
          "src/indexer/scan/drain-dir.ts",
          "src/indexer/search/search-source.ts",
          "src/tasks/schedule-gates.ts",
          "src/tasks/source/parse-task-source.ts",
        ]),
      },
    },
    {
      name: "R6-core-leaves-point-down",
      comment: "Core leaves share contracts and utilities. Move orchestration to its owning layer or inject the dependency.",
      severity: "error",
      from: {
        path: "^src/core/",
        pathNot: [
          DOMAIN,
          ...exact([
            "src/core/asset/bounded-task-document.ts",
            "src/core/builtin-action.ts",
            "src/core/bundle-at-dir.ts",
            "src/core/common.ts",
            "src/core/config/config-file-forms.ts",
            "src/core/config/config-sources.ts",
            "src/core/config/config-types.ts",
            "src/core/config/config.ts",
            "src/core/config/schema/connections.ts",
            "src/core/config/schema/harnesses.ts",
            "src/core/config/schema/output.ts",
            "src/core/env-secret-ref.ts",
            "src/core/index-on-miss.ts",
            "src/core/lint/base-linter.ts",
            "src/core/lint/types.ts",
            "src/core/mutation-target.ts",
            "src/core/write-source.ts",
          ]),
        ],
      },
      to: { path: [HOSTS, OPERATIONS, DOMAIN, "^src/storage/"] },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    tsPreCompilationDeps: true,
    doNotFollow: { path: "node_modules" },
    exclude: { path: "(^|/)node_modules/" },
    moduleSystems: ["es6", "cjs"],
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
      mainFields: ["module", "main", "types"],
      extensions: [".ts", ".js", ".json", ".d.ts"],
    },
  },
};
