import { describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { realNodeExecutable } from "../../_helpers/node-runtime";

const REPO_ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const NPM_SHEBANG = /^#!\s*(?:\/usr\/bin\/env\s+(?:-S\s+)?((?:[^ \t=]+=[^ \t=]+\s+)*))?([^ \t]+)(.*)$/;

function npmShimInterpreter(source: string): string | undefined {
  return source.trim().split(/\r*\n/, 1)[0]?.match(NPM_SHEBANG)?.[2];
}

function runAsNodeVersion(version: string, program: string): ReturnType<typeof spawnSync> {
  return spawnSync(
    realNodeExecutable(),
    [
      "--input-type=module",
      "--eval",
      `Object.defineProperty(process.versions, "node", { value: ${JSON.stringify(version)}, configurable: true });\n${program}`,
    ],
    { encoding: "utf8", env: { PATH: path.dirname(realNodeExecutable()) } },
  );
}

function launcherFixture(): { launcher: string; cleanup: () => void } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akm-node-runtime-minimum-"));
  const launcher = path.join(root, "akm");
  fs.copyFileSync(path.join(REPO_ROOT, "scripts", "node-runtime", "akm.mjs"), launcher);
  fs.writeFileSync(path.join(root, "cli-node.mjs"), 'console.log("NODE_22_LAUNCHER_RAN");\n');
  return { launcher, cleanup: () => fs.rmSync(root, { recursive: true, force: true }) };
}

describe("npm bin contract", () => {
  test("uses Node as the single interpreter shared by npm's POSIX and Windows shims", () => {
    const launcher = fs.readFileSync(path.join(REPO_ROOT, "scripts", "node-runtime", "akm.mjs"), "utf8");

    // POSIX executes this shebang and npm embeds the same interpreter in its
    // generated Windows shims. It cannot express a Bun-or-Node choice.
    expect(npmShimInterpreter(launcher)).toBe("node");
  });

  test("declares the Node bootstrap required before Bun can be preferred", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      engines?: Record<string, string>;
      scripts?: Record<string, string>;
    };

    expect(pkg.engines).toEqual({ node: ">=22.15" });
    // npm 12 blocks install scripts by default, so the floor is checked where akm starts (the launchers, the CLI).
    expect(pkg.scripts?.preinstall).toBeUndefined();
    expect(pkg.scripts?.install).toBeUndefined();
    expect(pkg.scripts?.postinstall).toBeUndefined();
  });

  test("the published bin selects its supported runtime path after the Node bootstrap", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as {
      bin?: Record<string, string>;
    };

    // `akm migrate` is the only migrate entry point: no `akm-migrate` bin or launcher.
    expect(pkg.bin).toEqual({ akm: "dist/akm" });
    expect(fs.existsSync(path.join(REPO_ROOT, "scripts", "node-runtime", "akm-migrate.mjs"))).toBe(false);

    const akmLauncher = fs.readFileSync(path.join(REPO_ROOT, "scripts", "node-runtime", "akm.mjs"), "utf8");
    expect(akmLauncher.startsWith("#!/usr/bin/env node")).toBe(true);
    expect(akmLauncher).toContain('new URL("./cli.js", import.meta.url)');
    expect(akmLauncher).toContain('await import("./cli-node.mjs")');

    const wrapper = fs.readFileSync(path.join(REPO_ROOT, "scripts", "node-runtime", "cli-node.mjs"), "utf8");
    expect(wrapper.startsWith("#!/usr/bin/env node")).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, "scripts", "node-runtime", "akm-migrate-storage"))).toBe(false);
    expect(fs.existsSync(path.join(REPO_ROOT, "scripts", "node-runtime", "migrate-storage-node.mjs"))).toBe(false);

    expect(akmLauncher).toContain('"bun", ["--version"]');
    expect(akmLauncher).toContain("bunMajor >= 1");
  });

  test("the launcher refuses a Node below engines.node before running its payload, and accepts the floor", () => {
    const engines = (
      JSON.parse(fs.readFileSync(path.join(REPO_ROOT, "package.json"), "utf8")) as { engines: { node: string } }
    ).engines.node;
    const floor = engines.replace(/^>=/, "");
    const [floorMajor, floorMinor] = floor.split(".").map(Number) as [number, number];
    const below = [`${floorMajor - 2}.0.0`, `${floorMajor}.${floorMinor - 1}.0`];
    const fixture = launcherFixture();
    const run = (version: string) =>
      runAsNodeVersion(version, `await import(${JSON.stringify(pathToFileURL(fixture.launcher).href)});`);
    try {
      for (const version of below) {
        const result = run(version);
        expect(result.status, `akm on ${version}`).toBe(1);
        expect(result.stderr).toContain(`requires Node.js >= ${floor} to bootstrap`);
        expect(result.stdout).not.toContain("NODE_22_LAUNCHER_RAN");
      }
      const accepted = run(`${floor}.0`);
      expect(accepted.status, `akm on ${floor}`).toBe(0);
      expect(accepted.stdout).toContain("NODE_22_LAUNCHER_RAN");
    } finally {
      fixture.cleanup();
    }
  });
});
