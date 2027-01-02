// INTEGRATION TEST — real git repositories on disk, a real git daemon, and the real CLI.
//
// `pullBundle` is the one way akm brings a git bundle's checkout up to date in place, for a git bundle, a registry
// install and a path bundle alike: a person's operations and detached HEADs, the branch it fetches, and dirty files that
// already hold what the upstream brings.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { collectBundleCheckoutsCheck } from "../../../src/commands/health/bundle-checkouts-check";
import { akmUpdate } from "../../../src/commands/sources/installed-stashes";
import { loadConfig, saveConfig } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { inspectWriteTarget } from "../../../src/core/write-source";
import { getCachePaths, parseGitRepoUrl } from "../../../src/sources/providers/git";
import { publishBundle, pullBundle, pushBundle } from "../../../src/sources/providers/git-pull";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
import { syncDir } from "../../_helpers/git-sync";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let bare: string;

function git(args: string[]): string {
  const result = spawnSync("git", ["-c", "user.name=AKM Test", "-c", "user.email=akm@example.test", ...args], {
    encoding: "utf8",
  });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

/** Commit `file` with `text` in `dir`, and push it when `push`; returns the commit. */
function commit(dir: string, file: string, text: string, push = false): string {
  fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
  fs.writeFileSync(path.join(dir, file), text);
  git(["-C", dir, "add", "-A"]);
  git(["-C", dir, "commit", "-q", "-m", `write ${file}`]);
  if (push) git(["-C", dir, "push", "-q", "origin", "HEAD:main"]);
  return git(["-C", dir, "rev-parse", "HEAD"]);
}

/** A clone of the bare origin at `name` under the sandbox. */
function clone(name: string): string {
  const dir = path.join(storage.root, name);
  git(["clone", "-q", bare, dir]);
  return dir;
}

/** Push one commit to the origin from a clone of its own. */
function pushUpstream(file: string, text: string): string {
  return commit(clone(`upstream-${Math.random().toString(36).slice(2)}`), file, text, true);
}

async function bundleCli(...args: string[]) {
  return withTTY(false, () => runCliCapture(["bundle", ...args, "--format=json"]));
}

async function cli(...args: string[]) {
  return withTTY(false, () => runCliCapture([...args, "--format=json"]));
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  bare = path.join(storage.root, "remote.git");
  git(["init", "-q", "--bare", "--initial-branch=main", bare]);
  const seed = path.join(storage.root, "seed");
  git(["init", "-q", "--initial-branch=main", seed]);
  git(["-C", seed, "remote", "add", "origin", bare]);
  commit(seed, "knowledge/hello.md", "---\ndescription: hello\n---\n\n# Hello\n", true);
});

afterEach(() => storage.cleanup());

describe("pullBundle", () => {
  test.each([
    ["scope.env", "scope.env"],
    ["env/scope.env", "env"],
    ["env", "env/scope.env"],
  ])("a true merge protects ignored %s from incoming %s", (local, incoming) => {
    const repoDir = clone("checkout");
    const head = commit(repoDir, ".gitignore", `${local}\n`);
    fs.mkdirSync(path.dirname(path.join(repoDir, local)), { recursive: true });
    fs.writeFileSync(path.join(repoDir, local), "private");
    pushUpstream(incoming, "public");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(local);
    expect(fs.readFileSync(path.join(repoDir, local), "utf8")).toBe("private");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
  });

  test("a blocked fast-forward restores staging even when another edit matches upstream", () => {
    const repoDir = clone("checkout");
    const peer = clone("peer");
    commit(peer, "knowledge/hello.md", "identical");
    commit(peer, "blocked", "incoming", true);
    fs.writeFileSync(path.join(repoDir, "knowledge/hello.md"), "identical");
    fs.writeFileSync(path.join(repoDir, "blocked"), "mine");
    fs.writeFileSync(path.join(repoDir, "draft"), "staged");
    git(["-C", repoDir, "add", "draft"]);
    fs.writeFileSync(path.join(repoDir, "draft"), "unstaged");
    const before = git(["-C", repoDir, "ls-files", "--stage"]);

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/blocked/);
    expect(git(["-C", repoDir, "ls-files", "--stage"])).toBe(before);
    expect(fs.readFileSync(path.join(repoDir, "draft"), "utf8")).toBe("unstaged");
    expect(fs.readFileSync(path.join(repoDir, "blocked"), "utf8")).toBe("mine");
  });

  test.each(["checkout -qb other", "reset -q --hard HEAD~1"])(
    "sync refuses a checkout changed during fetch by %s",
    (command) => {
      const repoDir = clone("checkout");
      commit(repoDir, "private", "mine");
      const remote = pushUpstream("theirs", "upstream");
      // Git runs this command in the checkout before serving the bare remote.
      git(["-C", repoDir, "config", "remote.origin.uploadpack", `git ${command} && git-upload-pack`]);
      const result = publishBundle({ name: "b", repoDir, writable: true, path: true });
      expect(result).toMatchObject({ reason: expect.stringContaining("changed during fetch") });
      expect(fs.existsSync(path.join(repoDir, "theirs"))).toBe(false);
      expect(git(["--git-dir", bare, "branch", "--format=%(refname:short)"])).toBe("main");
      expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(remote);
    },
  );

  test.each([true, false])("sync does not publish a later commit from a post-merge hook (diverged=%s)", (diverged) => {
    const repoDir = clone("checkout");
    if (diverged) commit(repoDir, "private", "mine");
    const remote = pushUpstream("theirs", "upstream");
    fs.writeFileSync(
      path.join(repoDir, ".git", "hooks", "post-merge"),
      "#!/bin/sh\ngit -c user.name=test -c user.email=test@example.org commit --allow-empty -qm draft\n",
      { mode: 0o755 },
    );
    const result = publishBundle({ name: "b", repoDir, writable: true, path: true });
    expect(git(["-C", repoDir, "log", "-1", "--format=%s"])).toBe("draft");
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(remote);
    expect(result.publication).toBe("integration-failed");
  });

  test("a repository named origin cannot stand in for a missing remote", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "remote", "remove", "origin"]);
    git(["-C", repoDir, "init", "-q", "--bare", "origin"]);
    expect(() => pushBundle({ name: "b", repoDir, writable: true, path: true })).toThrow(/no origin/);
    expect(git(["-C", repoDir, "--git-dir", "origin", "branch"])).toBe("");
  });

  test("push only sends the branch even with push.followTags enabled", () => {
    const repoDir = clone("checkout");
    commit(repoDir, "mine", "mine");
    git(["-C", repoDir, "tag", "-a", "draft", "-m", "draft"]);
    git(["-C", repoDir, "config", "push.followTags", "true"]);
    expect(pushBundle({ name: "b", repoDir, writable: true }).pushed).toBe(true);
    expect(git(["--git-dir", bare, "tag"])).toBe("");
  });

  test.each([
    ["merge.ff", "only"],
    ["branch.main.mergeOptions", "--no-commit"],
    ["branch.main.mergeOptions", "--squash"],
  ])("a divergent merge commits both parents despite %s=%s", (key, value) => {
    const repoDir = clone("checkout");
    const own = commit(repoDir, "mine", "mine");
    const remote = pushUpstream("theirs", "upstream");
    git(["-C", repoDir, "config", key, value]);
    expect(pullBundle({ name: "b", repoDir, writable: true })).toEqual({ outcome: "merged" });
    expect(git(["-C", repoDir, "log", "-1", "--format=%P"])).toBe(`${own} ${remote}`);
  });

  test("a standalone push refuses stale history, then publishes the merge without committing drafts", () => {
    const repoDir = clone("checkout");
    const target = { name: "b", repoDir, writable: true };
    commit(repoDir, "one", "1");
    const head = commit(repoDir, "two", "2");
    fs.writeFileSync(path.join(repoDir, "draft"), "unstaged");
    const remote = pushUpstream("theirs", "theirs");

    expect(() => pushBundle(target)).toThrow(/git push failed/);
    expect(() => pullBundle({ ...target, fastForwardOnly: true })).toThrow(/diverged/);
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
    expect(pullBundle(target)).toEqual({ outcome: "merged" });
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(remote);
    expect(pushBundle(target).pushed).toBe(true);
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(git(["-C", repoDir, "rev-parse", "HEAD"]));
    expect(git(["-C", repoDir, "status", "--porcelain"])).toBe("?? draft");
    expect(pushBundle(target).pushed).toBe(false);
  });

  test("a dirty tracked file already holding the upstream's bytes is staged, then fast-forwarded", () => {
    const repoDir = clone("checkout");
    const upstream = pushUpstream("knowledge/hello.md", "the same edit\n");
    fs.writeFileSync(path.join(repoDir, "knowledge", "hello.md"), "the same edit\n");

    pullBundle({ name: "b", repoDir, writable: true });
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(upstream);
    expect(git(["-C", repoDir, "status", "--porcelain"])).toBe("");
  });

  test.each(["true", "false"])(
    "a dirty tracked file refuses incoming changes even with merge.autoStash=%s",
    (setting) => {
      const repoDir = clone("checkout");
      git(["-C", repoDir, "config", "merge.autoStash", setting]);
      const head = git(["-C", repoDir, "rev-parse", "HEAD"]);
      pushUpstream("knowledge/hello.md", "upstream\n");
      fs.writeFileSync(path.join(repoDir, "knowledge", "hello.md"), "mine\n");

      expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/would be overwritten/);
      expect(fs.readFileSync(path.join(repoDir, "knowledge", "hello.md"), "utf8")).toBe("mine\n");
      expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
    },
  );

  test("a bisect in progress is the person's: refused and left alone", () => {
    const repoDir = clone("checkout");
    commit(repoDir, "a.md", "a\n");
    git(["-C", repoDir, "bisect", "start", "HEAD", "HEAD~1"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/bisect/);
    expect(fs.existsSync(path.join(repoDir, ".git", "BISECT_LOG"))).toBe(true);
  });

  test("a detached HEAD is refused and left alone", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "checkout", "-q", "--detach", "main"]);
    const head = git(["-C", repoDir, "rev-parse", "HEAD"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/HEAD is detached/);
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
    expect(spawnSync("git", ["-C", repoDir, "symbolic-ref", "-q", "HEAD"]).status).toBe(1);
  });

  test("a branch with no upstream is pulled from origin, its config untouched; an unreachable origin is transient", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "branch", "--unset-upstream"]);
    const upstream = pushUpstream("b.md", "b\n");

    pullBundle({ name: "b", repoDir, writable: true });
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(upstream);
    expect(spawnSync("git", ["-C", repoDir, "config", "--get", "branch.main.merge"]).status).toBe(1);

    fs.renameSync(bare, `${bare}.gone`);
    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(
      expect.objectContaining({ kind: "transient", code: "GIT_REMOTE_UNREACHABLE" }),
    );
  });

  test("a git bundle's checkout on another branch than it follows is refused and left alone", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "checkout", "-q", "-b", "feature"]);
    git(["-C", repoDir, "push", "-q", "origin", "feature"]);
    const head = git(["-C", repoDir, "rev-parse", "HEAD"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(
      expect.objectContaining({
        kind: "config",
        code: "SOURCE_HAS_LOCAL_WORK",
        message: expect.stringContaining("is on branch feature; the bundle follows main"),
      }),
    );
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
    // A locator naming the branch makes it the followed one; a path bundle follows whatever is checked out.
    expect(pullBundle({ name: "b", repoDir, writable: true, ref: "feature" })).toEqual({ outcome: "unchanged" });
    expect(pullBundle({ name: "b", repoDir, writable: true, path: true })).toEqual({ outcome: "unchanged" });
  });
});

describe("akm bundle update", () => {
  let daemon: GitDaemon;
  let gitUrl = "";

  beforeEach(() => {
    daemon = startGitDaemon(storage.root, "remote.git");
    gitUrl = `${daemon.baseUrl}/remote.git`;
  });

  afterEach(() => daemon.stop());

  test("explicit pull requires a Git checkout and only merges writable bundles", async () => {
    const dir = clone("readonly");
    saveConfig({
      semanticSearchMode: "off",
      bundles: { ro: { path: dir, writable: false }, files: { path: path.join(storage.root, "files") } },
    });
    await expect(akmUpdate({ target: "ro", pull: "merge" })).rejects.toThrow("requires a writable bundle");
    await expect(akmUpdate({ target: "files", pull: "ff-only" })).rejects.toThrow("requires a git-backed bundle");
  });

  test("pulls a path bundle whose directory is a git checkout", async () => {
    const dir = clone("mine");
    saveConfig({ semanticSearchMode: "off", bundles: { mine: { path: dir } } });
    pushUpstream("knowledge/new.md", "---\ndescription: new\n---\n\n# New\n");

    const result = await bundleCli("update", "mine");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).plainSynced).toEqual([expect.objectContaining({ id: "mine" })]);
    expect(fs.existsSync(path.join(dir, "knowledge", "new.md"))).toBe(true);
  }, 60_000);

  test("skips a path bundle with no origin, fails a detached one, and pulls one whose branch has no upstream", async () => {
    const local = path.join(storage.root, "local");
    git(["init", "-q", "--initial-branch=main", local]);
    commit(local, "knowledge/a.md", "# A\n");
    const release = clone("release");
    git(["-C", release, "checkout", "-q", "--detach"]);
    const untracked = clone("untracked");
    git(["-C", untracked, "branch", "--unset-upstream"]);
    const bundles = { local: { path: local }, release: { path: release }, untracked: { path: untracked } };
    saveConfig({ semanticSearchMode: "off", bundles });
    const upstream = pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "--all");
    expect(result.code, result.stderr).toBe(1);
    expect(JSON.parse(result.stdout).skipped).toEqual([
      expect.objectContaining({ id: "local", status: "skipped", reason: "local-only" }),
      expect.objectContaining({ id: "release", status: "failed", reason: expect.stringContaining("HEAD is detached") }),
    ]);
    expect(git(["-C", untracked, "rev-parse", "HEAD"])).toBe(upstream);
  }, 60_000);

  test("bundle add refuses a checkout with a detached HEAD and writes nothing to config", async () => {
    const dir = clone("release");
    git(["-C", dir, "checkout", "-q", "--detach"]);
    saveConfig({ semanticSearchMode: "off" });

    const result = await bundleCli("add", dir);
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(`${dir} is a git checkout with a detached HEAD; check out a branch first`);
    expect(loadConfig().bundles ?? {}).toEqual({});
  }, 60_000);

  test("a writable git bundle whose branch has no upstream is pulled", async () => {
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb", "--writable")).code).toBe(0);
    const own = path.join(getDataDir(), "bundles", "gb");
    git(["-C", own, "branch", "--unset-upstream"]);
    const upstream = pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "gb");
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", own, "rev-parse", "HEAD"])).toBe(upstream);
  }, 60_000);

  test("--all fails a git bundle checked out on another branch, names why, still updates the others, and exits 1", async () => {
    const own = path.join(getDataDir(), "bundles", "gb");
    fs.mkdirSync(path.dirname(own), { recursive: true });
    git(["clone", "-q", gitUrl, own]);
    git(["-C", own, "checkout", "-q", "-b", "gone"]);
    const dir = clone("mine");
    saveConfig({ semanticSearchMode: "off", bundles: { gb: { git: gitUrl, writable: true }, mine: { path: dir } } });
    pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "--all");
    expect(result.code).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.skipped).toEqual([
      expect.objectContaining({
        id: "gb",
        status: "failed",
        code: "SOURCE_HAS_LOCAL_WORK",
        reason: expect.stringContaining("is on branch gone; the bundle follows main"),
      }),
    ]);
    expect(fs.existsSync(path.join(dir, "knowledge", "new.md"))).toBe(true);
  }, 60_000);

  test("sync refuses to commit in a git bundle's checkout on another branch, and leaves the file uncommitted", async () => {
    saveConfig({ semanticSearchMode: "off" });
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb", "--writable")).code).toBe(0);
    const own = path.join(getDataDir(), "bundles", "gb");
    git(["-C", own, "checkout", "-q", "-b", "feature"]);
    const head = git(["-C", own, "rev-parse", "HEAD"]);
    fs.writeFileSync(path.join(own, "knowledge", "draft.md"), "# Draft\n");

    const result = await cli("sync", "gb");
    expect(result.code).toBe(78);
    expect(result.stderr).toContain("is on branch feature; the bundle follows main");
    expect(git(["-C", own, "rev-parse", "HEAD"])).toBe(head);
    expect(git(["-C", own, "status", "--porcelain"])).toBe("?? knowledge/draft.md");

    // With nothing to commit it is the same refusal, not a sync that only failed to push.
    fs.rmSync(path.join(own, "knowledge", "draft.md"));
    expect((await cli("sync", "gb")).code).toBe(78);
  }, 60_000);

  test("akm's own writes and an unnamed commit into a git bundle's checkout off its branch are refused", async () => {
    saveConfig({ semanticSearchMode: "off" });
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb", "--writable")).code).toBe(0);
    const own = path.join(getDataDir(), "bundles", "gb");
    git(["-C", own, "checkout", "-q", "-b", "feature"]);
    git(["-C", own, "push", "-q", "origin", "feature"]);
    fs.writeFileSync(path.join(own, "knowledge", "draft.md"), "# Draft\n");

    expect(inspectWriteTarget(loadConfig(), "gb").blocker).toContain("is on branch feature; the bundle follows main");
    expect(() => syncDir("m", true, { repoDir: own, paths: ["knowledge/draft.md"] })).toThrow(
      /is on branch feature; the bundle follows main/,
    );
    expect(git(["-C", own, "status", "--porcelain"])).toBe("?? knowledge/draft.md");
    expect(git(["-C", own, "rev-parse", "origin/feature"])).toBe(git(["-C", own, "rev-parse", "main"]));
  }, 60_000);

  test("update never publishes path bundles, including explicitly writable ones", async () => {
    const marked = clone("marked");
    const plain = clone("plain");
    saveConfig({
      semanticSearchMode: "off",
      bundles: { marked: { path: marked, writable: true }, plain: { path: plain } },
    });
    const published = git(["--git-dir", bare, "rev-parse", "main"]);
    const plainHead = commit(plain, "knowledge/p.md", "# P\n");
    const markedHead = commit(marked, "knowledge/m.md", "# M\n");

    const result = await bundleCli("update", "plain");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).plainSynced).toEqual([
      expect.objectContaining({ id: "plain", revision: plainHead, outcome: "unchanged", ahead: 1 }),
    ]);
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(published);
    expect((await bundleCli("update", "marked")).code).toBe(0);
    expect(git(["-C", marked, "rev-parse", "HEAD"])).toBe(markedHead);
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(published);
    expect((await bundleCli("update", "--all")).code).toBe(0);
    expect(git(["--git-dir", bare, "rev-parse", "main"])).toBe(published);
  }, 60_000);

  test("sync commits a writable path bundle with no origin and succeeds; there is nowhere akm pushes", async () => {
    const dir = path.join(storage.root, "elsewhere");
    git(["init", "-q", "--initial-branch=main", dir]);
    commit(dir, "knowledge/a.md", "# A\n");
    git(["-C", dir, "remote", "add", "upstream", bare]);
    saveConfig({ semanticSearchMode: "off", bundles: { mine: { path: dir, writable: true } } });
    fs.writeFileSync(path.join(dir, "knowledge", "b.md"), "# B\n");

    const result = await cli("sync", "mine");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toMatchObject({ committed: true, pushed: false });
    expect(JSON.parse(result.stdout).reason).toBeUndefined();
  }, 60_000);

  test("bare sync pulls each read-only git bundle and indexes what it brought", async () => {
    saveConfig({ semanticSearchMode: "off" });
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb")).code).toBe(0);
    const upstream = pushUpstream("knowledge/zephyr.md", "---\ndescription: zephyr notes\n---\n\n# Zephyr\n");

    const result = await cli("sync");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).bundles).toContainEqual({ name: "gb", readOnly: true, outcome: "fast-forwarded" });
    expect(git(["-C", path.join(getDataDir(), "bundles", "gb"), "rev-parse", "HEAD"])).toBe(upstream);
    // A bundle pinned to a tag is left at it: nothing arrived, so nothing is rebuilt.
    git(["-C", clone("tagger"), "push", "-q", "origin", "HEAD:refs/tags/v1"]);
    expect((await bundleCli("add", `${gitUrl}#v1`, "--provider", "git", "--name", "pinned")).code).toBe(0);
    const again = await cli("sync");
    expect(JSON.parse(again.stdout).bundles).toContainEqual({ name: "pinned", readOnly: true, outcome: "unchanged" });
    const search = await cli("search", "zephyr");
    expect(search.code, search.stderr).toBe(0);
    expect(JSON.stringify(JSON.parse(search.stdout))).toContain("gb//knowledge/zephyr");
  }, 60_000);

  test("doctor's bundle-checkouts warns of a checkout off its branch, and of work not on origin", async () => {
    saveConfig({ semanticSearchMode: "off" });
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb", "--writable")).code).toBe(0);
    const own = path.join(getDataDir(), "bundles", "gb");
    expect(await collectBundleCheckoutsCheck()).toMatchObject({ name: "bundle-checkouts", status: "pass" });

    commit(own, "knowledge/local.md", "# Local\n");
    fs.writeFileSync(path.join(own, "knowledge", "draft.md"), "# Draft\n");
    expect(await collectBundleCheckoutsCheck()).toMatchObject({
      status: "warn",
      evidence: { findings: ["gb: 1 commit(s) not on origin/main", "gb: 1 file(s) not committed"] },
    });

    git(["-C", own, "checkout", "-q", "-b", "feature"]);
    expect(await collectBundleCheckoutsCheck()).toMatchObject({
      status: "warn",
      evidence: { findings: ["gb: on branch feature, but the bundle follows main"] },
    });
  }, 60_000);

  test("doctor's bundle-checkouts leaves out a path bundle inside a larger repository, as sync does", async () => {
    const outer = clone("outer");
    const inner = path.join(outer, "akm");
    fs.mkdirSync(inner);
    fs.writeFileSync(path.join(outer, "stray.txt"), "not the bundle's\n");
    saveConfig({ semanticSearchMode: "off", bundles: { mine: { path: inner, writable: true } } });

    expect(await collectBundleCheckoutsCheck()).toMatchObject({ status: "pass" });
  }, 60_000);

  test("pulls a git bundle's own checkout under the data directory, not the mirror", async () => {
    const own = path.join(getDataDir(), "bundles", "gb");
    fs.mkdirSync(path.dirname(own), { recursive: true });
    git(["clone", "-q", gitUrl, own]);
    saveConfig({ semanticSearchMode: "off", bundles: { gb: { git: gitUrl, writable: true } } });
    const upstream = pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "gb");
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", own, "rev-parse", "HEAD"])).toBe(upstream);
    expect(fs.existsSync(getCachePaths(parseGitRepoUrl(gitUrl).canonicalUrl).repoDir)).toBe(false);
  }, 60_000);
});
