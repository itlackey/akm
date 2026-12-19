// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { STANDALONE_FROZEN_SCRIPT_ARG } from "../../src/tasks/standalone-script-entry";
import { makeSandboxDir } from "../_helpers/sandbox";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");
const ENTRY = process.env.AKM_STANDALONE_TEST_BIN
  ? [path.resolve(process.env.AKM_STANDALONE_TEST_BIN)]
  : [process.execPath, path.join(REPO_ROOT, "scripts", "akm-standalone.ts")];

async function runFrozenScript(
  file: string,
  args: string[] = [],
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  const child = Bun.spawn([...ENTRY, STANDALONE_FROZEN_SCRIPT_ARG, file, ...args], {
    cwd: path.dirname(file),
    env: { ...process.env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [exitCode, stdout, stderr] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ]);
  return { exitCode, stdout, stderr };
}

describe("standalone frozen script entry", () => {
  test.each([
    ["js", 'const marker = "js-main";'],
    ["ts", 'const marker: string = "ts-main";'],
  ] as const)("runs a frozen .%s script with import.meta.main", async (extension, declaration) => {
    const sandbox = makeSandboxDir("akm-standalone-import-meta-main");
    const script = path.join(sandbox.dir, `snapshot.${extension}`);
    const marker = path.join(sandbox.dir, "marker");
    fs.writeFileSync(
      script,
      [
        'import fs from "node:fs";',
        declaration,
        `if (import.meta.main) fs.writeFileSync(${JSON.stringify(marker)}, marker);`,
        "",
      ].join("\n"),
      { mode: 0o700 },
    );

    try {
      const result = await runFrozenScript(script);
      expect(result.exitCode, `stdout:\n${result.stdout}\nstderr:\n${result.stderr}`).toBe(0);
      expect(fs.readFileSync(marker, "utf8")).toBe(extension === "js" ? "js-main" : "ts-main");
    } finally {
      sandbox.cleanup();
    }
  });

  test.skipIf(process.platform === "win32")("preserves import.meta.main through a linked directory", async () => {
    const sandbox = makeSandboxDir("akm-standalone-linked-dir");
    try {
      const dir = path.join(sandbox.dir, "snapshots");
      const link = path.join(sandbox.dir, "linked");
      fs.mkdirSync(dir);
      fs.symlinkSync(dir, link, "dir");
      fs.writeFileSync(path.join(dir, "snapshot.ts"), "console.log(import.meta.main);");
      const result = await runFrozenScript(path.join(link, "snapshot.ts"));
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("true");
    } finally {
      sandbox.cleanup();
    }
  });

  test.each(["ts", "js", "mjs"] as const)("passes a .%s script its arguments", async (extension) => {
    const sandbox = makeSandboxDir("akm-standalone-script-args");
    const script = path.join(sandbox.dir, `args.${extension}`);
    fs.writeFileSync(script, "console.log(JSON.stringify(process.argv.slice(2)));\n", { mode: 0o700 });
    try {
      const result = await runFrozenScript(script, ["a1", "b c"]);
      expect(result.exitCode, `stderr:\n${result.stderr}`).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(["a1", "b c"]);
    } finally {
      sandbox.cleanup();
    }
  });

  test("loads a sibling module and the working directory's .env", async () => {
    const sandbox = makeSandboxDir("akm-standalone-import");
    try {
      const script = path.join(sandbox.dir, "snapshot.ts");
      fs.writeFileSync(path.join(sandbox.dir, ".env"), "AKM_FROZEN_TEST_MARKER=ok\n");
      fs.writeFileSync(path.join(sandbox.dir, "sibling.ts"), "export const value: number = 42;");
      fs.writeFileSync(
        script,
        'console.log((await import("./sibling.ts")).value, process.env.AKM_FROZEN_TEST_MARKER);',
      );
      const result = await runFrozenScript(script);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("42 ok");
    } finally {
      sandbox.cleanup();
    }
  });

  test("refuses a script path that is not absolute", async () => {
    const result = await runFrozenScript("relative.ts");
    expect(result.exitCode).not.toBe(0);
    expect(result.stderr).toContain("Invalid internal frozen-script invocation.");
  });
});
