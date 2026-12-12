import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { akmSync } from "../../../src/commands/sources/sync";
import { resetConfigCache, saveConfig } from "../../../src/core/config/config";
import { resolveSourceProviderFactory } from "../../../src/sources/provider-factory";
import { getCachePaths, parseGitRepoUrl, saveGitStash } from "../../../src/sources/providers/git";
import { type Cleanup, sandboxStashDir, sandboxXdgCacheHome, sandboxXdgConfigHome } from "../../_helpers/sandbox";

function writeFile(filePath: string, content: string): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content, "utf8");
}

function initRepo(dir: string): void {
  fs.mkdirSync(dir, { recursive: true });
  for (const args of [
    ["init", "--initial-branch=main"],
    ["config", "user.email", "test@akm.local"],
    ["config", "user.name", "akm-test"],
    ["config", "commit.gpgsign", "false"],
  ] as string[][]) {
    const result = spawnSync("git", ["-C", dir, ...args], { encoding: "utf8" });
    if (result.status !== 0) throw new Error(`git ${args.join(" ")} failed: ${result.stderr}`);
  }
}

let envCleanup: Cleanup = () => {};

beforeEach(() => {
  const cacheResult = sandboxXdgCacheHome();
  const cfgResult = sandboxXdgConfigHome(cacheResult.cleanup);
  const stashResult = sandboxStashDir(cfgResult.cleanup);
  envCleanup = stashResult.cleanup;
});

afterEach(() => {
  envCleanup();
  envCleanup = () => {};
});

describe("GitSourceProvider", () => {
  test("resolves 'git' only (legacy aliases removed)", () => {
    expect(resolveSourceProviderFactory("git")).toBeTruthy();
    expect(resolveSourceProviderFactory("context-hub")).toBeNull();
    expect(resolveSourceProviderFactory("github")).toBeNull();
  });

  test("provider exposes only the v1 SourceProvider surface (no search/show stubs)", () => {
    const factory = resolveSourceProviderFactory("git");
    expect(factory).toBeTruthy();
    const provider = factory!({
      type: "git",
      url: "https://github.com/andrewyng/context-hub",
      name: "context-hub",
    });

    expect(provider.kind).toBe("git");
    expect(provider.name).toBe("context-hub");
    expect(typeof provider.path).toBe("function");
    // It never clones or fetches: `akm bundle add`, `akm bundle update` and `akm setup` do.
    expect(provider.sync).toBeUndefined();
    // The v1 interface intentionally drops these stubs.
    expect((provider as unknown as { search?: unknown }).search).toBeUndefined();
    expect((provider as unknown as { show?: unknown }).show).toBeUndefined();
    expect((provider as unknown as { canShow?: unknown }).canShow).toBeUndefined();
  });

  test("path() of a bundle with no checkout names the command that clones it", () => {
    const provider = resolveSourceProviderFactory("git")!({
      type: "git",
      url: "https://github.com/andrewyng/context-hub",
      name: "test",
    });
    expect(() => provider.path()).toThrow("run `akm bundle update test`");
  });

  test("getCachePaths uses 'git-' prefix (not legacy 'context-hub-')", () => {
    const cachePaths = getCachePaths("https://github.com/example/repo");
    expect(path.basename(cachePaths.rootDir).startsWith("git-")).toBe(true);
    expect(path.basename(cachePaths.rootDir).startsWith("context-hub-")).toBe(false);
  });
});

// ── saveGitStash commit message sanitization (issue #270) ───────────────────

describe("saveGitStash — commit message sanitization (issue #270)", () => {
  test("--message with embedded newlines is collapsed to a single line", () => {
    const stashDir = process.env.AKM_BUNDLE_DIR as string;
    initRepo(stashDir);
    // Stage some change to commit.
    writeFile(path.join(stashDir, "skills", "x.md"), "x\n");

    const malign = "feat: add skill\n\nCo-Authored-By: attacker <evil@example>";
    const result = saveGitStash(undefined, malign);
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", stashDir, "log", "--format=%B%x00", "-1"], { encoding: "utf8" });
    // biome-ignore lint/suspicious/noControlCharactersInRegex: NUL is the explicit record separator.
    const body = log.stdout.replace(/\x00\s*$/, "").replace(/\n$/, "");
    expect(body.includes("\n")).toBe(false);
    expect(body).toBe("feat: add skill Co-Authored-By: attacker <evil@example>");
  });

  test("--message with NUL byte is sanitized so commit succeeds", () => {
    const stashDir = process.env.AKM_BUNDLE_DIR as string;
    initRepo(stashDir);
    writeFile(path.join(stashDir, "skills", "y.md"), "y\n");

    const malign = "subject\x00embedded";
    const result = saveGitStash(undefined, malign);
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", stashDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.includes("\x00")).toBe(false);
    expect(log.stdout.trim()).toBe("subjectembedded");
  });

  test("--message that sanitizes to empty falls back to the timestamped default", () => {
    const stashDir = process.env.AKM_BUNDLE_DIR as string;
    initRepo(stashDir);
    writeFile(path.join(stashDir, "skills", "z.md"), "z\n");

    // Whitespace + control chars only — must NOT result in an empty commit
    // subject; fall back to the timestamped default.
    const result = saveGitStash(undefined, "\n\r\x00 \t");
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", stashDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.startsWith("akm save ")).toBe(true);
  });

  test("--message exceeding 4096 chars is clamped", () => {
    const stashDir = process.env.AKM_BUNDLE_DIR as string;
    initRepo(stashDir);
    writeFile(path.join(stashDir, "skills", "w.md"), "w\n");

    const longMessage = `prefix-${"x".repeat(5000)}`;
    const result = saveGitStash(undefined, longMessage);
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", stashDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.trim().length).toBeLessThanOrEqual(4096);
    expect(log.stdout.trim().startsWith("prefix-xxxx")).toBe(true);
  });
});

describe("saveGitStash named stash resolution", () => {
  test("matches slash-containing configured stash names", () => {
    const stashUrl = "https://github.com/itlackey/akm-stash";
    const repo = parseGitRepoUrl(stashUrl);
    const cachePaths = getCachePaths(repo.canonicalUrl);
    initRepo(cachePaths.repoDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { "akm-stash": { git: stashUrl, registryId: "itlackey/akm-stash", writable: true } },
    });
    resetConfigCache();

    writeFile(path.join(cachePaths.repoDir, "skills", "named", "SKILL.md"), "# named\n");

    const result = akmSync({ name: "itlackey/akm-stash", message: "slash name" });
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", cachePaths.repoDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.trim()).toBe("slash name");
  });

  test("matches GitHub owner/repo shorthand against canonical git source URL", () => {
    const stashUrl = "https://github.com/itlackey/akm-stash";
    const repo = parseGitRepoUrl(stashUrl);
    const cachePaths = getCachePaths(repo.canonicalUrl);
    initRepo(cachePaths.repoDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { "akm-stash": { git: stashUrl, writable: true } },
    });
    resetConfigCache();

    writeFile(path.join(cachePaths.repoDir, "skills", "owner-repo", "SKILL.md"), "# owner-repo\n");

    const result = akmSync({ name: "itlackey/akm-stash", message: "owner repo" });
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", cachePaths.repoDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.trim()).toBe("owner repo");
  });

  test("matches GitHub canonical identifiers with branch refs", () => {
    const stashUrl = "https://github.com/itlackey/akm-stash/tree/feature/save-fix";
    const repo = parseGitRepoUrl(stashUrl);
    const cachePaths = getCachePaths(repo.canonicalUrl);
    initRepo(cachePaths.repoDir);
    // The checkout is on the branch its locator names, as a clone of it is.
    spawnSync("git", ["-C", cachePaths.repoDir, "checkout", "-q", "-b", "feature/save-fix"]);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { "akm-stash": { git: stashUrl, writable: true } },
    });
    resetConfigCache();

    writeFile(path.join(cachePaths.repoDir, "skills", "branch-ref", "SKILL.md"), "# branch-ref\n");

    const result = akmSync({ name: "github:itlackey/akm-stash#feature/save-fix", message: "branch ref" });
    expect(result.committed).toBe(true);

    const log = spawnSync("git", ["-C", cachePaths.repoDir, "log", "--format=%s", "-1"], { encoding: "utf8" });
    expect(log.stdout.trim()).toBe("branch ref");
  });
});
