// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The import-direction lint passes on the real tree and fails on each rule and each way of importing. */

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { makeSandboxDir } from "../../_helpers/sandbox";

const REPO_ROOT = path.resolve(import.meta.dir, "../../..");
const LINT_SCRIPT = path.join(REPO_ROOT, "scripts", "lint-import-direction.ts");

function runLint(files: Record<string, string>): { exitCode: number | null; stderr: string } {
  const sandbox = makeSandboxDir("akm-import-direction");
  try {
    const script = path.join(sandbox.dir, "scripts", "lint-import-direction.ts");
    fs.mkdirSync(path.dirname(script), { recursive: true });
    fs.copyFileSync(LINT_SCRIPT, script);
    fs.symlinkSync(path.join(REPO_ROOT, "node_modules"), path.join(sandbox.dir, "node_modules"));
    for (const [relativePath, contents] of Object.entries(files)) {
      const destination = path.join(sandbox.dir, relativePath);
      fs.mkdirSync(path.dirname(destination), { recursive: true });
      fs.writeFileSync(destination, contents, "utf8");
    }
    const result = Bun.spawnSync([process.execPath, script], { cwd: sandbox.dir, stdout: "pipe", stderr: "pipe" });
    return { exitCode: result.exitCode, stderr: new TextDecoder().decode(result.stderr) };
  } finally {
    sandbox.cleanup();
  }
}

const target = "export type T = string;\nexport const t = 1;\n";

describe("lint-import-direction", () => {
  test("passes on the real source tree", () => {
    const result = Bun.spawnSync([process.execPath, LINT_SCRIPT], { cwd: REPO_ROOT, stdout: "pipe", stderr: "pipe" });
    expect(new TextDecoder().decode(result.stderr)).toBe("");
    expect(result.exitCode).toBe(0);
  });

  const rules: Array<[rule: string, from: string, to: string]> = [
    ["proposals-remain-a-leaf", "src/proposals/a.ts", "src/storage/b.ts"],
    ["R1-storage-points-down", "src/storage/a.ts", "src/indexer/b.ts"],
    ["R2-cli-files-only-from-cli", "src/commands/a.ts", "src/commands/b-cli.ts"],
    ["R3-domain-not-commands", "src/tasks/a.ts", "src/commands/b.ts"],
    ["R4-nothing-below-hosts-imports-workspace", "src/commands/a.ts", "src/workspace/b.ts"],
    ["R5-upward-import", "src/core/adapter/a.ts", "src/indexer/b.ts"],
    ["R6-core-leaves-point-down", "src/core/a.ts", "src/llm/b.ts"],
  ];
  for (const [rule, from, to] of rules) {
    test(`${rule}: ${from} may not import ${to}`, () => {
      const module = path.relative(path.dirname(from), to).replace(/\.ts$/, "");
      const specifier = module.startsWith(".") ? module : `./${module}`;
      const result = runLint({ [from]: `import { t } from "${specifier}";\nexport default t;\n`, [to]: target });
      expect(result.stderr).toContain(`${rule}: ${from} -> ${to}`);
      expect(result.exitCode).toBe(1);
    });
  }

  const forms: Array<[string, string]> = [
    ["a type-only import", 'import type { T } from "../llm/b";\nexport const a: T = "";\n'],
    ["an import type", 'export type A = import("../llm/b").T;\n'],
    ["a re-export", 'export * from "../llm/b";\n'],
    ["a dynamic import", 'export const a = () => import("../llm/b");\n'],
  ];
  for (const [name, source] of forms) {
    test(`counts ${name}`, () => {
      const result = runLint({ "src/core/a.ts": source, "src/llm/b.ts": target });
      expect(result.stderr).toContain("R6-core-leaves-point-down: src/core/a.ts -> src/llm/b.ts");
      expect(result.exitCode).toBe(1);
    });
  }

  test("proposals may not reach storage through another file", () => {
    const result = runLint({
      "src/proposals/a.ts": 'export * from "../version";\n',
      "src/version.ts": 'export * from "./storage/b";\n',
      "src/storage/b.ts": target,
    });
    expect(result.stderr).toContain("proposals-remain-a-leaf: src/proposals/a.ts -> src/storage/b.ts");
    expect(result.exitCode).toBe(1);
  });
});
