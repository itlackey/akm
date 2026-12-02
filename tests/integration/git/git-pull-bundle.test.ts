// INTEGRATION TEST — real git repositories on disk, a real git daemon, and the real CLI.
//
// `pullBundle` is the one way akm brings a git bundle's checkout up to date in place, for a git bundle, a registry
// install and a path bundle alike: pins, a person's operations and detached HEADs, a missing upstream, and dirty files
// that already hold what the upstream brings.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { saveConfig } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { getCachePaths, parseGitRepoUrl } from "../../../src/sources/providers/git";
import { pullBundle } from "../../../src/sources/providers/git-pull";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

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
  test("a dirty tracked file already holding the upstream's bytes is staged, then fast-forwarded", () => {
    const repoDir = clone("checkout");
    const upstream = pushUpstream("knowledge/hello.md", "the same edit\n");
    fs.writeFileSync(path.join(repoDir, "knowledge", "hello.md"), "the same edit\n");

    expect(pullBundle({ name: "b", repoDir, writable: true }).outcome).toBe("fast-forwarded to upstream");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(upstream);
    expect(git(["-C", repoDir, "status", "--porcelain"])).toBe("");
  });

  test("a dirty tracked file with other bytes than the upstream's refuses and keeps both", () => {
    const repoDir = clone("checkout");
    const head = git(["-C", repoDir, "rev-parse", "HEAD"]);
    pushUpstream("knowledge/hello.md", "upstream\n");
    fs.writeFileSync(path.join(repoDir, "knowledge", "hello.md"), "mine\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/would be overwritten/);
    expect(fs.readFileSync(path.join(repoDir, "knowledge", "hello.md"), "utf8")).toBe("mine\n");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(head);
  });

  test("a bisect in progress is the person's: refused and left alone", () => {
    const repoDir = clone("checkout");
    commit(repoDir, "a.md", "a\n");
    git(["-C", repoDir, "bisect", "start", "HEAD", "HEAD~1"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/bisect/);
    expect(fs.existsSync(path.join(repoDir, ".git", "BISECT_LOG"))).toBe(true);
  });

  test("a HEAD detached at its branch's tip is put back on the branch", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "checkout", "-q", "--detach", "main"]);

    expect(pullBundle({ name: "b", repoDir, writable: true }).outcome).toBe("reattached HEAD to main");
    expect(git(["-C", repoDir, "symbolic-ref", "HEAD"])).toBe("refs/heads/main");
  });

  test("a read-only HEAD detached elsewhere is switched to its branch once nothing would be lost", () => {
    const repoDir = clone("checkout");
    const upstream = pushUpstream("b.md", "b\n");
    git(["-C", repoDir, "checkout", "-q", "--detach", "HEAD"]);
    git(["-C", repoDir, "fetch", "-q", "origin"]);
    git(["-C", repoDir, "branch", "-f", "main", "origin/main"]);

    pullBundle({ name: "b", repoDir, writable: false });
    expect(git(["-C", repoDir, "symbolic-ref", "HEAD"])).toBe("refs/heads/main");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(upstream);
  });

  test("a read-only HEAD detached below its branch's own commit is refused, not merged", () => {
    const repoDir = clone("checkout");
    const own = commit(repoDir, "mine.md", "mine\n");
    git(["-C", repoDir, "checkout", "-q", "--detach", "HEAD~1"]);
    const detached = git(["-C", repoDir, "rev-parse", "HEAD"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: false })).toThrow(
      /a read-only bundle is only fast-forwarded/,
    );
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(detached);
    expect(git(["-C", repoDir, "rev-parse", "main"])).toBe(own);
  });

  test("the same holds when the branch's own commit is on another remote branch", () => {
    const repoDir = clone("checkout");
    const own = commit(repoDir, "mine.md", "mine\n");
    git(["-C", repoDir, "push", "-q", "origin", "HEAD:side"]);
    git(["-C", repoDir, "checkout", "-q", "--detach", "HEAD~1"]);
    const detached = git(["-C", repoDir, "rev-parse", "HEAD"]);
    pushUpstream("b.md", "b\n");

    expect(() => pullBundle({ name: "b", repoDir, writable: false })).toThrow(
      /a read-only bundle is only fast-forwarded/,
    );
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(detached);
    expect(git(["-C", repoDir, "rev-parse", "main"])).toBe(own);
  });

  test("a writable HEAD detached elsewhere is refused", () => {
    const repoDir = clone("checkout");
    const detached = commit(repoDir, "a.md", "a\n");
    git(["-C", repoDir, "checkout", "-q", "--detach", detached]);
    git(["-C", repoDir, "branch", "-f", "main", "origin/main"]);

    expect(() => pullBundle({ name: "b", repoDir, writable: true })).toThrow(/not at the tip of main/);
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(detached);
  });

  test("a writable checkout with its pin in its history is pinned, with its local commits counted and no fetch", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "tag", "v1"]);
    commit(repoDir, "a.md", "a\n");
    commit(repoDir, "b.md", "b\n");
    fs.renameSync(bare, `${bare}.gone`);

    expect(pullBundle({ name: "b", repoDir, writable: true, ref: "v1" }).outcome).toBe(
      "pinned at v1 (+2 local commits)",
    );
  });

  test("a writable checkout without its pin in its history is refused", () => {
    const repoDir = clone("checkout");
    const other = clone("other");
    commit(other, "x.md", "x\n");
    git(["-C", other, "tag", "v2"]);
    git(["-C", other, "push", "-q", "origin", "v2"]);
    git(["-C", repoDir, "fetch", "-q", "origin", "tag", "v2"]);

    expect(() => pullBundle({ name: "b", repoDir, writable: true, ref: "v2" })).toThrow(/does not contain its pin v2/);
  });

  test("a git bundle on another branch than its locator names keeps the branch's name and tracks the named one", () => {
    // A writable install from `https://github.com/<owner>/<repo>/tree/dev` made before /tree/<ref> was read is on main.
    const repoDir = clone("checkout");
    const dev = clone("dev");
    git(["-C", dev, "checkout", "-q", "-b", "dev"]);
    const devTip = commit(dev, "dev.md", "dev\n");
    git(["-C", dev, "push", "-q", "origin", "dev"]);
    pushUpstream("b.md", "b\n");

    expect(pullBundle({ name: "b", repoDir, writable: true, url: bare, ref: "dev" }).outcome).toBe(
      "fast-forwarded to upstream",
    );
    expect(git(["-C", repoDir, "symbolic-ref", "--short", "HEAD"])).toBe("main");
    expect(git(["-C", repoDir, "config", "branch.main.merge"])).toBe("refs/heads/dev");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(devTip);
  });

  test("a single-branch shallow clone fetches the branch its locator names", () => {
    const dev = clone("dev");
    git(["-C", dev, "checkout", "-q", "-b", "dev"]);
    const devTip = commit(dev, "dev.md", "dev\n");
    git(["-C", dev, "push", "-q", "origin", "dev"]);
    const url = `file://${bare}`;
    const repoDir = path.join(storage.root, "shallow");
    git(["clone", "-q", "--depth", "1", "--branch", "main", url, repoDir]);

    pullBundle({ name: "b", repoDir, writable: false, url, ref: "dev" });
    expect(git(["-C", repoDir, "config", "--get-all", "remote.origin.fetch"]).split("\n")).toEqual([
      "+refs/heads/main:refs/remotes/origin/main",
      "+refs/heads/dev:refs/remotes/origin/dev",
    ]);
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(devTip);
  });

  test("a git bundle's branch with no upstream is given the configured one, and an unreachable remote can be retried", () => {
    const repoDir = clone("checkout");
    git(["-C", repoDir, "branch", "--unset-upstream"]);
    const upstream = pushUpstream("b.md", "b\n");

    expect(pullBundle({ name: "b", repoDir, writable: true, url: bare }).outcome).toBe("fast-forwarded to upstream");
    expect(git(["-C", repoDir, "rev-parse", "HEAD"])).toBe(upstream);

    fs.renameSync(bare, `${bare}.gone`);
    expect(() => pullBundle({ name: "b", repoDir, writable: true, url: bare })).toThrow(
      expect.objectContaining({ kind: "transient", code: "GIT_REMOTE_UNREACHABLE" }),
    );
  });

  test("a linked worktree's branch with no upstream still fails: its config is its main repository's", () => {
    const repoDir = path.join(storage.root, "worktree");
    git(["-C", clone("main-clone"), "worktree", "add", "-q", "-b", "solo", repoDir]);

    expect(() => pullBundle({ name: "b", repoDir, writable: true, url: bare })).toThrow(
      expect.objectContaining({ kind: "config", message: expect.stringMatching(/branch solo has no upstream/) }),
    );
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

  test("pulls a path bundle whose directory is a git checkout", async () => {
    const dir = clone("mine");
    saveConfig({ semanticSearchMode: "off", bundles: { mine: { path: dir } } });
    pushUpstream("knowledge/new.md", "---\ndescription: new\n---\n\n# New\n");

    const result = await bundleCli("update", "mine");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).plainSynced).toEqual([
      expect.objectContaining({ id: "mine", outcome: "fast-forwarded to upstream" }),
    ]);
    expect(fs.existsSync(path.join(dir, "knowledge", "new.md"))).toBe(true);
  }, 60_000);

  test("skips a path bundle with no remote, or no upstream, naming why, and exits 0", async () => {
    const local = path.join(storage.root, "local");
    git(["init", "-q", "--initial-branch=main", local]);
    commit(local, "knowledge/a.md", "# A\n");
    const untracked = clone("untracked");
    git(["-C", untracked, "branch", "--unset-upstream"]);
    saveConfig({ semanticSearchMode: "off", bundles: { local: { path: local }, untracked: { path: untracked } } });

    const result = await bundleCli("update", "--all");
    expect(result.code, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout).skipped).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: "local", status: "skipped", reason: "local-only" }),
        expect.objectContaining({ id: "untracked", status: "skipped", reason: "branch main has no upstream" }),
      ]),
    );
  }, 60_000);

  test("a writable git bundle whose branch has no upstream is given the configured one and pulled", async () => {
    expect((await bundleCli("add", gitUrl, "--provider", "git", "--name", "gb", "--writable")).code).toBe(0);
    const mirror = getCachePaths(parseGitRepoUrl(gitUrl).canonicalUrl).repoDir;
    git(["-C", mirror, "branch", "--unset-upstream"]);
    const upstream = pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "gb");
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", mirror, "rev-parse", "--abbrev-ref", "main@{upstream}"])).toBe("origin/main");
    expect(git(["-C", mirror, "rev-parse", "HEAD"])).toBe(upstream);
  }, 60_000);

  test("--all fails a git bundle with no upstream, names why, still updates the others, and exits 1", async () => {
    // A linked worktree's config is its main repository's, so akm does not give its branch an upstream.
    const own = path.join(getDataDir(), "bundles", "gb");
    fs.mkdirSync(path.dirname(own), { recursive: true });
    git(["-C", clone("main-clone"), "worktree", "add", "-q", "-b", "solo", own]);
    const dir = clone("mine");
    saveConfig({ semanticSearchMode: "off", bundles: { gb: { git: gitUrl, writable: true }, mine: { path: dir } } });
    pushUpstream("knowledge/new.md", "# New\n");

    const result = await bundleCli("update", "--all");
    expect(result.code).toBe(1);
    const output = JSON.parse(result.stdout);
    expect(output.skipped).toEqual([
      expect.objectContaining({ id: "gb", status: "failed", reason: expect.stringContaining("no upstream") }),
    ]);
    expect(fs.existsSync(path.join(dir, "knowledge", "new.md"))).toBe(true);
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

  test("a bundle added from a /tree/<ref> URL while it installed main keeps main's name and tracks the ref", async () => {
    const dev = clone("dev");
    git(["-C", dev, "checkout", "-q", "-b", "dev"]);
    const devTip = commit(dev, "knowledge/dev.md", "# Dev\n");
    git(["-C", dev, "push", "-q", "origin", "dev"]);
    const own = path.join(getDataDir(), "bundles", "gb");
    fs.mkdirSync(path.dirname(own), { recursive: true });
    git(["clone", "-q", gitUrl, own]);
    const repo = "https://github.com/akm-test/repo";
    saveConfig({ semanticSearchMode: "off", bundles: { gb: { git: `${repo}/tree/dev`, writable: true } } });
    const github = { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: `url.${gitUrl}.insteadOf`, GIT_CONFIG_VALUE_0: repo };

    const result = await withEnv(github, () => bundleCli("update", "gb"));
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", own, "symbolic-ref", "--short", "HEAD"])).toBe("main");
    expect(git(["-C", own, "rev-parse", "--abbrev-ref", "main@{upstream}"])).toBe("origin/dev");
    expect(git(["-C", own, "config", "remote.origin.url"])).toBe(repo);
    expect(git(["-C", own, "rev-parse", "HEAD"])).toBe(devTip);
  }, 60_000);
});
