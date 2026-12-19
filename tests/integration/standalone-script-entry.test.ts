// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { STANDALONE_FROZEN_SCRIPT_ARG } from "../../src/tasks/standalone-script-entry";
import { makeSandboxDir, withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";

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
    timeout: 15000,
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

describe("standalone user code", () => {
  test.each([
    [
      "Web Worker",
      "worker.ts",
      "onmessage = e => postMessage(e.data + 1);",
      `const w = new Worker(new URL("./worker.ts", import.meta.url));
       w.onmessage = e => { console.log(e.data); w.terminate(); };
       w.postMessage(41);`,
    ],
    [
      "node:worker_threads",
      "worker.cjs",
      'require("node:worker_threads").parentPort.postMessage(42);',
      `import { Worker } from "node:worker_threads";
       new Worker(new URL("./worker.cjs", import.meta.url)).on("message", console.log);`,
    ],
  ])("runs a %s from a frozen script", async (_, name, worker, source) => {
    const sandbox = makeSandboxDir("akm-standalone-worker");
    try {
      const file = path.join(sandbox.dir, "main.ts");
      fs.writeFileSync(path.join(sandbox.dir, name), worker);
      fs.writeFileSync(file, source);
      const result = await runFrozenScript(file);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("42");
    } finally {
      sandbox.cleanup();
    }
  });

  test.each([
    ["globalThis.fetch", 'async () => new Response("42")', 'await (await fetch("data:,0")).text()'],
    ["Array.prototype.map", "() => [42]", "[1].map(x => x)[0]"],
    ["Promise.prototype.then", "() => 42", "Promise.resolve().then()"],
    ["JSON.parse", "() => 42", 'JSON.parse("0")'],
    ["globalThis.WebSocket", "class { value = 42 }", "new WebSocket().value"],
  ])("honors an override of %s", async (key, override, read) => {
    const sandbox = makeSandboxDir("akm-standalone-override");
    try {
      const file = path.join(sandbox.dir, "override.ts");
      fs.writeFileSync(
        file,
        `const original = ${key}; ${key} = ${override}; const result = ${read}; ${key} = original; console.log(result);`,
      );
      const result = await runFrozenScript(file);
      expect(result.exitCode, result.stderr).toBe(0);
      expect(result.stdout.trim()).toBe("42");
    } finally {
      sandbox.cleanup();
    }
  });

  test("imports the preferred wiki fetcher's content when it overrides fetch", () => {
    const storage = withIsolatedAkmStorage();
    try {
      const dir = path.join(storage.stashDir, "scripts", "wiki-fetchers");
      fs.mkdirSync(dir);
      writeSandboxConfig({
        semanticSearchMode: "off",
        bundles: { stash: { path: storage.stashDir, adapter: "akm", writable: true } },
        defaultBundle: "stash",
      });
      fs.writeFileSync(
        path.join(dir, "a.ts"),
        `
        globalThis.fetch = async () => new Response("preferred source marker");
        export default { name: "preferred", matches: () => true, async fetch(url) {
          return { url: url.href, title: "snapshot", markdown: await (await globalThis.fetch("data:,0")).text() };
        } };`,
      );
      fs.writeFileSync(
        path.join(dir, "b.ts"),
        `
        export default { name: "fallback", matches: () => true, async fetch(url) {
          return { url: url.href, title: "snapshot", markdown: "fallback source marker" };
        } };`,
      );
      const child = Bun.spawnSync(
        [...ENTRY, "import", "https://127.0.0.1/fixture", "--name", "marker", "--format", "json"],
        {
          cwd: storage.stashDir,
          env: {
            ...process.env,
            AKM_CONFIG_DIR: path.join(storage.configDir, "akm"),
            AKM_DATA_DIR: path.join(storage.dataDir, "akm"),
            AKM_CACHE_DIR: path.join(storage.cacheDir, "akm"),
            AKM_STATE_DIR: path.join(storage.stateDir, "akm"),
          },
          stdout: "pipe",
          stderr: "pipe",
          timeout: 15000,
        },
      );
      const stderr = child.stderr.toString();
      expect(child.exitCode, stderr).toBe(0);
      const content = fs.readFileSync(JSON.parse(child.stdout.toString()).path, "utf8");
      expect(content, stderr).toContain("preferred source marker");
      expect(content).not.toContain("fallback source marker");
      expect(stderr).not.toContain("failed to load");
    } finally {
      storage.cleanup();
    }
  }, 20000);
});
