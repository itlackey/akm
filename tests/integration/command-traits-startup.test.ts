// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Two facts about a command that startup acts on before the command runs, pinned through the real process:
 * which commands still run when `config.json` cannot be read (the recovery surfaces), and which refuse `--format`
 * with a warning because their output is not an envelope.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { getConfigPath } from "../../src/core/paths";
import { withIsolatedAkmStorage } from "../_helpers/sandbox";

const repoRoot = path.resolve(import.meta.dir, "..", "..");
const CONFIG_EXIT = 78;
const FORMAT_WARNING = "'--format' has no effect on";

let storage: ReturnType<typeof withIsolatedAkmStorage>;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
});

afterEach(() => {
  storage.cleanup();
});

async function akm(...args: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  const child = Bun.spawn(["bun", "src/cli.ts", ...args], {
    cwd: repoRoot,
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  });
  const [code, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { code, stdout, stderr };
}

describe("with a config.json that cannot be read", () => {
  beforeEach(() => {
    fs.mkdirSync(path.dirname(getConfigPath()), { recursive: true });
    fs.writeFileSync(getConfigPath(), '{"bundles":{"primary":{"path":42,"writable":true}}}\n');
  });

  const reachable = [
    ["migrate", "status"],
    ["migrate", "apply"],
    ["help", "migrate", "latest"],
    ["help", "env"],
    ["hints"],
    ["setup", "--help"],
    ["config", "path"],
  ];
  for (const args of reachable) {
    test(`\`akm ${args.join(" ")}\` is not stopped by the config`, async () => {
      const result = await akm(...args);
      expect(result.code, `${result.stdout}${result.stderr}`).not.toBe(CONFIG_EXIT);
    });
  }

  test("a command that reads the config is stopped by it", async () => {
    const result = await akm("search", "x");
    expect(result.code, result.stderr).toBe(CONFIG_EXIT);
  });
});

describe("--format on a command whose output is not an envelope", () => {
  const warned = [
    ["help", "--format", "json", "migrate", "latest"],
    ["env", "path", "--format", "json", "env/none"],
    ["secret", "run", "--format", "json", "secrets/none", "NAME", "--", "true"],
    ["exec", "--format", "json", "scripts/none.sh"],
  ];
  for (const args of warned) {
    test(`\`akm ${args.join(" ")}\` warns`, async () => {
      const result = await akm(...args);
      expect(result.stderr).toContain(FORMAT_WARNING);
    });
  }

  test("`akm migrate status` does not warn", async () => {
    const result = await akm("migrate", "status", "--format", "json");
    expect(result.stderr).not.toContain(FORMAT_WARNING);
  });
});
