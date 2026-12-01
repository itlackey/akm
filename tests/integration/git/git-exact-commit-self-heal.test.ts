// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `saveGitStash` (`akm sync`, write boundaries, improve) never needs a person to clear the index for it:
 *  - akm's commit landed but resetting the real index failed (another git process held `index.lock`, or akm was
 *    killed): the push still runs, and the next sync resets akm's own stale entries to HEAD.
 *  - a person staged a path the commit includes: a fully staged path is committed as staged, a partially staged one is
 *    left out and named, and their index is left as it was.
 */

import { afterEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as gitRun from "../../../src/core/git-run";
import { _setWarnSinkForTests } from "../../../src/core/warn";
import { saveGitStash } from "../../../src/sources/providers/git";
import { overrideSeam } from "../../_helpers/seams";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  return result.stdout.replace(/\n$/, "");
}

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

/** A clone of a bare remote, tracking `origin/main`, seeded with `files`. */
function setup(files: Record<string, string>): { remote: string; repo: string } {
  const remote = tempDir("akm-self-heal-remote-");
  git(remote, "init", "--bare", "--initial-branch=main");
  const repo = tempDir("akm-self-heal-repo-");
  git(repo, "clone", remote, ".");
  git(repo, "config", "user.email", "person@example.test");
  git(repo, "config", "user.name", "person");
  git(repo, "checkout", "-b", "main");
  for (const [file, content] of Object.entries(files)) fs.writeFileSync(path.join(repo, file), content);
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "seed");
  git(repo, "push", "-u", "origin", "main");
  return { remote, repo };
}

const sync = (repo: string, message: string) => saveGitStash(undefined, message, true, { repoDir: repo });

/** The index entry of `file` equals HEAD's. */
const indexMatchesHead = (repo: string, file: string) =>
  git(repo, "ls-files", "--stage", "--", file).split(/\s/)[1] === git(repo, "rev-parse", `HEAD:${file}`);

describe("akm's own stale index entries", () => {
  test("a failed index reset after the commit landed warns, still pushes, and the next sync repairs the index", () => {
    const { remote, repo } = setup({ "f.md": "one\n" });
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    const warnings: string[] = [];
    overrideSeam(_setWarnSinkForTests, (_level, args) => warnings.push(args.join(" ")));
    // Another git process holds index.lock exactly while akm resets the real index after its commit.
    const realRunGit = gitRun.runGit;
    const runGit = spyOn(gitRun, "runGit").mockImplementation((args, options) => {
      if (!args.includes("reset") || options?.env?.GIT_INDEX_FILE) return realRunGit(args, options);
      const lock = path.join(repo, ".git", "index.lock");
      fs.writeFileSync(lock, "");
      try {
        return realRunGit(args, options);
      } finally {
        fs.rmSync(lock, { force: true });
      }
    });

    const first = sync(repo, "akm first");

    expect(first).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(first.commit as string);
    expect(warnings.join("\n")).toContain("index");
    expect(indexMatchesHead(repo, "f.md")).toBe(false);
    runGit.mockRestore();

    // The next sync resets akm's stale entry to HEAD and commits the new change.
    fs.writeFileSync(path.join(repo, "g.md"), "g\n");
    const second = sync(repo, "akm second");

    expect(second).toMatchObject({ committed: true, pushed: true });
    expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("g.md");
    expect(indexMatchesHead(repo, "f.md")).toBe(true);
    expect(fs.readFileSync(path.join(repo, "f.md"), "utf8")).toBe("two\n");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("akm killed between its commit and the index reset: the next sync resets the stale entries and commits", () => {
    const { remote, repo } = setup({ "f.md": "one\n", "gone.md": "gone\n" });
    // akm's commit changed f.md, added new.md and deleted gone.md; the real index still holds the parent's entries.
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    fs.writeFileSync(path.join(repo, "new.md"), "new\n");
    fs.rmSync(path.join(repo, "gone.md"));
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=akm", "-c", "user.email=akm@local", "commit", "-m", "akm commit");
    git(repo, "read-tree", "HEAD^");
    expect(git(repo, "status", "--porcelain").split("\n").sort()).toEqual([
      "?? new.md",
      "AD gone.md",
      "D  new.md",
      "MM f.md",
    ]);
    fs.writeFileSync(path.join(repo, "g.md"), "g\n");

    const result = sync(repo, "akm next");

    expect(result).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(result.commit as string);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("g.md");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });
});

describe("a path a person staged", () => {
  test("a fully staged path is committed, a partially staged one is left out and named, the rest committed", () => {
    const { remote, repo } = setup({ "full.md": "a\n", "part.md": "one\ntwo\n", "plain.md": "p\n" });
    fs.writeFileSync(path.join(repo, "full.md"), "a staged\n");
    git(repo, "add", "full.md");
    fs.writeFileSync(path.join(repo, "part.md"), "ONE\ntwo\n");
    git(repo, "add", "part.md");
    fs.writeFileSync(path.join(repo, "part.md"), "ONE\nTWO\n");
    fs.writeFileSync(path.join(repo, "plain.md"), "p edited\n");

    const result = sync(repo, "akm sync");

    expect(result).toMatchObject({ committed: true, pushed: true, partiallyStaged: ["part.md"] });
    expect(git(remote, "rev-parse", "main")).toBe(result.commit as string);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual(["full.md", "plain.md"]);
    expect(git(repo, "show", "HEAD:full.md")).toBe("a staged");
    expect(git(repo, "show", "HEAD:part.md")).toBe("one\ntwo");
    // The person's staged and unstaged hunks of part.md are both intact; nothing else is left over.
    expect(git(repo, "show", ":part.md")).toBe("ONE\ntwo");
    expect(fs.readFileSync(path.join(repo, "part.md"), "utf8")).toBe("ONE\nTWO\n");
    expect(git(repo, "status", "--porcelain")).toBe("MM part.md");
  });
});
