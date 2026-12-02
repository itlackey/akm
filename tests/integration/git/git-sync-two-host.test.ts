// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Two hosts share one bare remote (a filesystem-kind git bundle on each). `saveGitStash`
 * (`akm sync`) fetches before it pushes, so a remote that another host moved is brought in:
 * fast-forward when it can, a plain `git merge` otherwise. A merge that conflicts is aborted,
 * the local commit stays, and only the push is skipped.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _setWarnSinkForTests } from "../../../src/core/warn";
import { GitStashPushError, inspectGitUpstream, saveGitStash } from "../../../src/sources/providers/git";

const tempDirs: string[] = [];

function git(cwd: string, ...args: string[]): string {
  const result = spawnSync("git", ["-C", cwd, ...args], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return result.stdout.replace(/\n$/, "");
}

function tempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function configure(cwd: string): void {
  git(cwd, "config", "user.email", "test@akm.local");
  git(cwd, "config", "user.name", "akm test");
}

function commitFile(cwd: string, file: string, content: string, subject: string): void {
  fs.mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
  fs.writeFileSync(path.join(cwd, file), content);
  git(cwd, "add", file);
  git(cwd, "commit", "-m", subject);
}

/** A bare remote seeded with `shared.md`, and hosts A and B cloned from it. */
function setup(): { remote: string; a: string; b: string } {
  const remote = tempDir("akm-two-host-remote-");
  git(remote, "init", "--bare", "--initial-branch=main");
  const seed = tempDir("akm-two-host-seed-");
  git(seed, "init", "--initial-branch=main");
  configure(seed);
  git(seed, "remote", "add", "origin", remote);
  commitFile(seed, "shared.md", "one\ntwo\nthree\n", "seed");
  git(seed, "push", "-u", "origin", "main");
  const a = tempDir("akm-two-host-a-");
  const b = tempDir("akm-two-host-b-");
  for (const host of [a, b]) {
    git(host, "clone", remote, ".");
    configure(host);
  }
  return { remote, a, b };
}

const syncA = (a: string, file: string, content: string) => {
  fs.writeFileSync(path.join(a, file), content);
  return saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: [file] });
};

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

/** `fn`'s result and the warnings it gave. */
function withWarnings<T>(fn: () => T): { result: T; warnings: string[] } {
  const warnings: string[] = [];
  _setWarnSinkForTests((level, args) => {
    if (level === "warn") warnings.push(args.map(String).join(" "));
  });
  try {
    return { result: fn(), warnings };
  } finally {
    _setWarnSinkForTests(undefined);
  }
}

/** The files under `$GIT_DIR/akm/displaced/` of the checkout at `cwd`, relative to it. */
function displacedFiles(cwd: string): string[] {
  const root = path.join(cwd, ".git", "akm", "displaced");
  if (!fs.existsSync(root)) return [];
  return (fs.readdirSync(root, { recursive: true }) as string[])
    .filter((entry) => fs.statSync(path.join(root, entry)).isFile())
    .map((entry) => path.join(root, entry));
}

/** The one file displaced from `file` in the checkout at `cwd`: it keeps the name, with a UTC time appended. */
function displacedFrom(cwd: string, file: string): string {
  const moved = displacedFiles(cwd);
  expect(moved).toHaveLength(1);
  expect(path.relative(path.join(cwd, ".git", "akm", "displaced"), moved[0] as string)).toMatch(
    new RegExp(`^${file.replaceAll(".", "\\.")}\\.\\d{8}T\\d{6}\\.\\d{3}Z$`),
  );
  return moved[0] as string;
}

describe("saveGitStash across two hosts", () => {
  test("B pushed first: A fetches, merges, and pushes, so both hosts converge", () => {
    const { remote, a, b } = setup();
    commitFile(b, "from-b.md", "b\n", "host B change");
    git(b, "push", "origin", "main");

    const result = syncA(a, "from-a.md", "a\n");

    expect(result).toMatchObject({ committed: true, pushed: true, skipped: false });
    expect(result.reason).toBeUndefined();
    expect(fs.readFileSync(path.join(a, "from-b.md"), "utf8")).toBe("b\n");
    expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
    const subjects = git(remote, "log", "--format=%s", "main");
    expect(subjects).toContain("host A sync");
    expect(subjects).toContain("host B change");

    // B picks A's change up with its own sync, which has nothing to commit.
    const second = saveGitStash(undefined, "host B sync", true, { repoDir: b });
    expect(second).toMatchObject({ committed: false, pushed: false });
    expect(fs.readFileSync(path.join(b, "from-a.md"), "utf8")).toBe("a\n");
  });

  test("a different file edited on both hosts merges cleanly", () => {
    const { remote, a, b } = setup();
    commitFile(b, "b-only.md", "b\n", "host B change");
    git(b, "push", "origin", "main");
    commitFile(a, "a-local.md", "a\n", "host A earlier commit");

    const result = syncA(a, "run.md", "run\n");

    expect(result).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
    expect(git(remote, "log", "--format=%s", "main")).toContain("host A earlier commit");
  });

  test("fast-forward only: a clean host B receives A's push without committing anything", () => {
    const { remote, a, b } = setup();
    commitFile(a, "from-a.md", "a\n", "host A change");
    git(a, "push", "origin", "main");
    const before = git(b, "rev-parse", "HEAD");

    const result = saveGitStash(undefined, "host B sync", true, { repoDir: b });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.output).toContain("fast-forward");
    expect(git(b, "rev-parse", "HEAD")).toBe(git(remote, "rev-parse", "main"));
    expect(git(b, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(b, "status", "--porcelain")).toBe("");
  });

  test("conflicting edit: the merge is aborted, the local commit stays, only the push is skipped", () => {
    const { remote, a, b } = setup();
    commitFile(b, "shared.md", "one\nTWO FROM B\nthree\n", "host B edits shared");
    git(b, "push", "origin", "main");
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = syncA(a, "shared.md", "one\nTWO FROM A\nthree\n");

    expect(result).toMatchObject({ committed: true, pushed: false, skipped: false });
    expect(result.reason).toContain("not pushed:");
    expect(result.reason).toContain("conflict");
    expect(result.reason).toContain("shared.md");
    expect(git(a, "log", "-1", "--format=%s")).toBe("host A sync");
    expect(git(a, "rev-parse", "HEAD")).toBe(result.commit as string);
    expect(fs.readFileSync(path.join(a, "shared.md"), "utf8")).toBe("one\nTWO FROM A\nthree\n");
    expect(git(a, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(path.join(a, ".git", "MERGE_HEAD"))).toBe(false);
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });

  test("the remote cannot be fetched: commits and skips the push, saying so", () => {
    const { remote, a } = setup();
    git(a, "remote", "set-url", "origin", path.join(remote, "missing"));

    const result = syncA(a, "run.md", "run\n");

    expect(result).toMatchObject({ committed: true, pushed: false, skipped: false });
    expect(result.reason).toContain("not pushed:");
    expect(result.reason).toContain("fetch");
  });

  test("--no-push does not touch the remote", () => {
    const { remote, a, b } = setup();
    commitFile(b, "from-b.md", "b\n", "host B change");
    git(b, "push", "origin", "main");
    fs.writeFileSync(path.join(a, "run.md"), "run\n");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: ["run.md"], push: false });

    expect(result).toMatchObject({ committed: true, pushed: false });
    expect(fs.existsSync(path.join(a, "from-b.md"))).toBe(false);
    expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("host B change");
  });

  describe("a clean tree with a commit made earlier and never pushed", () => {
    test("is pushed, and reported as pushed", () => {
      const { remote, a } = setup();
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: true, skipped: false });
      expect(result.output).toBeTruthy();
      expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
      expect(git(a, "status", "-sb")).not.toContain("ahead");
    });

    test("is pushed with the paths-scoped form the improve and accept callers use", () => {
      const { remote, a } = setup();
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: ["nothing-changed.md"] });

      expect(result).toMatchObject({ committed: false, pushed: true });
      expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
    });

    test("is pushed after a merge brings in another host's commit", () => {
      const { remote, a, b } = setup();
      commitFile(b, "from-b.md", "b\n", "host B change");
      git(b, "push", "origin", "main");
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: true });
      expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
      expect(git(remote, "log", "--format=%s", "main")).toContain("committed outside akm sync");
    });

    test("--no-push (push: false) leaves it unpushed", () => {
      const { remote, a } = setup();
      const remoteBefore = git(remote, "rev-parse", "main");
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, push: false });

      expect(result).toMatchObject({ committed: false, pushed: false });
      expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
    });

    test("a read-only bundle leaves it unpushed", () => {
      const { remote, a } = setup();
      const remoteBefore = git(remote, "rev-parse", "main");
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      const result = saveGitStash(undefined, "host A sync", false, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: false });
      expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
    });

    test("a branch with no upstream is left alone", () => {
      const { remote, a } = setup();
      const remoteBefore = git(remote, "rev-parse", "main");
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");
      git(a, "branch", "--unset-upstream");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
    });

    test("a detached HEAD is left alone and does not throw", () => {
      const { remote, a } = setup();
      const remoteBefore = git(remote, "rev-parse", "main");
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");
      git(a, "checkout", "--detach");

      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
    });

    test("a rejected push throws GitStashPushError naming the unpushed head", () => {
      const { remote, a } = setup();
      const hook = path.join(remote, "hooks", "pre-receive");
      fs.writeFileSync(hook, "#!/bin/sh\necho rejected >&2\nexit 1\n", { mode: 0o755 });
      commitFile(a, "earlier.md", "x\n", "committed outside akm sync");

      let error: unknown;
      try {
        saveGitStash(undefined, "host A sync", true, { repoDir: a });
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(GitStashPushError);
      expect((error as GitStashPushError).commit).toBe(git(a, "rev-parse", "HEAD"));
      // Nothing was committed by this call, so callers must not report a new commit.
      expect((error as GitStashPushError).committedNow).toBe(false);
    });
  });

  test("a clean tree that is not ahead pushes nothing", () => {
    const { remote, a } = setup();
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });
});

describe("saveGitStash never loses work it did not write", () => {
  test("a branch reset after akm checked it, while akm pushes, does not rewrite the remote", () => {
    const { remote, a, b } = setup();
    const seed = git(a, "rev-parse", "HEAD");
    commitFile(b, "b1.md", "b1\n", "host B first");
    commitFile(b, "b2.md", "b2\n", "host B second");
    git(b, "push", "origin", "main");
    const published = git(remote, "rev-parse", "main");
    expect(saveGitStash(undefined, "host A catches up", true, { repoDir: a }).output).toContain("fast-forward");
    // A person resets host A to the seed, behind the upstream, once akm has checked the commit it pushes: git runs the
    // pre-push hook inside akm's push.
    fs.writeFileSync(path.join(a, ".git", "hooks", "pre-push"), `#!/bin/sh\ngit reset -q --hard ${seed}\n`, {
      mode: 0o755,
    });

    const result = syncA(a, "from-a.md", "a\n");

    expect(git(a, "rev-parse", "HEAD")).toBe(seed);
    // The remote keeps B's commits: akm pushed the commit it checked, a fast-forward of them.
    expect(spawnSync("git", ["-C", remote, "merge-base", "--is-ancestor", published, "main"]).status).toBe(0);
    expect(result).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(result.commit as string);
  });

  test("a person's merge in progress is left alone: MERGE_HEAD and the staged resolution survive", () => {
    const { remote, a, b } = setup();
    commitFile(b, "shared.md", "one\nTWO FROM B\nthree\n", "host B edits shared");
    git(b, "push", "origin", "main");
    commitFile(a, "shared.md", "one\nTWO FROM A\nthree\n", "host A edits shared");
    git(a, "fetch", "origin");
    expect(spawnSync("git", ["-C", a, "merge", "origin/main"], { encoding: "utf8" }).status).not.toBe(0);
    fs.writeFileSync(path.join(a, "shared.md"), "one\nRESOLVED\nthree\n");
    fs.writeFileSync(path.join(a, "extra.md"), "extra\n");
    git(a, "add", "shared.md", "extra.md");
    const mergeHead = git(a, "rev-parse", "MERGE_HEAD");
    commitFile(b, "later.md", "later\n", "host B later");
    git(b, "push", "origin", "main");
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: ["nothing-changed.md"] });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toContain("not pushed:");
    expect(result.reason).toContain("merge is in progress");
    expect(git(a, "rev-parse", "MERGE_HEAD")).toBe(mergeHead);
    expect(fs.readFileSync(path.join(a, "shared.md"), "utf8")).toBe("one\nRESOLVED\nthree\n");
    expect(git(a, "diff", "--cached", "--name-only").split("\n")).toEqual(["extra.md", "shared.md"]);
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });

  describe("an upstream rewritten (force-pushed) after B fetched it", () => {
    /**
     * A publishes a leaked secret, B pulls it, then A scrubs it from history with a force-push whose replacement
     * commit writes `content` to `file`. B has not fetched since, so its tracking ref still names the dropped commit.
     */
    function leakAndScrub(remote: string, a: string, b: string, file = "scrubbed.md", content = "clean\n") {
      const seed = git(a, "rev-parse", "HEAD");
      commitFile(a, "leak.env", "secret\n", "leaked secret");
      git(a, "push", "origin", "main");
      const dropped = git(remote, "rev-parse", "main");
      git(b, "pull", "--ff-only");
      git(a, "reset", "--hard", seed);
      commitFile(a, file, content, "replacement without the leak");
      git(a, "push", "--force", "origin", "main");
      return { dropped, rewritten: git(remote, "rev-parse", "main") };
    }

    const syncB = (b: string) =>
      saveGitStash(undefined, "host B sync", true, { repoDir: b, paths: ["nothing-changed.md"] });
    const contains = (cwd: string, ancestor: string, rev: string) =>
      spawnSync("git", ["-C", cwd, "merge-base", "--is-ancestor", ancestor, rev]).status === 0;
    /** HEAD, the branch, the index and the working tree, to show a refused sync changed none of them. */
    const snapshot = (cwd: string) => ({
      head: git(cwd, "rev-parse", "HEAD"),
      branch: git(cwd, "symbolic-ref", "HEAD"),
      index: git(cwd, "ls-files", "--stage"),
      status: git(cwd, "status", "--porcelain"),
      shared: fs.readFileSync(path.join(cwd, "shared.md"), "utf8"),
    });
    const rebaseInProgress = (cwd: string) =>
      ["rebase-merge", "rebase-apply"].some((dir) => fs.existsSync(path.join(cwd, ".git", dir)));

    test("B's own commit is replayed onto the rewritten history and pushed; the dropped commit is gone", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b);
      commitFile(b, "b-local.md", "b\n", "host B local commit");

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: true, skipped: false });
      expect(result.reason).toBeUndefined();
      expect(git(remote, "log", "--format=%s", "main").split("\n")).toEqual([
        "host B local commit",
        "replacement without the leak",
        "seed",
      ]);
      expect(git(remote, "rev-parse", "main~1")).toBe(rewritten);
      expect(git(b, "rev-parse", "HEAD")).toBe(git(remote, "rev-parse", "main"));
      expect(contains(remote, dropped, "main")).toBe(false);
      expect(contains(b, dropped, "HEAD")).toBe(false);
      expect(fs.existsSync(path.join(b, "leak.env"))).toBe(false);
      expect(git(b, "status", "--porcelain")).toBe("");
    });

    test("with no commits of its own, B's branch moves to the rewritten head and nothing is pushed", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b);

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toBeUndefined();
      expect(git(b, "rev-parse", "HEAD")).toBe(rewritten);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);
      expect(contains(b, dropped, "HEAD")).toBe(false);
      expect(fs.existsSync(path.join(b, "leak.env"))).toBe(false);
    });

    test("a commit the sync makes is replayed, and the result names the replayed commit it pushed", () => {
      const { remote, a, b } = setup();
      const { rewritten } = leakAndScrub(remote, a, b);
      fs.writeFileSync(path.join(b, "run.md"), "run\n");

      const result = saveGitStash(undefined, "host B sync", true, { repoDir: b, paths: ["run.md"] });

      expect(result).toMatchObject({ committed: true, pushed: true, skipped: false });
      expect(result.commit).toBe(git(remote, "rev-parse", "main"));
      expect(git(remote, "rev-parse", "main~1")).toBe(rewritten);
      expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("host B sync");
    });

    test("a rejected push after the replay names the replayed commit", () => {
      const { remote, a, b } = setup();
      leakAndScrub(remote, a, b);
      fs.writeFileSync(path.join(remote, "hooks", "pre-receive"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
      fs.writeFileSync(path.join(b, "run.md"), "run\n");

      let error: unknown;
      try {
        saveGitStash(undefined, "host B sync", true, { repoDir: b, paths: ["run.md"] });
      } catch (caught) {
        error = caught;
      }

      expect(error).toBeInstanceOf(GitStashPushError);
      expect((error as GitStashPushError).commit).toBe(git(b, "rev-parse", "HEAD"));
      expect(git(b, "log", "-1", "--format=%s")).toBe("host B sync");
    });

    test("an ignored local file the rewritten history would overwrite is moved aside byte for byte, and the rebase proceeds", () => {
      const { remote, a, b } = setup();
      fs.appendFileSync(path.join(b, ".git", "info", "exclude"), "media/\n");
      fs.mkdirSync(path.join(b, "media"));
      const local = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a]);
      fs.writeFileSync(path.join(b, "media", "r.png"), local);
      const { rewritten } = leakAndScrub(remote, a, b, "media/r.png", "from upstream\n");

      const { result, warnings } = withWarnings(() => syncB(b));

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toBeUndefined();
      expect(git(b, "rev-parse", "HEAD")).toBe(rewritten);
      expect(fs.readFileSync(path.join(b, "media", "r.png"), "utf8")).toBe("from upstream\n");
      const moved = displacedFrom(b, "media/r.png");
      expect(fs.readFileSync(moved).equals(local)).toBe(true);
      expect(warnings).toEqual([expect.stringContaining(`moved media/r.png to ${moved}`)]);
    });

    test("a commit that conflicts with the rewritten history is kept unchanged, and every sync is refused until B rebases it", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b, "shared.md", "one\nTWO FROM A\nthree\n");
      commitFile(b, "shared.md", "one\nTWO FROM B\nthree\n", "host B local commit");
      const before = snapshot(b);

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toContain("not pushed:");
      expect(result.reason).toContain("conflict");
      expect(result.reason).toContain("shared.md");
      expect(snapshot(b)).toEqual(before);
      expect(rebaseInProgress(b)).toBe(false);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);

      // The next sync tries again and is refused the same way: nothing is merged.
      const again = syncB(b);
      expect(again).toMatchObject({ committed: false, pushed: false });
      expect(again.reason).toContain("conflict");
      expect(snapshot(b)).toEqual(before);
      expect(rebaseInProgress(b)).toBe(false);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);

      // B rebases its commit by hand, resolving the conflict; the next sync pushes it.
      git(b, "fetch", "origin");
      expect(spawnSync("git", ["-C", b, "rebase", "--onto", "origin/main", dropped]).status).not.toBe(0);
      fs.writeFileSync(path.join(b, "shared.md"), "one\nRESOLVED\nthree\n");
      git(b, "add", "shared.md");
      const proceed = spawnSync("git", ["-C", b, "rebase", "--continue"], {
        env: { ...process.env, GIT_EDITOR: "true" },
      });
      expect(proceed.status).toBe(0);
      const reconciled = syncB(b);
      expect(reconciled).toMatchObject({ committed: false, pushed: true });
      expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("host B local commit");
      expect(contains(remote, rewritten, "main")).toBe(true);
      expect(contains(remote, dropped, "main")).toBe(false);
    });

    test("uncommitted changes to a tracked file refuse the sync and are kept; once committed, the next sync rebases and pushes", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b);
      fs.writeFileSync(path.join(b, "shared.md"), "one\nTWO UNCOMMITTED\nthree\n");
      const before = snapshot(b);
      const diffBefore = git(b, "diff");

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toContain("not pushed:");
      expect(result.reason).toMatch(/uncommitted|unstaged/);
      expect(snapshot(b)).toEqual(before);
      expect(git(b, "diff")).toBe(diffBefore);
      expect(rebaseInProgress(b)).toBe(false);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);

      git(b, "commit", "-am", "host B commits its change");
      const next = syncB(b);

      expect(next).toMatchObject({ committed: false, pushed: true });
      expect(git(remote, "log", "-1", "--format=%s", "main")).toBe("host B commits its change");
      expect(git(remote, "rev-parse", "main~1")).toBe(rewritten);
      expect(contains(remote, dropped, "main")).toBe(false);
      expect(fs.readFileSync(path.join(b, "shared.md"), "utf8")).toBe("one\nTWO UNCOMMITTED\nthree\n");
    });

    /** B's sync after the rewrite has already been fetched: B's commit is on the rewritten head, the dropped one is not. */
    function expectReplayedOnly(remote: string, b: string, dropped: string, rewritten: string) {
      const result = syncB(b);
      expect(result).toMatchObject({ committed: false, pushed: true, skipped: false });
      expect(result.reason).toBeUndefined();
      expect(git(remote, "log", "--format=%s", "main").split("\n")).toEqual([
        "host B local commit",
        "replacement without the leak",
        "seed",
      ]);
      expect(git(remote, "rev-parse", "main~1")).toBe(rewritten);
      expect(contains(remote, dropped, "main")).toBe(false);
      expect(fs.existsSync(path.join(b, "leak.env"))).toBe(false);
    }

    test("a person's git fetch after the rewrite does not hide it from B's sync", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b);
      commitFile(b, "b-local.md", "b\n", "host B local commit");
      git(b, "fetch", "origin");

      expectReplayedOnly(remote, b, dropped, rewritten);
    });

    test("the fetch akm's own write path runs after the rewrite does not hide it from B's sync", () => {
      const { remote, a, b } = setup();
      const { dropped, rewritten } = leakAndScrub(remote, a, b);
      commitFile(b, "b-local.md", "b\n", "host B local commit");
      expect(inspectGitUpstream(b)).toMatchObject({ hasRemote: true, ahead: 2, behind: 1 });

      expectReplayedOnly(remote, b, dropped, rewritten);
    });

    test("with reflogs disabled, a branch with commits the rewritten upstream lacks is refused, never merged", () => {
      const { remote, a, b } = setup();
      git(b, "config", "core.logAllRefUpdates", "false");
      fs.rmSync(path.join(b, ".git", "logs", "refs", "remotes"), { recursive: true, force: true });
      const { dropped, rewritten } = leakAndScrub(remote, a, b);
      commitFile(b, "b-local.md", "b\n", "host B local commit");
      git(b, "fetch", "origin");
      const before = snapshot(b);

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toContain("not pushed:");
      expect(result.reason).toContain("reflog");
      expect(snapshot(b)).toEqual(before);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);
      expect(contains(remote, dropped, "main")).toBe(false);
    });

    test("the replay keeps B's committer, leaves B's other branches alone and replays no merge commits", () => {
      const { remote, a, b } = setup();
      const { rewritten } = leakAndScrub(remote, a, b);
      git(b, "checkout", "-q", "-b", "side");
      commitFile(b, "side.md", "side\n", "host B side commit");
      const side = git(b, "rev-parse", "HEAD");
      git(b, "checkout", "-q", "main");
      commitFile(b, "b-local.md", "b\n", "host B local commit");
      git(b, "merge", "--no-ff", "--no-edit", "side");
      git(b, "config", "rebase.updateRefs", "true");
      git(b, "config", "rebase.rebaseMerges", "true");

      expect(syncB(b)).toMatchObject({ pushed: true });
      expect(git(remote, "log", "--merges", "--format=%H", "main")).toBe("");
      expect(git(remote, "log", "--format=%s", `${rewritten}..main`).split("\n").sort()).toEqual([
        "host B local commit",
        "host B side commit",
      ]);
      expect(git(remote, "log", "--format=%cn <%ce>", `${rewritten}..main`).split("\n")).toEqual([
        "akm test <test@akm.local>",
        "akm test <test@akm.local>",
      ]);
      expect(git(b, "rev-parse", "side")).toBe(side);
    });

    test("a commit signature that fails refuses the replay; nothing is replayed unsigned", () => {
      const { remote, a, b } = setup();
      const { rewritten } = leakAndScrub(remote, a, b);
      commitFile(b, "b-local.md", "b\n", "host B local commit");
      git(b, "config", "commit.gpgSign", "true");
      git(b, "config", "gpg.program", "false");
      const before = snapshot(b);

      const result = syncB(b);

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toContain("not pushed:");
      expect(result.reason).toContain("sign");
      expect(snapshot(b)).toEqual(before);
      expect(rebaseInProgress(b)).toBe(false);
      expect(git(remote, "rev-parse", "main")).toBe(rewritten);
    });
  });

  test("a fast-forward moves an ignored local file in its way aside instead of overwriting it", () => {
    const { a, b } = setup();
    commitFile(a, ".gitignore", "media/\n", "ignore media");
    git(a, "push", "origin", "main");
    git(b, "pull", "--ff-only");
    fs.mkdirSync(path.join(a, "media"));
    fs.writeFileSync(path.join(a, "media", "r.png"), "local only\n");
    fs.mkdirSync(path.join(b, "media"));
    fs.writeFileSync(path.join(b, "media", "r.png"), "from upstream\n");
    git(b, "add", "-f", "media/r.png");
    git(b, "commit", "-m", "host B force-adds an ignored path");
    git(b, "push", "origin", "main");
    const before = git(a, "rev-parse", "HEAD");

    const { result, warnings } = withWarnings(() => saveGitStash(undefined, "host A sync", true, { repoDir: a }));

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toBeUndefined();
    expect(git(a, "rev-parse", "HEAD")).not.toBe(before);
    expect(git(a, "rev-parse", "HEAD")).toBe(git(b, "rev-parse", "HEAD"));
    expect(fs.readFileSync(path.join(a, "media", "r.png"), "utf8")).toBe("from upstream\n");
    const moved = displacedFrom(a, "media/r.png");
    expect(fs.readFileSync(moved, "utf8")).toBe("local only\n");
    expect(warnings).toEqual([expect.stringContaining(`moved media/r.png to ${moved}`)]);
  });

  test("a merge moves an ignored local file the upstream adds aside, merges and pushes", () => {
    const { remote, a, b } = setup();
    fs.appendFileSync(path.join(a, ".git", "info", "exclude"), "media/\n");
    fs.mkdirSync(path.join(a, "media"));
    const local = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0xff, 0x0a]);
    fs.writeFileSync(path.join(a, "media", "r.png"), local);
    commitFile(a, "a-local.md", "a\n", "host A local commit");
    commitFile(b, "media/r.png", "from upstream\n", "host B adds media/r.png");
    git(b, "push", "origin", "main");
    const upstream = git(remote, "rev-parse", "main");

    const { result, warnings } = withWarnings(() => saveGitStash(undefined, "host A sync", true, { repoDir: a }));

    expect(result).toMatchObject({ committed: false, pushed: true, skipped: false });
    expect(result.reason).toBeUndefined();
    expect(git(a, "rev-parse", "HEAD^2")).toBe(upstream);
    expect(git(remote, "rev-parse", "main")).toBe(git(a, "rev-parse", "HEAD"));
    expect(fs.readFileSync(path.join(a, "media", "r.png"), "utf8")).toBe("from upstream\n");
    const moved = displacedFrom(a, "media/r.png");
    expect(fs.readFileSync(moved).equals(local)).toBe(true);
    expect(warnings).toEqual([expect.stringContaining(`moved media/r.png to ${moved}`)]);
  });

  /** A ignores `.env` and holds its own; B commits a different `.env` by force and pushes it. */
  function upstreamCommitsAnIgnoredEnv(a: string, b: string, local: string): void {
    commitFile(a, ".gitignore", ".env\n", "ignore .env");
    git(a, "push", "origin", "main");
    git(b, "pull", "--ff-only");
    fs.writeFileSync(path.join(a, ".env"), local);
    fs.writeFileSync(path.join(b, ".env"), "TOKEN=from-upstream\n");
    git(b, "add", "-f", ".env");
    git(b, "commit", "-m", "host B commits .env by mistake");
    git(b, "push", "origin", "main");
  }

  test("an ignored local file with the incoming file's bytes is deleted, and nothing is displaced", () => {
    const { a, b } = setup();
    upstreamCommitsAnIgnoredEnv(a, b, "TOKEN=from-upstream\n");

    const { result, warnings } = withWarnings(() => saveGitStash(undefined, "host A sync", true, { repoDir: a }));

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toBeUndefined();
    expect(git(a, "rev-parse", "HEAD")).toBe(git(b, "rev-parse", "HEAD"));
    expect(fs.readFileSync(path.join(a, ".env"), "utf8")).toBe("TOKEN=from-upstream\n");
    expect(displacedFiles(a)).toEqual([]);
    expect(warnings).toEqual([expect.stringContaining("deleted .env (same bytes as the incoming file)")]);
  });

  test("a displaced .env is kept out of the working tree, so the next sync never commits it", () => {
    const { remote, a, b } = setup();
    upstreamCommitsAnIgnoredEnv(a, b, "TOKEN=host-a-secret\n");

    expect(saveGitStash(undefined, "host A sync", true, { repoDir: a }).reason).toBeUndefined();
    fs.writeFileSync(path.join(a, "run.md"), "run\n");
    const next = saveGitStash(undefined, "host A sync", true, { repoDir: a });

    expect(next).toMatchObject({ committed: true, pushed: true });
    expect(fs.readFileSync(displacedFrom(a, ".env"), "utf8")).toBe("TOKEN=host-a-secret\n");
    expect(git(a, "status", "--porcelain", "--untracked-files=all")).toBe("");
    expect(git(remote, "show", "main:.env")).toBe("TOKEN=from-upstream");
    expect(git(remote, "log", "--all", "--format=", "--name-only").split("\n").filter(Boolean).sort()).toEqual([
      ".env",
      ".gitignore",
      "run.md",
      "shared.md",
    ]);
  });

  test("a move that fails blocks the sync with its reason, and the file stays where it was", () => {
    const { remote, a, b } = setup();
    upstreamCommitsAnIgnoredEnv(a, b, "TOKEN=host-a-secret\n");
    const displacedDir = path.join(a, ".git", "akm", "displaced");
    fs.mkdirSync(displacedDir, { recursive: true });
    fs.chmodSync(displacedDir, 0o500);
    const before = git(a, "rev-parse", "HEAD");
    const remoteBefore = git(remote, "rev-parse", "main");

    try {
      const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

      expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
      expect(result.reason).toContain("not pushed:");
      expect(result.reason).toContain("could not move the ignored local file .env out of the way");
      expect(result.reason).toContain("(EACCES)");
      expect(fs.readFileSync(path.join(a, ".env"), "utf8")).toBe("TOKEN=host-a-secret\n");
      expect(git(a, "rev-parse", "HEAD")).toBe(before);
      expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
    } finally {
      fs.chmodSync(displacedDir, 0o700);
    }
  });

  test("merge.autoStash does not leave conflict markers: the merge is refused and nothing is pushed", () => {
    const { remote, a, b } = setup();
    git(a, "config", "merge.autoStash", "true");
    commitFile(b, "shared.md", "one\nTWO FROM B\nthree\n", "host B edits shared");
    git(b, "push", "origin", "main");
    commitFile(a, "a-local.md", "a\n", "host A local commit");
    fs.writeFileSync(path.join(a, "shared.md"), "one\nTWO UNCOMMITTED\nthree\n");
    const before = git(a, "rev-parse", "HEAD");
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: ["nothing-changed.md"] });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toContain("not pushed:");
    expect(fs.readFileSync(path.join(a, "shared.md"), "utf8")).toBe("one\nTWO UNCOMMITTED\nthree\n");
    expect(git(a, "rev-parse", "HEAD")).toBe(before);
    expect(git(a, "stash", "list")).toBe("");
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });

  test("a commit signature that fails refuses akm's merge and leaves the working tree as it was", () => {
    const { remote, a, b } = setup();
    commitFile(b, "from-b.md", "b\n", "host B change");
    git(b, "push", "origin", "main");
    commitFile(a, "a-local.md", "a\n", "host A local commit");
    git(a, "config", "commit.gpgSign", "true");
    git(a, "config", "gpg.program", "false");
    const before = git(a, "rev-parse", "HEAD");
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toContain("sign");
    expect(git(a, "rev-parse", "HEAD")).toBe(before);
    expect(git(a, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(path.join(a, ".git", "MERGE_HEAD"))).toBe(false);
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });

  test("a failed check for ignored local files blocks the merge; it never counts as nothing ignored", () => {
    const { remote, a, b } = setup();
    // An untracked symlink where the upstream adds a folder: git check-ignore fails on a path beyond it.
    const elsewhere = tempDir("akm-two-host-elsewhere-");
    fs.symlinkSync(elsewhere, path.join(a, "data"));
    commitFile(a, "a-local.md", "a\n", "host A local commit");
    commitFile(b, "data/x.md", "x\n", "host B adds data/x.md");
    git(b, "push", "origin", "main");
    const before = git(a, "rev-parse", "HEAD");
    const remoteBefore = git(remote, "rev-parse", "main");

    const result = saveGitStash(undefined, "host A sync", true, { repoDir: a, paths: ["nothing-changed.md"] });

    expect(result).toMatchObject({ committed: false, pushed: false, skipped: false });
    expect(result.reason).toContain("could not check");
    expect(result.reason).toContain("ignored local files");
    expect(fs.readdirSync(elsewhere)).toEqual([]);
    expect(git(a, "rev-parse", "HEAD")).toBe(before);
    expect(git(remote, "rev-parse", "main")).toBe(remoteBefore);
  });
});
