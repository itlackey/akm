// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `runGit` reads git's whole output. spawnSync's default 1 MB cap killed git on a large repository and reported
 * it as a failure with empty stderr (a bundle with thousands of ignored files failed its update on
 * `ls-files --others --ignored`).
 */
import { afterEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { runGit } from "../../../src/core/git-run";

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("runGit", () => {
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
});
