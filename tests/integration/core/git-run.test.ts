// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `runGit` reads git's whole output. spawnSync's default 1 MB cap killed git on a large repository and reported
 * it as a failure with empty stderr (a bundle with thousands of ignored files failed its update on
 * `ls-files --others --ignored`). It also starts git on the repository `-C` names, whatever repository-local
 * variables the caller exported.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "../../../src/core/git-run";
import { gitCredentialEnvironment } from "../../../src/registry/resolve";
import { makeGitRepo } from "../../_helpers/git";
import { withEnvSync } from "../../_helpers/sandbox";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("runGit", () => {
  test("an unavailable first Git probe does not let a later hook redirect Git", () => {
    // A new process starts without the variable list the other tests have already cached.
    const probe = spawnSync(
      process.execPath,
      [
        "-e",
        `
      import { gitEnvironment } from "./src/core/git-run.ts";
      const saved = process.env.PATH;
      process.env.PATH = "missing-git-bin";
      gitEnvironment();
      process.env.PATH = saved;
      process.env.GIT_DIR = "from-hook";
      console.log("GIT_DIR" in gitEnvironment());
    `,
      ],
      { encoding: "utf8", cwd: path.resolve(import.meta.dir, "../../..") },
    );
    expect(probe.status, probe.stderr).toBe(0);
    expect(probe.stdout.trim()).toBe("false");
  });

  test("returns output larger than spawnSync's default 1 MB cap", () => {
    const repo = fs.mkdtempSync(path.join(os.tmpdir(), "akm-git-run-"));
    dirs.push(repo);
    expect(runGit(["init", "-q", repo]).status).toBe(0);
    fs.writeFileSync(path.join(repo, ".gitignore"), "ignored/\n");
    const ignored = path.join(repo, "ignored");
    fs.mkdirSync(ignored);
    // 20,000 ignored files with 60-character names: over 1.2 MB of `ls-files` output.
    for (let i = 0; i < 20_000; i++) fs.writeFileSync(path.join(ignored, `${String(i).padStart(52, "f")}.mp4`), "");

    const result = runGit(["-C", repo, "ls-files", "--others", "--ignored", "--exclude-standard", "-z"]);

    expect(result.error).toBeUndefined();
    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(1024 * 1024);
    expect(result.stdout.split("\0").filter(Boolean)).toHaveLength(20_000);
  });

  test("a GIT_DIR exported by a hook does not redirect it, with or without a bundle credential", () => {
    const fixture = makeGitRepo({ register: (dir) => dirs.push(dir) });
    const throwaway = fs.mkdtempSync(path.join(os.tmpdir(), "akm-git-run-hook-"));
    dirs.push(throwaway);
    expect(runGit(["init", "--bare", "-q", throwaway]).status).toBe(0);
    const before = fs.readFileSync(path.join(throwaway, "config"));

    const [plain, withCredential] = withEnvSync({ GIT_DIR: throwaway }, () => {
      const plainRun = runGit(["-C", fixture, "rev-parse", "--absolute-git-dir"]);
      const credentialRun = runGit(["-C", fixture, "rev-parse", "--absolute-git-dir"], {
        env: gitCredentialEnvironment("token"),
      });
      runGit(["-C", fixture, "config", "akm.probe", "fixture"]);
      return [plainRun, credentialRun] as const;
    });

    const own = fs.realpathSync(path.join(fixture, ".git"));
    expect(fs.realpathSync(plain.stdout.trim())).toBe(own);
    expect(fs.realpathSync(withCredential.stdout.trim())).toBe(own);
    expect(runGit(["-C", fixture, "config", "--get", "akm.probe"]).stdout.trim()).toBe("fixture");
    expect(fs.readFileSync(path.join(throwaway, "config")).equals(before)).toBe(true);
  });

  test("git configuration in the environment still reaches it, before a bundle credential", () => {
    const fixture = makeGitRepo({ register: (dir) => dirs.push(dir) });

    const [plain, withCredential] = withEnvSync(
      { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "akm.probe", GIT_CONFIG_VALUE_0: "from-environment" },
      () =>
        [
          runGit(["-C", fixture, "config", "--get", "akm.probe"]),
          runGit(["-C", fixture, "config", "--get", "akm.probe"], { env: gitCredentialEnvironment("token") }),
        ] as const,
    );

    expect(plain.stdout.trim()).toBe("from-environment");
    expect(withCredential.stdout.trim()).toBe("from-environment");
  });
});
