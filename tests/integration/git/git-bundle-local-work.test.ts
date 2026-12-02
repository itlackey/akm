// INTEGRATION TEST — real git, a bare repository on disk served by a real git daemon, and the real CLI.
//
// A git bundle's checkout is a clone at `$DATA/bundles/<name>`. akm never deletes a writable bundle's checkout, nor a
// checkout an older akm recorded outside `$DATA/bundles`: remove leaves it on disk and names it. Remove deletes a
// read-only bundle's clone, and refuses while it holds uncommitted paths or commits that are not on its upstream; a
// read-only update that would lose such work is refused too. Both refusals are SOURCE_HAS_LOCAL_WORK (exit 78), naming
// the work and the checkout's real path.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig } from "../../../src/core/config/config";
import { getDataDir } from "../../../src/core/paths";
import { readLockfile } from "../../../src/integrations/lockfile";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
import { seedLockEntries } from "../../_helpers/lockfile";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, withTTY } from "../../_helpers/sandbox";

const BUNDLE = "gb";

let storage: IsolatedAkmStorage;
let bare: string;
let daemon: GitDaemon;
let GIT_URL = "";

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stderr || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

function configure(dir: string): void {
  git(["-C", dir, "config", "user.name", "AKM Test"]);
  git(["-C", dir, "config", "user.email", "akm@example.test"]);
  git(["-C", dir, "config", "commit.gpgsign", "false"]);
}

async function bundleCli(...args: string[]) {
  return withTTY(false, () => runCliCapture(["bundle", ...args, "--format=json"]));
}

function checkout(): string {
  return path.join(getDataDir(), "bundles", BUNDLE);
}

/** A writable checkout holding one commit that is not on its upstream and one uncommitted file. */
async function checkoutWithLocalWork(): Promise<string> {
  expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
  const root = checkout();
  configure(root);
  addLocalWork(root);
  return root;
}

function addLocalWork(root: string): void {
  fs.writeFileSync(path.join(root, "knowledge", "committed.md"), "---\ndescription: c\n---\n\n# Committed\n");
  git(["-C", root, "add", "-A"]);
  git(["-C", root, "commit", "-m", "unpushed work"]);
  fs.writeFileSync(path.join(root, "knowledge", "uncommitted.md"), "# Uncommitted\n");
}

/** Discard the checkout's unpushed commit and uncommitted file, as the refusal tells the person to. */
function discardWork(root: string): void {
  git(["-C", root, "reset", "--hard", "origin/main"]);
  git(["-C", root, "clean", "-fd"]);
}

/** Push a commit to the bare origin from another clone. */
function pushUpstream(): void {
  const work = path.join(storage.root, "other");
  git(["clone", bare, work]);
  configure(work);
  fs.writeFileSync(path.join(work, "upstream.md"), "upstream\n");
  git(["-C", work, "add", "-A"]);
  git(["-C", work, "commit", "-m", "upstream change"]);
  git(["-C", work, "push", "origin", "main"]);
}

/**
 * A bundle whose checkout an older akm recorded in a lock row outside `$DATA/bundles`: a linked worktree of another
 * clone. Returns the worktree and the clone it belongs to.
 */
function checkoutOutsideBundlesDir(writable: boolean): { root: string; clone: string } {
  const clone = path.join(storage.root, "clone");
  const root = path.join(storage.root, "elsewhere", BUNDLE);
  git(["clone", bare, clone]);
  git(["-C", clone, "worktree", "add", "-b", "gb-work", root, "origin/main"]);
  configure(root);
  saveConfig({ ...loadConfig(), bundles: { [BUNDLE]: { git: GIT_URL, writable } } });
  seedLockEntries([{ id: BUNDLE, source: "git", ref: GIT_URL, localRoot: root, installedAt: "2026-01-01T00:00:00Z" }]);
  return { root, clone };
}

/** The warning akm gives when it moves a bundle off a checkout and leaves the checkout on disk. */
function keptNotice(checkoutDir: string): string {
  return `Git bundle "${BUNDLE}": the checkout at ${checkoutDir} was left on disk; delete it when you no longer need it, or re-add with --writable to use it again`;
}

/** `bundle remove` of a writable bundle: unregistered, and its checkout left on disk and named in the result. */
function expectUnregisteredAndKept(result: { code: number; stderr: string; stdout: string }, root: string): void {
  expect(result.code, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout).removed.keptCheckout).toBe(root);
  expect(result.stderr).toContain(keptNotice(root));
  expect(loadConfig().bundles?.[BUNDLE]).toBeUndefined();
  expect(readLockfile().find((entry) => entry.id === BUNDLE)).toBeUndefined();
  expect(fs.existsSync(path.join(root, "knowledge", "hello.md"))).toBe(true);
}

function makeReadOnly(): void {
  const config = loadConfig();
  const entry = config.bundles?.[BUNDLE];
  if (!entry) throw new Error("bundle missing");
  saveConfig({
    ...config,
    bundles: {
      ...config.bundles,
      [BUNDLE]: { ...entry, writable: false },
    },
  });
}

function expectRefusedWithWork(result: { code: number; stderr: string; stdout: string }, root: string): void {
  const text = `${result.stdout}${result.stderr}`;
  expect(result.code, text).toBe(78);
  expect(text).toContain("SOURCE_HAS_LOCAL_WORK");
  expect(text).toContain("unpushed work");
  expect(text).toContain("uncommitted.md");
  expect(text).toContain(root);
  expect(text).not.toContain(".akm-update-stage-");
  expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
  expect(fs.existsSync(path.join(root, "knowledge", "committed.md"))).toBe(true);
  expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  bare = path.join(storage.root, "remote.git");
  const seed = path.join(storage.root, "seed");
  git(["init", "--bare", "--initial-branch=main", bare]);
  git(["init", "--initial-branch=main", seed]);
  configure(seed);
  fs.mkdirSync(path.join(seed, "knowledge"), { recursive: true });
  fs.writeFileSync(path.join(seed, "knowledge", "hello.md"), "---\ndescription: hello\n---\n\n# Hello\n");
  git(["-C", seed, "add", "-A"]);
  git(["-C", seed, "commit", "-m", "seed"]);
  git(["-C", seed, "remote", "add", "origin", bare]);
  git(["-C", seed, "push", "-u", "origin", "main"]);
  daemon = startGitDaemon(storage.root, "remote.git");
  GIT_URL = `${daemon.baseUrl}/remote.git`;
});

afterEach(() => {
  daemon.stop();
  storage.cleanup();
});

describe("a git bundle checkout with local work", () => {
  test("a read-only update refuses, names the work and the live path, and deletes nothing", async () => {
    const root = await checkoutWithLocalWork();
    pushUpstream();
    makeReadOnly();
    const result = await bundleCli("update", BUNDLE);
    const text = `${result.stdout}${result.stderr}`;
    expect(result.code, text).toBe(78);
    expect(text).toContain("SOURCE_HAS_LOCAL_WORK");
    // The commit is why: a read-only bundle is only fast-forwarded.
    expect(text).toContain("unpushed work");
    expect(text).toContain("a read-only bundle is only fast-forwarded");
    expect(text).toContain(root);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
  }, 90_000);

  test("removing a read-only clone is refused with local work, and deletes it once the work is discarded", async () => {
    const root = await checkoutWithLocalWork();
    makeReadOnly();
    expectRefusedWithWork(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(loadConfig().bundles?.[BUNDLE]).toBeDefined();
    discardWork(root);
    const removed = await bundleCli("remove", BUNDLE, "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(fs.existsSync(root)).toBe(false);
  }, 90_000);

  test("a diverged writable checkout merges its upstream in place and keeps its work", async () => {
    const root = await checkoutWithLocalWork();
    pushUpstream();

    const result = await bundleCli("update", BUNDLE);
    expect(result.code, result.stderr).toBe(0);
    expect(fs.existsSync(path.join(root, "upstream.md"))).toBe(true);
    expect(fs.existsSync(path.join(root, "knowledge", "committed.md"))).toBe(true);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
  }, 90_000);

  test("a read-only clone is deleted when akm's data dir is inside a git repository of the person's own", async () => {
    git(["init", "-q", storage.root]);
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE)).code).toBe(0);
    const root = checkout();
    expect(fs.existsSync(path.join(root, ".git"))).toBe(true);
    const removed = await bundleCli("remove", BUNDLE, "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout).removed.keptCheckout).toBeUndefined();
    expect(fs.existsSync(root)).toBe(false);
  }, 90_000);

  test("removing a writable bundle unregisters it and leaves its checkout on disk", async () => {
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
    const root = checkout();
    expectUnregisteredAndKept(await bundleCli("remove", BUNDLE, "--yes"), root);
  }, 90_000);

  test("a writable checkout outside $DATA/bundles with local work is unregistered and left with its work", async () => {
    const { root } = checkoutOutsideBundlesDir(true);
    addLocalWork(root);
    expectUnregisteredAndKept(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
  }, 90_000);

  test("a read-only checkout outside $DATA/bundles is not akm's to delete: it is left, and its clone untouched", async () => {
    const { root, clone } = checkoutOutsideBundlesDir(false);
    addLocalWork(root);
    const removed = await bundleCli("remove", BUNDLE, "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(loadConfig().bundles?.[BUNDLE]).toBeUndefined();
    expect(readLockfile().find((entry) => entry.id === BUNDLE)).toBeUndefined();
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", clone, "worktree", "list", "--porcelain"])).toContain(root);
  }, 90_000);

  test("re-adding without --writable over the checkout pulls it in place and keeps the work", async () => {
    const root = await checkoutWithLocalWork();
    const readd = await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE);
    expect(readd.code, readd.stderr).toBe(0);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
  }, 90_000);

  test("a clean checkout still updates and re-adds", async () => {
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
    const updated = await bundleCli("update", BUNDLE);
    expect(updated.code, updated.stderr).toBe(0);
    const readded = await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable");
    expect(readded.code, readded.stderr).toBe(0);
  }, 90_000);
});
