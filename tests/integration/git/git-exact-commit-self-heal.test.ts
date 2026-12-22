// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `syncBundle` (`akm sync`, write boundaries, improve) never needs a person to clear the index for it:
 *  - the real index takes the committed paths before the branch moves: a held `index.lock` commits nothing and the next
 *    run retries; a run stopped between the two leaves staged work equal to the working tree, which the next run commits.
 *  - a person staged a path the commit includes: a fully staged path is committed as staged, a partially staged one is
 *    left out, named in the result and warned about, and their index is left as it was.
 */

import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { _setWarnSinkForTests } from "../../../src/core/warn";
import { formatSyncPlain } from "../../../src/output/text/command-format";
import { _setGitExactCommitHookForTests } from "../../../src/sources/providers/git";
import { runCliCapture } from "../../_helpers/cli";
import { syncDir } from "../../_helpers/git-sync";
import { withEnv, withEnvSync } from "../../_helpers/sandbox";
import { overrideSeam, withSeam } from "../../_helpers/seams";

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

const sync = (repo: string, message: string) => syncDir(message, true, { repoDir: repo });

/** `akm <args>` in-process, with `repo` as the writable default bundle and scratch config, cache, data and state. */
function runAkmSync(repo: string, args: string[]) {
  const config = tempDir("akm-self-heal-config-");
  fs.mkdirSync(path.join(config, "akm"));
  fs.writeFileSync(
    path.join(config, "akm", "config.json"),
    JSON.stringify({
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { main: { path: repo, writable: true } },
      defaultBundle: "main",
    }),
  );
  return withEnv(
    {
      AKM_BUNDLE_DIR: repo,
      XDG_CONFIG_HOME: config,
      XDG_CACHE_HOME: tempDir("akm-self-heal-cache-"),
      XDG_DATA_HOME: tempDir("akm-self-heal-data-"),
      XDG_STATE_HOME: tempDir("akm-self-heal-state-"),
    },
    () => runCliCapture(args),
  );
}

/** Every warning `warn()` emits during the test. */
function captureWarnings(): string[] {
  const warnings: string[] = [];
  overrideSeam(_setWarnSinkForTests, (_level, args) => warnings.push(args.join(" ")));
  return warnings;
}

describe("the real index is updated before the branch moves", () => {
  test("index.lock held by another git process: nothing is committed or changed, and the next sync commits", () => {
    const { remote, repo } = setup({ "f.md": "one\n" });
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    const seed = git(repo, "rev-parse", "HEAD");
    const indexBefore = git(repo, "ls-files", "--stage", "--", "f.md");
    const lock = path.join(repo, ".git", "index.lock");
    fs.writeFileSync(lock, "");

    expect(() => sync(repo, "akm first")).toThrow(/Cannot update the Git index .*index\.lock.*nothing was committed/s);
    expect(git(repo, "rev-parse", "HEAD")).toBe(seed);
    expect(git(remote, "rev-parse", "main")).toBe(seed);
    expect(git(repo, "ls-files", "--stage", "--", "f.md")).toBe(indexBefore);
    expect(fs.readFileSync(path.join(repo, "f.md"), "utf8")).toBe("two\n");
    fs.rmSync(lock);

    const second = sync(repo, "akm second");

    expect(second).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(second.commit as string);
    expect(git(repo, "show", "HEAD:f.md")).toBe("two");
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("a GIT_INDEX_FILE exported by a hook: the commit stages through its own index into the bundle's, and the hook's index is untouched", () => {
    const { remote, repo } = setup({ "f.md": "one\n" });
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    const hook = tempDir("akm-self-heal-hook-");
    git(hook, "init", "-q");
    const hookIndex = path.join(hook, ".git", "index");

    const result = withEnvSync({ GIT_INDEX_FILE: hookIndex }, () => sync(repo, "akm under a hook"));

    expect(result).toMatchObject({ committed: true, pushed: true });
    expect(git(remote, "rev-parse", "main")).toBe(result.commit ?? "no commit");
    expect(git(repo, "show", "HEAD:f.md")).toBe("two");
    expect(git(repo, "status", "--porcelain")).toBe("");
    expect(fs.existsSync(hookIndex)).toBe(false);
  });

  test("plain-text `akm sync` with index.lock held fails and names the reason", async () => {
    const { repo } = setup({ "f.md": "one\n" });
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    const seed = git(repo, "rev-parse", "HEAD");
    fs.writeFileSync(path.join(repo, ".git", "index.lock"), "");

    const result = await runAkmSync(repo, ["sync", "--format", "text"]);

    expect(result.code).not.toBe(0);
    expect(`${result.stdout}${result.stderr}`).toMatch(/Cannot update the Git index .*nothing was committed/s);
    expect(`${result.stdout}${result.stderr}`).not.toContain("no changes");
    expect(git(repo, "rev-parse", "HEAD")).toBe(seed);
  });

  test("a run stopped between the index update and update-ref: the next sync commits those paths", async () => {
    const { remote, repo } = setup({ "f.md": "one\n", "gone.md": "gone\n" });
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    fs.writeFileSync(path.join(repo, "new.md"), "new\n");
    fs.rmSync(path.join(repo, "gone.md"));
    const seed = git(repo, "rev-parse", "HEAD");
    const stop = () => {
      throw new Error("akm stopped");
    };

    await withSeam(_setGitExactCommitHookForTests, stop, () => {
      expect(() => sync(repo, "akm stopped")).toThrow("akm stopped");
    });
    expect(git(repo, "rev-parse", "HEAD")).toBe(seed);
    // The index holds exactly the working tree: ordinary staged work.
    expect(git(repo, "status", "--porcelain").split("\n").sort()).toEqual(["A  new.md", "D  gone.md", "M  f.md"]);

    const next = sync(repo, "akm next");

    expect(next).toMatchObject({ committed: true, pushed: true });
    expect(next.partiallyStaged).toBeUndefined();
    expect(git(remote, "rev-parse", "main")).toBe(next.commit as string);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD").split("\n").sort()).toEqual([
      "f.md",
      "gone.md",
      "new.md",
    ]);
    expect(git(repo, "status", "--porcelain")).toBe("");
  });

  test("a stale index left by an older akm is not committed: its paths are left out, named and warned about", () => {
    const { remote, repo } = setup({ "f.md": "one\n", "gone.md": "gone\n" });
    // An older akm committed f.md, new.md and the deletion of gone.md, then never reset the real index.
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");
    fs.writeFileSync(path.join(repo, "new.md"), "new\n");
    fs.rmSync(path.join(repo, "gone.md"));
    git(repo, "add", "-A");
    git(repo, "-c", "user.name=akm", "-c", "user.email=akm@local", "commit", "-m", "akm commit");
    git(repo, "read-tree", "HEAD^");
    const staleIndex = git(repo, "ls-files", "--stage");
    fs.writeFileSync(path.join(repo, "g.md"), "g\n");
    const warnings = captureWarnings();

    const result = sync(repo, "akm next");

    expect(result).toMatchObject({ committed: true, pushed: true });
    expect(result.partiallyStaged?.sort()).toEqual(["f.md", "gone.md", "new.md"]);
    expect(warnings.join("\n")).toMatch(/left out .*f\.md.*: partly staged; commit or unstage them/);
    expect(git(remote, "rev-parse", "main")).toBe(result.commit as string);
    expect(git(repo, "show", "--name-only", "--format=", "HEAD")).toBe("g.md");
    // The stale entries are still there, untouched, apart from g.md now committed.
    expect(git(repo, "ls-files", "--stage", "--", "f.md", "gone.md", "new.md")).toBe(
      staleIndex
        .split("\n")
        .filter((line) => /\t(f|gone|new)\.md$/.test(line))
        .join("\n"),
    );
  });
});

describe("plain-text `akm sync` says why a push did not happen", () => {
  test("with a branch origin does not have: after a commit, and on a later sync with nothing new", async () => {
    const { remote, repo } = setup({ "f.md": "one\n" });
    git(repo, "checkout", "-q", "-b", "topic");
    const published = git(remote, "rev-parse", "main");
    fs.writeFileSync(path.join(repo, "f.md"), "two\n");

    const first = await runAkmSync(repo, ["sync", "--format", "text"]);
    const again = await runAkmSync(repo, ["sync", "--format", "text"]);

    expect(first.stdout.trim()).toBe("sync: primary bundle — committed — not pushed: topic is not on origin");
    expect(again.stdout.trim()).toBe("sync: primary bundle — not pushed: topic is not on origin");
    expect(git(remote, "rev-parse", "main")).toBe(published);
  });
});

describe("a path a person staged", () => {
  test("a fully staged path is committed, a partially staged one is left out, named and warned about", () => {
    const { remote, repo } = setup({ "full.md": "a\n", "part.md": "one\ntwo\n", "plain.md": "p\n" });
    fs.writeFileSync(path.join(repo, "full.md"), "a staged\n");
    git(repo, "add", "full.md");
    fs.writeFileSync(path.join(repo, "part.md"), "ONE\ntwo\n");
    git(repo, "add", "part.md");
    fs.writeFileSync(path.join(repo, "part.md"), "ONE\nTWO\n");
    fs.writeFileSync(path.join(repo, "plain.md"), "p edited\n");
    const warnings = captureWarnings();

    const result = sync(repo, "akm sync");

    expect(result).toMatchObject({ committed: true, pushed: true, partiallyStaged: ["part.md"] });
    expect(warnings).toEqual([
      `warning: Git bundle (${repo}): left out part.md: partly staged; commit or unstage them`,
    ]);
    expect(formatSyncPlain({ ...result })).toBe(
      "sync: primary bundle — committed — pushed — left out (partly staged): part.md",
    );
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
