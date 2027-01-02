// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * lint-import-direction.ts
 *
 * Fails when a file in `src/` imports against the layers in `docs/architecture/architecture.md`. Type-only and
 * dynamic imports count. Each rule's `comment` says what to do when it fires.
 *
 * Exception lists (`exact([...])`) only shrink: remove an exception when its import is gone.
 *
 * Exit codes: 0 no violations, 1 violations found.
 *
 * Usage: bun scripts/lint-import-direction.ts
 */

import fs from "node:fs";
import path from "node:path";
import * as ts from "typescript/ast";
import { API } from "typescript/async";

interface Rule {
  name: string;
  comment: string;
  from: { path?: string; pathNot?: string | string[] };
  /** `reachable`: the target may not be reached through other files either. */
  to: { path: string | string[]; pathNot?: string[]; reachable?: boolean };
}

const exact = (paths: string[]) => paths.map((p) => `^${p.replace(/[.]/g, "\\.")}$`);
const HOSTS = "^src/(cli\\.ts|cli/|output/|workspace/|workspace\\.ts|api\\.ts)|-cli\\.ts$";
const OPERATIONS = "^src/(commands|setup|migrate)/";
const DOMAIN =
  "^src/(core/(adapter|assets)/|(sources|registry|indexer|llm|integrations|execution|tasks|judges|workflows)/)";
const CLI_COMPOSITION = "^src/(cli\\.ts|cli/)|-cli\\.ts$";

const RULES: Rule[] = [
  {
    name: "proposals-remain-a-leaf",
    comment: "Keep shared proposal types and legacy decoding independent of operations, storage, and host policy.",
    from: { path: "^src/proposals/" },
    to: { path: [HOSTS, OPERATIONS, DOMAIN, "^src/storage/"], reachable: true },
  },
  {
    name: "R1-storage-points-down",
    comment:
      "src/storage imports nothing above it (hosts, operations, domain). Move the shared type down into src/core.",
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
    from: {
      pathNot: [CLI_COMPOSITION, ...exact(["src/commands/doctor-aliases.ts"])],
    },
    to: { path: "-cli\\.ts$" },
  },
  {
    name: "R3-domain-not-commands",
    comment: "Domain modules do not import src/commands.",
    from: {
      path: DOMAIN,
      pathNot: exact(["src/judges/registry.ts", "src/sources/types.ts"]),
    },
    to: { path: "^src/commands/" },
  },
  {
    name: "R4-nothing-below-hosts-imports-workspace",
    comment: "Only host code may import src/workspace.",
    from: {
      pathNot: HOSTS,
    },
    to: { path: "^src/workspace(/|\\.ts$)" },
  },
  {
    name: "R5-upward-import",
    comment:
      "The adapter layer (src/core/adapter, src/core/assets) depends on core only: no src/commands, src/tasks, src/indexer.",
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
    comment:
      "Core leaves share contracts and utilities. Move orchestration to its owning layer or inject the dependency.",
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
];

const repoRoot = path.resolve(import.meta.dir, "..");

/** The module a node imports or re-exports from, or undefined. */
function moduleOf(node: ts.Node): string | undefined {
  let from: ts.Node | undefined;
  if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) from = node.moduleSpecifier;
  else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument)) from = node.argument.literal;
  else if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) from = node.arguments[0];
  return from && ts.isStringLiteralLikeNode(from) ? from.text : undefined;
}

/** Each file in `src/` with the files of this repository it imports. */
async function readImports(): Promise<Map<string, Set<string>>> {
  const imports = new Map<string, Set<string>>();
  await using api = new API();
  for (const file of new Bun.Glob("src/**/*.ts").scanSync(repoRoot)) {
    const full = path.join(repoRoot, file);
    const { sourceFile } = await api.createSourceFile(full, fs.readFileSync(full, "utf8"));
    const targets = new Set<string>();
    const visit = (node: ts.Node): void => {
      const module = moduleOf(node);
      if (module?.startsWith(".")) {
        targets.add(path.relative(repoRoot, Bun.resolveSync(module, path.dirname(full))));
      }
      node.forEachChild(visit);
    };
    visit(sourceFile);
    imports.set(file, targets);
  }
  return imports;
}

const matches = (file: string, patterns: string | string[]) => [patterns].flat().some((p) => new RegExp(p).test(file));

/** Every file `from` reaches through its imports. */
function reachableFrom(from: string, imports: Map<string, Set<string>>): Set<string> {
  const reached = new Set<string>();
  const queue = [from];
  for (const file of queue) {
    for (const target of imports.get(file) ?? []) {
      if (reached.has(target)) continue;
      reached.add(target);
      queue.push(target);
    }
  }
  return reached;
}

const imports = await readImports();
const violations = RULES.flatMap(({ name, comment, from, to }) =>
  [...imports].flatMap(([file, direct]) => {
    if (!matches(file, from.path ?? "") || matches(file, from.pathNot ?? [])) return [];
    return [...(to.reachable ? reachableFrom(file, imports) : direct)]
      .filter((target) => matches(target, to.path) && !matches(target, to.pathNot ?? []))
      .map((target) => `  ${name}: ${file} -> ${target}\n    ${comment}`);
  }),
);

if (violations.length > 0) {
  console.error("lint-import-direction: src/ must import in the direction of its layers.");
  for (const v of violations) console.error(v);
  process.exit(1);
}
console.log(`lint-import-direction: ok (${imports.size} files)`);
