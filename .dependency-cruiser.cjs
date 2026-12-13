// Import-direction rules for src/, checked by `bun run lint`:
//   depcruise src --config .dependency-cruiser.cjs --output-type err-long
// Each rule's `comment` says what to do when it fires. An exception is a path in a
// rule's list: it may be removed (when the import it covered is gone) but not added
// without a reason.
const exact = (paths) => paths.map((p) => `^${p.replace(/[.]/g, "\\.")}$`);
const HOSTS = "^src/(cli\\.ts|cli/|output/|workspace/|workspace\\.ts|api\\.ts)|-cli\\.ts$";
const OPERATIONS = "^src/(commands|setup|migrate)/";
const DOMAIN = "^src/(core/(adapter|assets)/|(sources|registry|indexer|llm|integrations|execution|tasks|judges|workflows)/)";
const CLI_COMPOSITION = "^src/(cli\\.ts|cli/)|-cli\\.ts$";

module.exports = {
  forbidden: [
    {
      name: "R1-storage-points-down",
      comment: "src/storage imports nothing above it (hosts, operations, domain). Move the shared type down into src/core.",
      severity: "error",
      from: {
        path: "^src/storage/",
        pathNot: exact([
          "src/storage/repositories/index-entries-repository.ts",
          "src/storage/repositories/index-entry-mapper.ts",
          "src/storage/repositories/index-entry-types.ts",
          "src/storage/repositories/index-fts-repository.ts",
          "src/storage/repositories/index-layout-repository.ts",
          "src/storage/repositories/index-links-repository.ts",
          "src/storage/repositories/index-meta-repository.ts",
          "src/storage/repositories/index-vec-repository.ts",
          "src/storage/repositories/metrics-repository.ts",
          "src/storage/repositories/proposals-repository.ts",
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
            "src/api.ts",
            "src/commands/doctor-aliases.ts",
            "src/commands/read/rules.ts",
            "src/setup/learning.ts",
            "src/workspace/activity.ts",
            "src/workspace/asset-improve.ts",
            "src/workspace/bundles.ts",
            "src/workspace/config.ts",
            "src/workspace/impact.ts",
            "src/workspace/misses.ts",
            "src/workspace/pulse.ts",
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
          "src/tasks/prepare/prepare-support.ts",
          "src/tasks/prepare/prepare.ts",
          "src/tasks/prepare/prepared-execution.ts",
          "src/tasks/run/run-command-task.ts",
          "src/tasks/run/run-native-task.ts",
          "src/tasks/run/run-steps-task.ts",
          "src/tasks/v5/check.ts",
          "src/tasks/v5/flags.ts",
          "src/tasks/v5/run.ts",
          "src/workflows/exec/environment.ts",
          "src/workflows/exec/native-executor.ts",
          "src/workflows/freeze/targets/command.ts",
        ]),
      },
      to: { path: "^src/commands/" },
    },
    {
      name: "R4-nothing-below-hosts-imports-workspace",
      comment: "Only host code may import src/workspace.",
      severity: "error",
      from: {
        pathNot: [
          HOSTS,
          ...exact([
            "src/commands/health/bundle-checkouts-check.ts",
            "src/commands/sources/installed-stashes.ts",
            "src/storage/repositories/index-layout-repository.ts",
          ]),
        ],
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
