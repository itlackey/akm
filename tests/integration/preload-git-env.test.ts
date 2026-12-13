// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A `bun test` run started with git's repository-local variables set (`GIT_DIR`, as git exports for hooks) must stop
 * before any test body runs: every git command a test starts would otherwise act on the repository `GIT_DIR` names
 * instead of its fixture. This runs a real `bun test` of a fixture that runs `git init` and `git config` with
 * `GIT_DIR` naming a throwaway bare repository, and proves the run is refused and that repository is untouched.
 *
 * Integration-scoped (ORG-03/06): spawns a real `bun test`.
 */

import { expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { makeSandboxDir } from "../_helpers/sandbox";

const REPO_ROOT = path.resolve(import.meta.dir, "../..");

test("bun test refuses to run when GIT_DIR names another repository", () => {
  const sandbox = makeSandboxDir("akm-preload-git-env");
  const throwaway = path.join(sandbox.dir, "throwaway.git");
  const work = path.join(sandbox.dir, "work");
  const ran = path.join(sandbox.dir, "ran");
  const fixture = path.join(sandbox.dir, "fixture.test.ts");
  try {
    execFileSync("git", ["init", "--bare", "-q", throwaway]);
    const configBefore = fs.readFileSync(path.join(throwaway, "config"), "utf8");
    fs.writeFileSync(
      fixture,
      [
        `import { test } from "bun:test";`,
        `import { execFileSync } from "node:child_process";`,
        `import { writeFileSync } from "node:fs";`,
        `test("runs git against its fixture", () => {`,
        `  execFileSync("git", ["init", "-q", ${JSON.stringify(work)}]);`,
        `  execFileSync("git", ["-C", ${JSON.stringify(work)}, "config", "user.name", "AKM Test"]);`,
        `  writeFileSync(${JSON.stringify(ran)}, "ran");`,
        `});`,
      ].join("\n"),
    );

    // cwd = repo root so the child run loads bunfig.toml and its preload, exactly as the suite does.
    const run = Bun.spawnSync([process.execPath, "test", "--timeout=30000", fixture], {
      cwd: REPO_ROOT,
      env: { ...process.env, GIT_DIR: throwaway },
      timeout: 30_000,
    });

    expect(run.exitCode).not.toBe(0);
    const stderr = run.stderr.toString();
    expect(stderr).toContain("[harness-safety]");
    expect(stderr).toContain("GIT_DIR");
    expect(fs.existsSync(ran)).toBe(false);
    expect(fs.readFileSync(path.join(throwaway, "config"), "utf8")).toBe(configBefore);
  } finally {
    sandbox.cleanup();
  }
}, 60_000);

test("bun test runs when only GIT_PREFIX is set", () => {
  const sandbox = makeSandboxDir("akm-preload-git-prefix");
  const ran = path.join(sandbox.dir, "ran");
  const fixture = path.join(sandbox.dir, "fixture.test.ts");
  try {
    fs.writeFileSync(
      fixture,
      [
        `import { test } from "bun:test";`,
        `import { writeFileSync } from "node:fs";`,
        `test("runs", () => writeFileSync(${JSON.stringify(ran)}, "ran"));`,
      ].join("\n"),
    );
    const run = Bun.spawnSync([process.execPath, "test", "--timeout=30000", fixture], {
      cwd: REPO_ROOT,
      env: { ...process.env, GIT_PREFIX: "" },
      timeout: 30_000,
    });
    expect(run.exitCode).toBe(0);
    expect(fs.existsSync(ran)).toBe(true);
  } finally {
    sandbox.cleanup();
  }
}, 60_000);
