// INTEGRATION TEST — real git, a bare repository on disk served by a real git daemon, and the real CLI.
//
// akm never deletes a git bundle's checkout: remove, re-add and a read-only update leave it on disk, writable or not,
// with its ignored files. It never replaces one that holds uncommitted paths or commits that are not on its upstream:
// an update or re-add that would is refused with SOURCE_HAS_LOCAL_WORK (exit 78), naming the work and the checkout's
// real path.

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig } from "../../../src/core/config/config";
import { readLockfile, upsertLockEntry } from "../../../src/integrations/lockfile";
import * as gitProviderModule from "../../../src/sources/providers/git";
import { getCachePaths, parseGitRepoUrl, syncMirroredRepo } from "../../../src/sources/providers/git";
import { runCliCapture } from "../../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../../_helpers/git-daemon";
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
  return readLockfile().find((entry) => entry.id === BUNDLE)?.localRoot ?? "";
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

/** A git-ignored `secrets/x` in the checkout, as `akm bundle create` keeps secrets out of git; returns its path. */
function withIgnoredSecret(root: string): string {
  fs.appendFileSync(path.join(root, ".git", "info", "exclude"), "secrets/\n");
  fs.mkdirSync(path.join(root, "secrets"));
  fs.writeFileSync(path.join(root, "secrets", "x"), "s3cret\n");
  return path.join(root, "secrets", "x");
}

/** Discard the checkout's unpushed commit and uncommitted file, as the refusal tells the person to. */
function discardWork(root: string): void {
  git(["-C", root, "reset", "--hard", "origin/main"]);
  git(["-C", root, "clean", "-fd"]);
}

/** A plain (lockless) git source mirrored into the registry-index cache, with the same local work. */
async function plainSourceWithLocalWork(): Promise<string> {
  expect((await bundleCli("add", GIT_URL, "--provider", "git", "--name", BUNDLE, "--writable")).code).toBe(0);
  const root = getCachePaths(parseGitRepoUrl(GIT_URL).canonicalUrl).repoDir;
  configure(root);
  fs.writeFileSync(path.join(root, "knowledge", "committed.md"), "---\ndescription: c\n---\n\n# Committed\n");
  git(["-C", root, "add", "-A"]);
  git(["-C", root, "commit", "-m", "unpushed work"]);
  fs.writeFileSync(path.join(root, "knowledge", "uncommitted.md"), "# Uncommitted\n");
  return root;
}

/**
 * A writable bundle whose checkout lives outside the registry cache: a linked worktree of another clone, as an
 * adopted checkout at `<data dir>/bundles/<name>` is. Returns the worktree and the clone it belongs to.
 */
async function checkoutOutsideCache(): Promise<{ root: string; clone: string }> {
  expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
  const clone = path.join(storage.root, "clone");
  const root = path.join(storage.root, "bundles", BUNDLE);
  git(["clone", bare, clone]);
  git(["-C", clone, "worktree", "add", "-b", "gb-work", root, "origin/main"]);
  configure(root);
  const lock = readLockfile().find((entry) => entry.id === BUNDLE);
  if (!lock) throw new Error("lock missing");
  await upsertLockEntry({ ...lock, localRoot: root });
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
  test("a read-only refresh of a git source refuses, names the work and the live path, and deletes nothing", async () => {
    const root = await plainSourceWithLocalWork();
    makeReadOnly();
    expectRefusedWithWork(await bundleCli("update", BUNDLE), root);
  }, 90_000);

  test("removing a git source is refused with local work, and allowed once the work is discarded", async () => {
    const root = await plainSourceWithLocalWork();
    expectRefusedWithWork(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(loadConfig().bundles?.[BUNDLE]).toBeDefined();
    discardWork(root);
    expect((await bundleCli("remove", BUNDLE, "--yes")).code).toBe(0);
  }, 90_000);

  test("a diverged writable checkout is an environment error that names the live path", async () => {
    const root = await checkoutWithLocalWork();
    const work = path.join(storage.root, "other");
    git(["clone", bare, work]);
    configure(work);
    fs.writeFileSync(path.join(work, "upstream.md"), "upstream\n");
    git(["-C", work, "add", "-A"]);
    git(["-C", work, "commit", "-m", "upstream change"]);
    git(["-C", work, "push", "origin", "main"]);

    const result = await bundleCli("update", BUNDLE);
    const text = `${result.stdout}${result.stderr}`;
    expect(result.code, text).toBe(78);
    expect(text).toContain("SOURCE_HAS_LOCAL_WORK");
    expect(text).toContain("unpushed work");
    expect(text).toContain(root);
    expect(text).not.toContain(".akm-update-stage-");
    expect(fs.existsSync(path.join(root, "knowledge", "committed.md"))).toBe(true);
  }, 90_000);

  test("a checkout made writable, then set read-only, is unregistered and left with its ignored secrets", async () => {
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
    const root = checkout();
    const secret = withIgnoredSecret(root);
    makeReadOnly();
    expectUnregisteredAndKept(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(fs.readFileSync(secret, "utf8")).toBe("s3cret\n");
  }, 90_000);

  test("a checkout set read-only with local work is unregistered and left with its work", async () => {
    const root = await checkoutWithLocalWork();
    makeReadOnly();
    expectUnregisteredAndKept(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
  }, 90_000);

  test("a read-only snapshot is deleted when akm's cache is inside a git repository of the person's own", async () => {
    git(["init", "-q", storage.root]);
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE)).code).toBe(0);
    const root = checkout();
    expect(fs.existsSync(path.join(root, ".git"))).toBe(false);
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

  test("a writable checkout outside the registry cache with local work is unregistered and left with its work", async () => {
    const { root } = await checkoutOutsideCache();
    addLocalWork(root);
    expectUnregisteredAndKept(await bundleCli("remove", BUNDLE, "--yes"), root);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
  }, 90_000);

  test("a clean, pushed writable checkout outside the registry cache is unregistered and left on disk", async () => {
    const { root } = await checkoutOutsideCache();
    fs.writeFileSync(path.join(root, "knowledge", "pushed.md"), "# Pushed\n");
    git(["-C", root, "add", "-A"]);
    git(["-C", root, "commit", "-m", "pushed work"]);
    git(["-C", root, "push", "origin", "gb-work:main"]);
    git(["-C", root, "fetch", "origin"]);

    const removed = await withTTY(false, () => runCliCapture(["bundle", "remove", BUNDLE, "--yes", "--format=text"]));
    expect(removed.code, removed.stderr).toBe(0);
    expect(removed.stdout).toContain(`remove: ${BUNDLE} OK`);
    expect(removed.stderr).toContain(keptNotice(root));
    expect(loadConfig().bundles?.[BUNDLE]).toBeUndefined();
    expect(fs.existsSync(path.join(root, "knowledge", "pushed.md"))).toBe(true);
  }, 90_000);

  test("a read-only checkout outside the registry cache is not akm's to delete: it is left, and its clone untouched", async () => {
    const { root, clone } = await checkoutOutsideCache();
    addLocalWork(root);
    makeReadOnly();
    const removed = await bundleCli("remove", BUNDLE, "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(loadConfig().bundles?.[BUNDLE]).toBeUndefined();
    expect(readLockfile().find((entry) => entry.id === BUNDLE)).toBeUndefined();
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", clone, "worktree", "list", "--porcelain"])).toContain(root);
  }, 90_000);

  test("removing a read-only bundle whose content root is nested leaves the whole checkout and names it", async () => {
    const seed = path.join(storage.root, "nested-seed");
    git(["clone", bare, seed]);
    configure(seed);
    fs.mkdirSync(path.join(seed, "pkg", ".stash"), { recursive: true });
    fs.writeFileSync(path.join(seed, "pkg", ".stash", ".keep"), "");
    git(["-C", seed, "mv", "knowledge", "pkg/knowledge"]);
    git(["-C", seed, "add", "-A"]);
    git(["-C", seed, "commit", "-m", "nest the content"]);
    git(["-C", seed, "push", "origin", "main"]);
    expect((await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE, "--writable")).code).toBe(0);
    const root = checkout();
    const top = git(["-C", root, "rev-parse", "--show-toplevel"]);
    expect(root).toBe(path.join(top, "pkg"));
    makeReadOnly();

    const removed = await bundleCli("remove", BUNDLE, "--yes");
    expect(removed.code, removed.stderr).toBe(0);
    expect(JSON.parse(removed.stdout).removed.keptCheckout).toBe(top);
    expect(fs.existsSync(path.join(root, "knowledge", "hello.md"))).toBe(true);
  }, 90_000);

  test("re-adding a read-only bundle moves it to a snapshot and leaves the checkout with its work and ignored files", async () => {
    const root = await checkoutWithLocalWork();
    const secret = withIgnoredSecret(root);
    makeReadOnly();
    const readded = await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE);
    expect(readded.code, readded.stderr).toBe(0);
    expect(JSON.parse(readded.stdout).keptCheckout).toBe(root);
    expect(readded.stderr).toContain(keptNotice(root));
    expect(checkout()).not.toBe(root);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(fs.readFileSync(secret, "utf8")).toBe("s3cret\n");
  }, 90_000);

  test("re-adding without --writable over the checkout refuses and keeps the work", async () => {
    const root = await checkoutWithLocalWork();
    const readd = await bundleCli("add", `git+${GIT_URL}`, "--name", BUNDLE);
    const text = `${readd.stdout}${readd.stderr}`;
    expect(readd.code, text).toBe(78);
    expect(text).toContain("SOURCE_HAS_LOCAL_WORK");
    expect(text).toContain("uncommitted.md");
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

  test("a read-only update moves a bundle off its checkout to a snapshot and leaves the checkout with its work", async () => {
    const root = await checkoutWithLocalWork();
    const secret = withIgnoredSecret(root);
    const work = path.join(storage.root, "other");
    git(["clone", bare, work]);
    configure(work);
    fs.writeFileSync(path.join(work, "upstream.md"), "upstream\n");
    git(["-C", work, "add", "-A"]);
    git(["-C", work, "commit", "-m", "upstream change"]);
    git(["-C", work, "push", "origin", "main"]);
    makeReadOnly();

    const updated = await bundleCli("update", BUNDLE);
    expect(updated.code, updated.stderr).toBe(0);
    expect(JSON.parse(updated.stdout).processed[0].keptCheckout).toBe(root);
    expect(updated.stderr).toContain(keptNotice(root));
    expect(fs.existsSync(path.join(checkout(), "upstream.md"))).toBe(true);
    expect(fs.readFileSync(path.join(root, "knowledge", "uncommitted.md"), "utf8")).toBe("# Uncommitted\n");
    expect(git(["-C", root, "log", "-1", "--format=%s"])).toBe("unpushed work");
    expect(fs.readFileSync(secret, "utf8")).toBe("s3cret\n");
  }, 90_000);

  test("a git source that gains local work while its refresh is fetched is not replaced", async () => {
    expect((await bundleCli("add", GIT_URL, "--provider", "git", "--name", BUNDLE, "--writable")).code).toBe(0);
    const repoDir = getCachePaths(parseGitRepoUrl(GIT_URL).canonicalUrl).repoDir;
    makeReadOnly();
    const original = syncMirroredRepo;
    const spy = spyOn(gitProviderModule, "syncMirroredRepo").mockImplementation(async (...args) => {
      const result = await original(...args);
      fs.writeFileSync(path.join(repoDir, "knowledge", "late.md"), "# Late work\n");
      return result;
    });
    try {
      const result = await bundleCli("update", BUNDLE);
      const text = `${result.stdout}${result.stderr}`;
      expect(result.code, text).toBe(78);
      expect(text).toContain("late.md");
    } finally {
      spy.mockRestore();
    }
    expect(fs.readFileSync(path.join(repoDir, "knowledge", "late.md"), "utf8")).toBe("# Late work\n");
  }, 90_000);
});
