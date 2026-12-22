import { afterEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { takeUsageOutcome } from "../../src/cli/usage-kinds";
import { parseGitRepoUrl } from "../../src/sources/providers/git";
import { readEvents } from "../../src/storage/events";
import { getStateDbPath } from "../../src/storage/state-db";
import { type CliResult, runCliCapture } from "../_helpers/cli";
import { seedIgnoredTrackedChanges } from "../_helpers/git-ignored-tracked";
import { withEnv } from "../_helpers/sandbox";

// INTEGRATION TEST — lives in tests/integration/ because real subprocesses are
// inherent to every test here. The `akm` invocations use the in-process
// harness (tests/_helpers/cli.ts), but every test builds and asserts against
// real git fixture repos: the raw `git` helpers below (initGitRepo,
// gitHeadSubject, gitRevCount, plus the assertion `git status` calls) spawn
// real git, and `akm sync` itself shells out to git even when driven
// in-process. There is nothing left to harness away.
// Env mutation goes through the allowlisted withEnv wrapper; temp dirs are
// created via makeTempDir (kept local) and tracked for cleanup.

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

async function runCli(args: string[], stashDir: string): Promise<CliResult> {
  const xdgCache = makeTempDir("akm-save-cache-");
  const xdgConfig = makeTempDir("akm-save-cfg-");
  const xdgData = makeTempDir("akm-save-data-");
  const xdgState = makeTempDir("akm-save-state-");
  return withEnv(
    {
      AKM_BUNDLE_DIR: stashDir,
      XDG_CACHE_HOME: xdgCache,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_DATA_HOME: xdgData,
      XDG_STATE_HOME: xdgState,
    },
    () => runCliCapture(args),
  );
}

async function runCliWithEnv(
  args: string[],
  stashDir: string,
  extraEnv: Record<string, string | undefined> = {},
): Promise<CliResult> {
  const xdgCache = makeTempDir("akm-save-cache-");
  const xdgConfig = makeTempDir("akm-save-cfg-");
  const xdgData = makeTempDir("akm-save-data-");
  const xdgState = makeTempDir("akm-save-state-");
  return withEnv(
    {
      AKM_BUNDLE_DIR: stashDir,
      XDG_CACHE_HOME: xdgCache,
      XDG_CONFIG_HOME: xdgConfig,
      XDG_DATA_HOME: xdgData,
      XDG_STATE_HOME: xdgState,
      ...extraEnv,
    },
    () => runCliCapture(args),
  );
}

function parseSaveOutput(stdout: string): Record<string, unknown> {
  return JSON.parse(stdout.trim()) as Record<string, unknown>;
}

/** Initialise a bare git repo in `dir` so akm save can commit. */
function initGitRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const args of [
    ["init", dir],
    ["-C", dir, "config", "commit.gpgsign", "false"],
  ]) {
    const result = spawnSync("git", args, { encoding: "utf8" });
    expect(result.status).toBe(0);
  }
}

function gitHeadSubject(dir: string): string {
  const result = spawnSync("git", ["-C", dir, "log", "--format=%s", "-1"], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return result.stdout.trim();
}

function gitRevCount(dir: string): number {
  const result = spawnSync("git", ["-C", dir, "rev-list", "--count", "HEAD"], { encoding: "utf8" });
  expect(result.status).toBe(0);
  return Number(result.stdout.trim());
}

function writeJson(filePath: string, value: unknown): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(value, null, 2));
}

function getGitCacheRepoDir(xdgCacheHome: string, repoUrl: string): string {
  const canonicalUrl = parseGitRepoUrl(repoUrl).canonicalUrl;
  const key = createHash("sha256").update(canonicalUrl).digest("hex").slice(0, 16);
  return path.join(xdgCacheHome, "akm", "registry-index", `git-${key}`, "repo");
}

describe("akm sync", () => {
  test("returns skipped when stash is not a git repo", async () => {
    const stashDir = makeTempDir("akm-save-nongit-");
    const result = await runCli(["sync"], stashDir);
    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.skipped).toBe(true);
    expect(json.committed).toBe(false);
    expect(json.pushed).toBe(false);
  });

  test("reports nothing to commit on a clean git repo", async () => {
    const stashDir = makeTempDir("akm-save-clean-");
    initGitRepo(stashDir);
    // Create an initial commit so the repo is not bare
    const f = path.join(stashDir, "README.md");
    fs.writeFileSync(f, "hello");
    spawnSync("git", ["-C", stashDir, "add", "-A"], { encoding: "utf8" });
    spawnSync("git", ["-C", stashDir, "-c", "user.name=test", "-c", "user.email=t@t", "commit", "-m", "init"], {
      encoding: "utf8",
    });

    const result = await runCli(["sync"], stashDir);
    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(false);
    expect(json.skipped).toBe(false);
    expect(json.output).toContain("nothing to commit");
  });

  test("commits changes in a git repo with no remote", async () => {
    const stashDir = makeTempDir("akm-save-commit-");
    initGitRepo(stashDir);

    // Write a file so there's something to commit
    fs.mkdirSync(path.join(stashDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(stashDir, "skills", "skill.md"), "# Test");

    const result = await runCli(["sync", "-m", "test commit"], stashDir);
    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);
    expect(json.pushed).toBe(false);
    expect(json.skipped).toBe(false);

    // Verify the commit actually landed
    const log = spawnSync("git", ["-C", stashDir, "log", "--oneline"], { encoding: "utf8" });
    expect(log.stdout).toContain("test commit");
  });

  test("leaves tracked files under a git-ignored directory alone and still commits the managed change", async () => {
    const stashDir = makeTempDir("akm-save-ignored-tracked-");
    initGitRepo(stashDir);
    seedIgnoredTrackedChanges(stashDir);

    const result = await runCli(["sync", "-m", "ignored tracked"], stashDir);

    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);
    expect(json.skipped).toBe(false);
    const committed = spawnSync("git", ["-C", stashDir, "show", "--name-only", "--format=", "HEAD"], {
      encoding: "utf8",
    });
    expect(committed.stdout.trim()).toBe("skills/skill.md");
    // The ignored-but-tracked edits stay uncommitted in the working tree: ignoring means "do not publish".
    const status = spawnSync("git", ["-C", stashDir, "status", "--porcelain"], { encoding: "utf8" });
    expect(status.stdout.split("\n").filter(Boolean)).toEqual([
      " M .akm/evals/runs/latest",
      " M .akm/evals/runs/run-1/report.md",
    ]);
  });

  test("persists eventType 'sync'", async () => {
    const stashDir = makeTempDir("akm-save-eventtype-");
    initGitRepo(stashDir);
    fs.mkdirSync(path.join(stashDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(stashDir, "skills", "skill.md"), "# Test");

    const xdgCache = makeTempDir("akm-save-cache-");
    const xdgConfig = makeTempDir("akm-save-cfg-");
    const xdgData = makeTempDir("akm-save-data-");
    const xdgState = makeTempDir("akm-save-state-");

    // Everything that depends on the sandboxed XDG_STATE_HOME — running the
    // command AND reading state.db back — must happen inside the same
    // withEnv scope; env is restored the moment the callback returns.
    const syncEvents = await withEnv(
      {
        AKM_BUNDLE_DIR: stashDir,
        XDG_CACHE_HOME: xdgCache,
        XDG_CONFIG_HOME: xdgConfig,
        XDG_DATA_HOME: xdgData,
        XDG_STATE_HOME: xdgState,
      },
      async () => {
        const result = await runCliCapture(["sync", "-m", "eventtype probe"]);
        expect(result.code).toBe(0);
        const dbPath = getStateDbPath();
        return readEvents({}, { dbPath }).events;
      },
    );

    expect(syncEvents.some((e) => e.eventType === "sync")).toBe(true);
  });

  test("uses timestamp message when -m is omitted", async () => {
    const stashDir = makeTempDir("akm-save-ts-");
    initGitRepo(stashDir);
    fs.mkdirSync(path.join(stashDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(stashDir, "skills", "skill.md"), "# Test");

    const result = await runCli(["sync"], stashDir);
    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);

    const log = spawnSync("git", ["-C", stashDir, "log", "--oneline"], { encoding: "utf8" });
    expect(log.stdout).toContain("akm save");
  });

  test("--no-push commits but does not push even with writable remote", async () => {
    // Bare upstream to push to, plus a working clone marked writable.
    const upstream = makeTempDir("akm-sync-upstream-");
    spawnSync("git", ["init", "--bare", upstream], { encoding: "utf8" });

    const xdgCacheHome = makeTempDir("akm-sync-cache-");
    const xdgConfigHome = makeTempDir("akm-sync-config-");
    const repoUrl = "https://github.com/acme/nopush-stash";
    const repoDir = getGitCacheRepoDir(xdgCacheHome, repoUrl);
    initGitRepo(repoDir);
    // Seed an initial commit so a branch + upstream tracking exist.
    fs.writeFileSync(path.join(repoDir, "seed.md"), "# seed\n");
    spawnSync("git", ["-C", repoDir, "add", "-A"], { encoding: "utf8" });
    spawnSync("git", ["-C", repoDir, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-m", "seed"], {
      encoding: "utf8",
    });
    spawnSync("git", ["-C", repoDir, "remote", "add", "origin", upstream], { encoding: "utf8" });
    spawnSync("git", ["-C", repoDir, "push", "-u", "origin", "HEAD"], { encoding: "utf8" });

    writeJson(path.join(xdgConfigHome, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { "nopush-stash": { git: repoUrl, writable: true } },
    });

    const upstreamCountBefore = spawnSync("git", ["-C", upstream, "rev-list", "--count", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();

    // Make a new change and sync with --no-push.
    fs.mkdirSync(path.join(repoDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(repoDir, "skills", "s.md"), "# s\n");

    const result = await runCliWithEnv(["sync", "nopush-stash", "-m", "no push commit", "--no-push"], upstream, {
      XDG_CACHE_HOME: xdgCacheHome,
      XDG_CONFIG_HOME: xdgConfigHome,
    });
    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);
    expect(json.pushed).toBe(false);

    // Upstream HEAD count is unchanged — nothing was pushed.
    const upstreamCountAfter = spawnSync("git", ["-C", upstream, "rev-list", "--count", "HEAD"], {
      encoding: "utf8",
    }).stdout.trim();
    expect(upstreamCountAfter).toBe(upstreamCountBefore);
    expect(gitHeadSubject(repoDir)).toBe("no push commit");
  });

  test("named git-backed save targets the named repo instead of the primary stash", async () => {
    const primaryStashDir = makeTempDir("akm-save-primary-");
    initGitRepo(primaryStashDir);

    const namedRepoUrl = "https://github.com/acme/named-stash";
    const xdgCacheHome = makeTempDir("akm-save-cache-root-");
    const xdgConfigHome = makeTempDir("akm-save-config-root-");
    const namedRepoDir = getGitCacheRepoDir(xdgCacheHome, namedRepoUrl);
    initGitRepo(namedRepoDir);

    fs.writeFileSync(path.join(primaryStashDir, "primary.md"), "# primary\n");
    fs.mkdirSync(path.join(namedRepoDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(namedRepoDir, "skills", "named.md"), "# named\n");

    writeJson(path.join(xdgConfigHome, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { "named-stash": { git: namedRepoUrl, writable: true } },
    });

    const result = await runCliWithEnv(["sync", "named-stash", "-m", "named target commit"], primaryStashDir, {
      XDG_CACHE_HOME: xdgCacheHome,
      XDG_CONFIG_HOME: xdgConfigHome,
    });

    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);
    expect(json.pushed).toBe(false);

    expect(gitHeadSubject(namedRepoDir)).toBe("named target commit");
    expect(spawnSync("git", ["-C", primaryStashDir, "status", "--porcelain"], { encoding: "utf8" }).stdout).toContain(
      "primary.md",
    );
  });

  test("named save accepts slash-containing repo names and still targets the named repo", async () => {
    const primaryStashDir = makeTempDir("akm-save-primary-slash-");
    initGitRepo(primaryStashDir);

    const namedRepoName = "itlackey/akm-stash";
    const namedRepoUrl = "https://github.com/itlackey/akm-stash";
    const xdgCacheHome = makeTempDir("akm-save-cache-root-");
    const configRoot = makeTempDir("akm-save-config-root-");
    const namedRepoDir = getGitCacheRepoDir(xdgCacheHome, namedRepoUrl);
    initGitRepo(namedRepoDir);

    fs.writeFileSync(path.join(primaryStashDir, "primary.md"), "# primary\n");
    fs.mkdirSync(path.join(namedRepoDir, "skills"), { recursive: true });
    fs.writeFileSync(path.join(namedRepoDir, "skills", "named.md"), "# named\n");

    writeJson(path.join(configRoot, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { "akm-stash": { git: namedRepoUrl, registryId: namedRepoName, writable: true } },
    });

    const result = await withEnv(
      {
        AKM_BUNDLE_DIR: primaryStashDir,
        XDG_CACHE_HOME: xdgCacheHome,
        XDG_CONFIG_HOME: configRoot,
        XDG_DATA_HOME: makeTempDir("akm-save-data-"),
        XDG_STATE_HOME: makeTempDir("akm-save-state-"),
      },
      () => runCliCapture(["sync", namedRepoName, "-m", "slash target commit"]),
    );

    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);

    expect(gitHeadSubject(namedRepoDir)).toBe("slash target commit");
    expect(gitRevCount(namedRepoDir)).toBe(1);
    expect(spawnSync("git", ["-C", primaryStashDir, "status", "--porcelain"], { encoding: "utf8" }).stdout).toContain(
      "primary.md",
    );
  });

  test("named save commits an installed filesystem bundle backed by git (#969)", async () => {
    const primaryStashDir = makeTempDir("akm-save-primary-installed-");
    initGitRepo(primaryStashDir);

    const installedStashDir = makeTempDir("akm-save-installed-");
    initGitRepo(installedStashDir);
    fs.mkdirSync(path.join(installedStashDir, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(installedStashDir, "knowledge", "installed.md"), "# installed\n");

    const configRoot = makeTempDir("akm-save-config-installed-");
    writeJson(path.join(configRoot, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { "installed-stash": { path: installedStashDir } },
    });

    const result = await withEnv(
      {
        AKM_BUNDLE_DIR: primaryStashDir,
        XDG_CONFIG_HOME: configRoot,
        XDG_CACHE_HOME: makeTempDir("akm-save-cache-installed-"),
        XDG_DATA_HOME: makeTempDir("akm-save-data-installed-"),
        XDG_STATE_HOME: makeTempDir("akm-save-state-installed-"),
      },
      () => runCliCapture(["sync", "installed-stash"]),
    );

    expect(result.code).toBe(0);
    const json = parseSaveOutput(result.stdout);
    expect(json.committed).toBe(true);
    expect(gitHeadSubject(installedStashDir)).toMatch(/^akm save /);
    expect(spawnSync("git", ["-C", installedStashDir, "status", "--porcelain"], { encoding: "utf8" }).stdout).toBe("");
  });

  test("named save of a path bundle below an empty .git commits into the repository around it", async () => {
    const primaryStashDir = makeTempDir("akm-save-primary-nested-");
    initGitRepo(primaryStashDir);

    const outer = makeTempDir("akm-save-outer-");
    initGitRepo(outer);
    fs.mkdirSync(path.join(outer, "sub", ".git"), { recursive: true });
    const notes = path.join(outer, "sub", "notes");
    fs.mkdirSync(path.join(notes, "knowledge"), { recursive: true });
    fs.writeFileSync(path.join(notes, "knowledge", "a.md"), "# a\n");

    const configRoot = makeTempDir("akm-save-config-nested-");
    writeJson(path.join(configRoot, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      bundles: { notes: { path: notes } },
    });

    const result = await withEnv(
      {
        AKM_BUNDLE_DIR: primaryStashDir,
        XDG_CONFIG_HOME: configRoot,
        XDG_CACHE_HOME: makeTempDir("akm-save-cache-nested-"),
        XDG_DATA_HOME: makeTempDir("akm-save-data-nested-"),
        XDG_STATE_HOME: makeTempDir("akm-save-state-nested-"),
      },
      () => runCliCapture(["sync", "notes"]),
    );

    expect(result.code).toBe(0);
    expect(parseSaveOutput(result.stdout).committed).toBe(true);
    const files = spawnSync("git", ["-C", outer, "show", "--name-only", "--format=", "HEAD"], { encoding: "utf8" });
    expect(files.stdout.trim()).toBe("sub/notes/knowledge/a.md");
  });
});

describe("bare `akm sync` publishes every writable git bundle", () => {
  function git(dir: string, ...args: string[]): string {
    const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    expect(result.status).toBe(0);
    return result.stdout.trim();
  }

  /** A writable git bundle's checkout in `$DATA/bundles/<name>`, cloned from a bare remote, with a commit not pushed. */
  function bundleWithLocalCommit(dataHome: string, name: string): { remote: string; checkout: string } {
    const remote = makeTempDir(`akm-sync-${name}-remote-`);
    git(remote, "init", "-q", "--bare", "--initial-branch=main");
    const checkout = path.join(dataHome, "akm", "bundles", name);
    expect(spawnSync("git", ["clone", "-q", remote, checkout]).status).toBe(0);
    git(checkout, "checkout", "-q", "-b", "main");
    fs.writeFileSync(path.join(checkout, "seed.md"), "seed\n");
    git(checkout, "add", "seed.md");
    git(checkout, "-c", "user.name=t", "-c", "user.email=t@t", "commit", "-qm", "seed");
    git(checkout, "push", "-q", "-u", "origin", "main");
    fs.writeFileSync(path.join(checkout, "boundary.md"), "written by akm\n");
    git(checkout, "add", "boundary.md");
    git(checkout, "-c", "user.name=akm", "-c", "user.email=akm@local", "commit", "-qm", "Update boundary");
    return { remote, checkout };
  }

  async function bareSync(
    config: Record<string, unknown>,
    dataHome: string,
    primary = makeTempDir("akm-sync-primary-"),
    names: string[] = [],
  ): Promise<CliResult> {
    if (!fs.existsSync(path.join(primary, ".git"))) initGitRepo(primary);
    const configHome = makeTempDir("akm-sync-config-");
    writeJson(path.join(configHome, "akm", "config.json"), {
      configVersion: "0.9.0",
      semanticSearchMode: "off",
      ...config,
    });
    return runCliWithEnv(["sync", ...names, "--format", "json"], primary, {
      XDG_CONFIG_HOME: configHome,
      XDG_DATA_HOME: dataHome,
    });
  }

  test("commits and pushes every change in a non-primary writable git bundle, akm's commits included", async () => {
    const dataHome = makeTempDir("akm-sync-data-");
    const team = bundleWithLocalCommit(dataHome, "team");
    fs.writeFileSync(path.join(team.checkout, "draft.md"), "a person's draft\n");

    const result = await bareSync(
      { bundles: { team: { git: "https://example.invalid/acme/team.git", writable: true } } },
      dataHome,
    );

    expect(result.code).toBe(0);
    expect(parseSaveOutput(result.stdout).bundles).toEqual([
      expect.objectContaining({ committed: false }),
      expect.objectContaining({ name: "team", committed: true, pushed: true }),
    ]);
    expect(git(team.remote, "rev-parse", "main")).toBe(git(team.checkout, "rev-parse", "HEAD"));
    expect(git(team.remote, "show", "main:draft.md")).toBe("a person's draft");
    expect(git(team.remote, "show", "main:boundary.md")).toBe("written by akm");
    expect(git(team.checkout, "status", "--porcelain")).toBe("");
  });

  test("commits and pushes a non-primary writable path bundle", async () => {
    const notes = bundleWithLocalCommit(makeTempDir("akm-sync-notes-data-"), "notes");
    fs.writeFileSync(path.join(notes.checkout, "note.md"), "a note\n");

    const result = await bareSync(
      { bundles: { notes: { path: notes.checkout, writable: true } } },
      makeTempDir("akm-sync-data-"),
    );

    expect(result.code).toBe(0);
    expect(parseSaveOutput(result.stdout).bundles).toEqual([
      expect.objectContaining({ committed: false }),
      expect.objectContaining({ name: "notes", committed: true, pushed: true }),
    ]);
    expect(git(notes.remote, "show", "main:note.md")).toBe("a note");
    expect(git(notes.checkout, "status", "--porcelain")).toBe("");
  });

  test("leaves out a path bundle that is writable only by default", async () => {
    const notes = bundleWithLocalCommit(makeTempDir("akm-sync-notes-data-"), "notes");
    fs.writeFileSync(path.join(notes.checkout, "note.md"), "a note\n");
    const remoteHead = git(notes.remote, "rev-parse", "main");

    const result = await bareSync({ bundles: { notes: { path: notes.checkout } } }, makeTempDir("akm-sync-data-"));

    expect(result.code).toBe(0);
    expect(parseSaveOutput(result.stdout).bundles).toBeUndefined();
    expect(git(notes.remote, "rev-parse", "main")).toBe(remoteHead);
    expect(git(notes.checkout, "status", "--porcelain")).toBe("?? note.md");
  });

  test("a missing secondary checkout records a sync failure without labeling it a push refusal", async () => {
    takeUsageOutcome();
    const result = await bareSync(
      { bundles: { absent: { git: "https://example.invalid/acme/absent.git", writable: true } } },
      makeTempDir("akm-sync-data-"),
    );
    expect(result.code).toBe(1);
    expect(parseSaveOutput(result.stdout).bundles).toContainEqual({ name: "absent", error: expect.any(String) });
    expect(takeUsageOutcome(result.code).code).toBe("BUNDLE_SYNC_FAILED");
  });

  test("a bundle that fails is reported, the others are still published, and sync exits non-zero", async () => {
    takeUsageOutcome();
    const dataHome = makeTempDir("akm-sync-data-");
    const broken = bundleWithLocalCommit(dataHome, "broken");
    fs.writeFileSync(path.join(broken.checkout, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    const team = bundleWithLocalCommit(dataHome, "team");

    const result = await bareSync(
      {
        bundles: {
          broken: { git: "https://example.invalid/acme/broken.git", writable: true },
          team: { git: "https://example.invalid/acme/team.git", writable: true },
        },
      },
      dataHome,
    );

    expect(result.code).toBe(1);
    expect(takeUsageOutcome(result.code).code).toBe("BUNDLE_PUSH_FAILED");
    const json = parseSaveOutput(result.stdout);
    expect(json.bundles).toEqual([
      expect.objectContaining({ committed: false }),
      expect.objectContaining({
        name: "broken",
        pushed: false,
        reason: expect.stringMatching(/^not pushed: git push failed/),
      }),
      expect.objectContaining({ name: "team", pushed: true }),
    ]);
    expect(git(team.remote, "rev-parse", "main")).toBe(git(team.checkout, "rev-parse", "HEAD"));
  });

  test("a named sync whose push is refused keeps its commit, says why and exits 1", async () => {
    takeUsageOutcome();
    const dataHome = makeTempDir("akm-sync-data-");
    const broken = bundleWithLocalCommit(dataHome, "broken");
    fs.writeFileSync(path.join(broken.checkout, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    fs.writeFileSync(path.join(broken.checkout, "edit.md"), "edited on this host\n");
    const remoteHead = git(broken.remote, "rev-parse", "main");

    const result = await bareSync(
      { bundles: { broken: { git: "https://example.invalid/acme/broken.git", writable: true } } },
      dataHome,
      undefined,
      ["broken"],
    );

    expect(result.code).toBe(1);
    expect(takeUsageOutcome(result.code).code).toBe("BUNDLE_PUSH_FAILED");
    expect(parseSaveOutput(result.stdout)).toMatchObject({
      committed: true,
      pushed: false,
      reason: expect.stringMatching(/^not pushed: git push failed/),
    });
    expect(git(broken.checkout, "status", "--porcelain")).toBe("");
    expect(git(broken.remote, "rev-parse", "main")).toBe(remoteHead);
  });

  test("a primary bundle whose push is refused fails the sync with exit 1; the others are still published", async () => {
    const dataHome = makeTempDir("akm-sync-data-");
    const team = bundleWithLocalCommit(dataHome, "team");
    const primary = bundleWithLocalCommit(makeTempDir("akm-sync-primary-data-"), "primary").checkout;
    fs.writeFileSync(path.join(primary, ".git", "hooks", "pre-push"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });

    const result = await bareSync(
      {
        bundles: {
          stash: { path: primary, writable: true },
          team: { git: "https://example.invalid/acme/team.git", writable: true },
        },
        defaultBundle: "stash",
      },
      dataHome,
      primary,
    );

    expect(result.code).toBe(1);
    expect(parseSaveOutput(result.stdout).bundles).toEqual([
      expect.objectContaining({
        name: "stash",
        pushed: false,
        reason: expect.stringMatching(/^not pushed: git push failed/),
      }),
      expect.objectContaining({ name: "team", pushed: true }),
    ]);
    expect(git(team.remote, "rev-parse", "main")).toBe(git(team.checkout, "rev-parse", "HEAD"));
  });
});
