// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * #1296: re-adding a read-only Git bundle with `--writable` makes its clone at
 * `$DATA/bundles/<name>` writable, keeping the bundle's configuration; updates
 * then pull that checkout in place.
 *
 * Integration: spawns real `git` processes and opens the real index database.
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig } from "../../src/core/config/config";
import { getDataDir } from "../../src/core/paths";
import { runCliCapture } from "../_helpers/cli";
import { type GitDaemon, startGitDaemon } from "../_helpers/git-daemon";
import { type IsolatedAkmStorage, makeSandboxDir, withIsolatedAkmStorage, withTTY } from "../_helpers/sandbox";

let storage: IsolatedAkmStorage;
let originDir: string;
let cleanupOrigin: () => void;
let daemon: GitDaemon | undefined;
let REMOTE_URL = "";
/** A stored `$VAR` credential reference, resolved from the environment at sync time. */
const CREDENTIAL_REF = "$AKM_1296_TOKEN";

function git(args: string[]): string {
  const result = spawnSync("git", args, { encoding: "utf8" });
  expect(result.status, `git ${args.join(" ")}: ${result.stderr}`).toBe(0);
  return result.stdout;
}

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  const sandbox = makeSandboxDir("akm-1296-origin");
  cleanupOrigin = sandbox.cleanup;
  originDir = path.join(sandbox.dir, "knowledge.git");
  const seed = path.join(sandbox.dir, "seed");
  git(["init", "--initial-branch=main", seed]);
  git(["-C", seed, "config", "user.name", "akm-test"]);
  git(["-C", seed, "config", "user.email", "akm@test"]);
  git(["-C", seed, "config", "commit.gpgsign", "false"]);
  fs.mkdirSync(path.join(seed, "knowledge"), { recursive: true });
  fs.writeFileSync(
    path.join(seed, "knowledge", "note.md"),
    "---\ntype: knowledge\ndescription: Team note\n---\n\n# Team note\n",
  );
  git(["-C", seed, "add", "-A"]);
  git(["-C", seed, "commit", "-m", "seed"]);
  git(["clone", "--bare", seed, originDir]);

  daemon = startGitDaemon(sandbox.dir, "knowledge.git");
  REMOTE_URL = `${daemon.baseUrl}/knowledge.git`;
});

afterEach(() => {
  daemon?.stop();
  cleanupOrigin();
  storage.cleanup();
});

function add(...extra: string[]) {
  return withTTY(false, () => runCliCapture(["bundle", "add", `git+${REMOTE_URL}`, "--name", "shared", ...extra]));
}

/** The bundle's clone. */
const checkout = () => path.join(getDataDir(), "bundles", "shared");
const isWritable = () => loadConfig().bundles?.shared?.writable === true;

async function promote() {
  expect((await add()).code).toBe(0);
  expect(fs.existsSync(path.join(checkout(), ".git"))).toBe(true);
  return add("--writable");
}

describe("bundle add --writable on an existing read-only Git bundle (#1296)", () => {
  test("makes the clone writable and keeps the bundle identity", async () => {
    const promoted = await promote();
    expect(promoted.code, promoted.stderr).toBe(0);

    expect(Object.keys(loadConfig().bundles ?? {})).toEqual(["shared"]);
    expect(isWritable()).toBe(true);
    expect(git(["-C", checkout(), "remote", "get-url", "origin"]).trim()).toBe(REMOTE_URL);
  }, 60_000);

  test("promotion keeps root and adapter, bundle order and credential", async () => {
    expect((await add()).code).toBe(0);
    const otherDir = makeSandboxDir("akm-1296-other");
    const config = loadConfig();
    const shared = config.bundles?.shared;
    if (!shared) throw new Error("shared bundle missing");
    saveConfig({
      ...config,
      bundles: {
        shared: {
          ...shared,
          credential: CREDENTIAL_REF,
          root: "knowledge",
          adapter: "akm",
          writable: false,
        },
        other: { path: otherDir.dir },
      },
    });
    process.env.AKM_1296_TOKEN = "synthetic-token";
    try {
      const promoted = await add("--writable");
      expect(promoted.code).toBe(0);
    } finally {
      delete process.env.AKM_1296_TOKEN;
      otherDir.cleanup();
    }

    const bundles = loadConfig().bundles ?? {};
    expect(Object.keys(bundles)).toEqual(["shared", "other"]);
    expect(bundles.shared?.credential).toBe(CREDENTIAL_REF);
    expect(bundles.shared).toMatchObject({ root: "knowledge", adapter: "akm", writable: true });
  }, 60_000);

  test("a failed promotion preserves the read-only clone and registration", async () => {
    expect((await add()).code).toBe(0);

    fs.renameSync(originDir, `${originDir}.gone`);
    const failed = await add("--writable");
    expect(failed.code).not.toBe(0);

    expect(fs.existsSync(path.join(checkout(), "knowledge", "note.md"))).toBe(true);
    expect(isWritable()).toBe(false);
  }, 60_000);

  test("a re-add of an existing writable checkout pulls past a dirty worktree and keeps the work", async () => {
    await promote();
    const root = checkout();
    fs.writeFileSync(path.join(root, "knowledge", "local.md"), "local work\n");

    const result = await add("--writable");
    expect(result.code, result.stderr).toBe(0);
    expect(fs.readFileSync(path.join(root, "knowledge", "local.md"), "utf8")).toBe("local work\n");
  }, 60_000);

  /** Push a commit to the bare origin and return its revision. */
  function pushUpstream(files: Record<string, string>): string {
    const work = `${originDir}.work`;
    git(["clone", originDir, work]);
    git(["-C", work, "config", "user.name", "akm-test"]);
    git(["-C", work, "config", "user.email", "akm@test"]);
    git(["-C", work, "config", "commit.gpgsign", "false"]);
    for (const [rel, text] of Object.entries(files)) fs.writeFileSync(path.join(work, rel), text);
    git(["-C", work, "add", "-A"]);
    git(["-C", work, "commit", "-m", "upstream"]);
    git(["-C", work, "push", "origin", "main"]);
    return git(["-C", work, "rev-parse", "HEAD"]).trim();
  }

  const update = () => withTTY(false, () => runCliCapture(["bundle", "update", "shared"]));

  test("bundle update fast-forwards past an unrelated dirty file", async () => {
    await promote();
    const root = checkout();
    const note = path.join(root, "knowledge", "note.md");
    fs.appendFileSync(note, "local edit\n");
    const edited = fs.readFileSync(note, "utf8");
    const revision = pushUpstream({ "knowledge/new.md": "---\ntype: knowledge\n---\n\n# New\n" });

    const result = await update();
    expect(result.code, result.stderr).toBe(0);
    expect(fs.readFileSync(note, "utf8")).toBe(edited);
    expect(fs.existsSync(path.join(root, "knowledge", "new.md"))).toBe(true);
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(revision);
    expect(git(["-C", root, "rev-parse", "@{upstream}"]).trim()).toBe(revision);
    expect(git(["-C", root, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).trim()).toBe("0\t0");
    const shown = await withTTY(false, () => runCliCapture(["show", "shared//knowledge/new.md"]));
    expect(shown.code, shown.stderr).toBe(0);
    expect(shown.stdout).toContain("# New");
  }, 60_000);

  test("bundle update of a branch with no upstream pulls it from origin", async () => {
    await promote();
    const root = checkout();
    git(["-C", root, "branch", "--unset-upstream"]);
    const upstream = pushUpstream({ "knowledge/new.md": "new\n" });

    const result = await update();
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(upstream);
  }, 60_000);

  test("bundle update preserves a local-ahead HEAD and the independently fetched upstream tip", async () => {
    await promote();
    const root = checkout();
    const upstream = git(["-C", root, "rev-parse", "@{upstream}"]).trim();
    git(["-C", root, "config", "user.name", "akm-test"]);
    git(["-C", root, "config", "user.email", "akm@test"]);
    git(["-C", root, "config", "commit.gpgsign", "false"]);
    fs.writeFileSync(path.join(root, "knowledge", "local.md"), "local commit\n");
    git(["-C", root, "add", "knowledge/local.md"]);
    git(["-C", root, "commit", "-m", "local"]);
    const localHead = git(["-C", root, "rev-parse", "HEAD"]).trim();

    const result = await update();
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(localHead);
    expect(git(["-C", root, "rev-parse", "@{upstream}"]).trim()).toBe(upstream);
    expect(git(["-C", root, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).trim()).toBe("1\t0");
  }, 60_000);

  test("bundle update refreshes upstream even when local-ahead HEAD did not change", async () => {
    await promote();
    const root = checkout();
    git(["-C", root, "config", "user.name", "akm-test"]);
    git(["-C", root, "config", "user.email", "akm@test"]);
    git(["-C", root, "config", "commit.gpgsign", "false"]);
    fs.writeFileSync(path.join(root, "knowledge", "local.md"), "first local commit\n");
    git(["-C", root, "add", "knowledge/local.md"]);
    git(["-C", root, "commit", "-m", "first local"]);
    const upstream = git(["-C", root, "rev-parse", "HEAD"]).trim();
    fs.appendFileSync(path.join(root, "knowledge", "local.md"), "second local commit\n");
    git(["-C", root, "commit", "-am", "second local"]);
    const head = git(["-C", root, "rev-parse", "HEAD"]).trim();
    const first = await update();
    expect(first.code, first.stderr).toBe(0);
    git(["-C", root, "push", originDir, `${upstream}:refs/heads/main`]);

    const result = await update();
    expect(result.code, result.stderr).toBe(0);
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(head);
    expect(git(["-C", root, "rev-parse", "@{upstream}"]).trim()).toBe(upstream);
    expect(git(["-C", root, "rev-list", "--left-right", "--count", "HEAD...@{upstream}"]).trim()).toBe("1\t0");
  }, 60_000);

  test("bundle update refuses safely when a live edit overlapping the update lands just before the fast-forward", async () => {
    await promote();
    const root = checkout();
    pushUpstream({ "knowledge/note.md": "upstream\n" });
    const head = git(["-C", root, "rev-parse", "HEAD"]).trim();
    const note = path.join(root, "knowledge", "note.md");

    // Edit just before git's fast-forward runs.
    const realGit = Bun.which("git") as string;
    const wrapperDir = path.join(path.dirname(originDir), "git-wrapper");
    fs.mkdirSync(wrapperDir, { recursive: true });
    const wrapper = path.join(wrapperDir, "git");
    fs.writeFileSync(
      wrapper,
      `#!/bin/sh
case "$*" in
  *"-C ${root} merge --ff-only"*) printf '%s\\n' 'RACED LOCAL EDIT' > ${JSON.stringify(note)} ;;
esac
exec ${JSON.stringify(realGit)} "$@"
`,
    );
    fs.chmodSync(wrapper, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${wrapperDir}${path.delimiter}${previousPath ?? ""}`;
    let result: Awaited<ReturnType<typeof update>>;
    try {
      result = await update();
    } finally {
      process.env.PATH = previousPath;
    }
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("fast-forwarding to the upstream failed");
    expect(result.stderr).toContain(root);
    expect(fs.readFileSync(note, "utf8")).toBe("RACED LOCAL EDIT\n");
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(head);
  }, 60_000);

  test("bundle update refuses an overwrite of local work and names the real path", async () => {
    await promote();
    const root = checkout();
    const note = path.join(root, "knowledge", "note.md");
    fs.appendFileSync(note, "local edit\n");
    const edited = fs.readFileSync(note, "utf8");
    const head = git(["-C", root, "rev-parse", "HEAD"]).trim();
    pushUpstream({ "knowledge/note.md": "upstream\n" });

    const result = await update();
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain(root);
    expect(result.stderr).toContain("knowledge/note.md");
    expect(result.stderr).not.toContain("--help");
    expect(result.stderr).not.toContain(".akm-update-");
    expect(fs.readFileSync(note, "utf8")).toBe(edited);
    expect(git(["-C", root, "rev-parse", "HEAD"]).trim()).toBe(head);
  }, 60_000);

  test("bundle update reports an interrupted fast-forward without claiming nothing changed", async () => {
    await promote();
    const root = checkout();
    pushUpstream({ "knowledge/new.md": "new\n" });

    const realGit = Bun.which("git") as string;
    const wrapperDir = path.join(path.dirname(originDir), "git-kill-wrapper");
    fs.mkdirSync(wrapperDir, { recursive: true });
    const wrapper = path.join(wrapperDir, "git");
    fs.writeFileSync(
      wrapper,
      `#!/bin/sh
case "$*" in
  *"-C ${root} merge --ff-only"*) kill -9 $$ ;;
esac
exec ${JSON.stringify(realGit)} "$@"
`,
    );
    fs.chmodSync(wrapper, 0o755);
    const previousPath = process.env.PATH;
    process.env.PATH = `${wrapperDir}${path.delimiter}${previousPath ?? ""}`;
    let result: Awaited<ReturnType<typeof update>>;
    try {
      result = await update();
    } finally {
      process.env.PATH = previousPath;
    }
    expect(result.code).not.toBe(0);
    expect(result.stderr).toContain("killed by SIGKILL");
    expect(result.stderr).not.toContain("nothing was changed");
  }, 60_000);
});
