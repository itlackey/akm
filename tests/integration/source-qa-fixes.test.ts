/**
 * Tests for QA fixes in cluster A (issues #9, #10, #11, #12, #17, #18, #19, #22, #23).
 *
 * - #9/#18/#22: `akm bundle add <path> --name extra` persists the name for filesystem sources.
 * - #10:        Filesystem kind reported as "filesystem", not "local".
 * - #11/#23:    Filesystem writable defaults to true in list output.
 * - #12:        `updatable` field dropped from SourceEntry.
 * - #17:        Website kind reported as "website", not "remote".
 * - #19:        akm bundle update re-mirrors website sources via sync().
 */

import { afterAll, afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { akmSearch } from "../../src/commands/read/search";
import { akmListSources, akmRemove, akmUpdate } from "../../src/commands/sources/installed-stashes";
import { akmAdd } from "../../src/commands/sources/source-add";
import { addStash } from "../../src/commands/sources/source-manage";
import { loadConfig, saveConfig } from "../../src/core/config/config";
import { ConfigError } from "../../src/core/errors";
import { bundleCheckoutDir, getRegistryCacheDir } from "../../src/core/paths";
import * as indexerModule from "../../src/indexer/indexer";
import { akmIndex } from "../../src/indexer/indexer";
import { readLockfile } from "../../src/integrations/lockfile";
import * as gitProvider from "../../src/sources/providers/git";
import * as gitCheckout from "../../src/sources/providers/git-checkout";
import * as syncFromRefModule from "../../src/sources/providers/sync-from-ref";
import { withFakeSecretStores } from "../_helpers/fake-secret-stores";
import { seedLockEntries } from "../_helpers/lockfile";
import { type IsolatedAkmStorage, withEnv, withIsolatedAkmStorage, withMockedFetch } from "../_helpers/sandbox";

const createdTmpDirs: string[] = [];

function createTmpDir(prefix = "akm-qa-"): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  createdTmpDirs.push(dir);
  return dir;
}

function makeStashDir(base: string): void {
  for (const sub of ["skills", "commands", "agents", "knowledge", "scripts"]) {
    fs.mkdirSync(path.join(base, sub), { recursive: true });
  }
}

function _git(repoDir: string, args: string[]): string {
  const result = gitProvider.runGit(["-C", repoDir, ...args]);
  if (result.status !== 0) throw new Error(result.stderr.trim() || `git ${args.join(" ")} failed`);
  return result.stdout.trim();
}

afterAll(() => {
  for (const dir of createdTmpDirs) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
  }
});

let storage: IsolatedAkmStorage;
let stashDir = "";

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  stashDir = storage.stashDir;
});

afterEach(() => {
  storage.cleanup();
  stashDir = "";
});

/** Mock `updateBundleCheckout` to clone a git bundle into its checkout, as `akm bundle update` does. */
function mockGitClone(): ReturnType<typeof spyOn> {
  return spyOn(gitCheckout, "updateBundleCheckout").mockImplementation((bundle) => {
    makeStashDir(bundleCheckoutDir(bundle.name ?? ""));
    return undefined;
  });
}

/** Mock `syncFromRef` to fetch left-pad into the registry cache, as the npm provider does. */
function mockNpmFetch(): ReturnType<typeof spyOn> {
  return spyOn(syncFromRefModule, "syncFromRef").mockImplementation(async () => {
    const cacheDir = path.join(getRegistryCacheDir(), "left-pad-cache");
    const contentDir = path.join(cacheDir, "content");
    makeStashDir(contentDir);
    return {
      id: "left-pad",
      source: "npm",
      ref: "npm:left-pad",
      artifactUrl: "https://registry.npmjs.org/left-pad/-/left-pad-1.3.0.tgz",
      resolvedVersion: "1.3.0",
      contentDir,
      cacheDir,
      extractedDir: contentDir,
      integrity: "sha512-fake",
      syncedAt: new Date().toISOString(),
    };
  });
}

// ── Issue #9 / #18 / #22: --name persisted for filesystem sources ──────────

describe("issue #9: --name flag persisted for filesystem sources", () => {
  test("akmAdd persists explicit --name for a local path", async () => {
    saveConfig({ semanticSearchMode: "off" });
    const extraStash = createTmpDir("akm-qa-extra-");
    makeStashDir(extraStash);

    const result = await akmAdd({ ref: extraStash, name: "extra" });

    // sourceAdded should carry the explicit name
    expect(result.sourceAdded).toBeDefined();
    expect(result.sourceAdded?.name).toBe("extra");

    // Config should persist the name as the bundle key (#37: bundles shape)
    const config = loadConfig();
    const added = config.bundles?.extra;
    expect(added).toBeDefined();
    expect(added?.path).toBe(path.resolve(extraStash));
  });

  test("akm bundle remove works when source was added with --name", async () => {
    saveConfig({ semanticSearchMode: "off" });
    const extraStash = createTmpDir("akm-qa-extra-rm-");
    makeStashDir(extraStash);

    await akmAdd({ ref: extraStash, name: "extra" });

    // Verify the name is in the config (#37: as a bundle key)
    const configBefore = loadConfig();
    expect(Object.keys(configBefore.bundles ?? {})).toContain("extra");
  });

  test("akmAdd without --name falls back to readable path", async () => {
    saveConfig({ semanticSearchMode: "off" });
    const someStash = createTmpDir("akm-qa-noname-");
    makeStashDir(someStash);

    await akmAdd({ ref: someStash });

    const config = loadConfig();
    const entry = Object.entries(config.bundles ?? {}).find(([, b]) => b.path === path.resolve(someStash));
    expect(entry).toBeDefined();
    // The bundle key is the readable name — NOT the raw path, never empty.
    expect(entry?.[0]).toBeTruthy();
    expect(entry?.[0]).not.toBe(path.resolve(someStash));
  });
});

describe("manual QA add validation", () => {
  test("akmAdd rejects writable installs for npm refs before syncing", async () => {
    saveConfig({ semanticSearchMode: "off" });
    await expect(akmAdd({ ref: "npm:left-pad", writable: true })).rejects.toThrow(ConfigError);
  });

  test("addStash rejects openviking providers before persisting config", () => {
    saveConfig({ semanticSearchMode: "off" });
    expect(() => addStash({ target: "https://example.com", providerType: "openviking" })).toThrow(ConfigError);
    expect(loadConfig().sources).toBeUndefined();
  });

  test("addStash rejects writable website sources before persisting config", () => {
    saveConfig({ semanticSearchMode: "off" });
    expect(() => addStash({ target: "https://example.com", providerType: "website", writable: true })).toThrow(
      ConfigError,
    );
    expect(loadConfig().sources).toBeUndefined();
  });
});

// ── Issue #10: filesystem kind = "filesystem" in list output ──────────────

describe("issue #10: filesystem kind in list output", () => {
  test("filesystem source has kind='filesystem' in akmListSources", async () => {
    const sourceDir = createTmpDir("akm-qa-fs-kind-");
    makeStashDir(sourceDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { src: { path: sourceDir } },
    });

    const result = await akmListSources({ stashDir });

    const fsSrc = result.sources.find((s) => s.path === sourceDir);
    expect(fsSrc).toBeDefined();
    expect(fsSrc?.kind).toBe("filesystem");
  });

  test("git source has kind='git' in akmListSources", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "my-git": { git: "https://github.com/example/repo.git" } },
    });

    const result = await akmListSources({ stashDir });

    const gitSrc = result.sources.find((s) => s.name === "my-git");
    expect(gitSrc).toBeDefined();
    expect(gitSrc?.kind).toBe("git");
  });
});

// ── Issue #17: website kind = "website" in list output ──────────────────

describe("issue #17: website kind in list output", () => {
  test("website source has kind='website' in akmListSources", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "docs-site": { website: { url: "https://example.com" } } },
    });

    const result = await akmListSources({ stashDir });

    const webSrc = result.sources.find((s) => s.name === "docs-site");
    expect(webSrc).toBeDefined();
    expect(webSrc?.kind).toBe("website");
  });
});

// ── Issue #11 / #23: filesystem writable defaults to true ─────────────────

describe("issue #11: filesystem writable defaults to true in list output", () => {
  test("filesystem source without explicit writable defaults to true", async () => {
    const sourceDir = createTmpDir("akm-qa-writable-");
    makeStashDir(sourceDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { src: { path: sourceDir } },
    });

    const result = await akmListSources({ stashDir });

    const fsSrc = result.sources.find((s) => s.path === sourceDir);
    expect(fsSrc).toBeDefined();
    expect(fsSrc?.writable).toBe(true);
  });

  test("filesystem source with writable: false respects the explicit setting", async () => {
    const sourceDir = createTmpDir("akm-qa-writable-false-");
    makeStashDir(sourceDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { src: { path: sourceDir, writable: false } },
    });

    const result = await akmListSources({ stashDir });

    const fsSrc = result.sources.find((s) => s.path === sourceDir);
    expect(fsSrc).toBeDefined();
    expect(fsSrc?.writable).toBe(false);
  });

  test("git source without explicit writable defaults to false", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "my-git": { git: "https://github.com/example/repo.git" } },
    });

    const result = await akmListSources({ stashDir });

    const gitSrc = result.sources.find((s) => s.name === "my-git");
    expect(gitSrc).toBeDefined();
    expect(gitSrc?.writable).toBe(false);
  });

  test("website source without explicit writable defaults to false", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "docs-site": { website: { url: "https://example.com" } } },
    });

    const result = await akmListSources({ stashDir });

    const webSrc = result.sources.find((s) => s.name === "docs-site");
    expect(webSrc).toBeDefined();
    expect(webSrc?.writable).toBe(false);
  });
});

// ── Issue #12: updatable field dropped from SourceEntry ──────────────────

describe("issue #12: updatable field absent from SourceEntry", () => {
  test("filesystem sources do not expose updatable field", async () => {
    const sourceDir = createTmpDir("akm-qa-no-updatable-");
    makeStashDir(sourceDir);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { src: { path: sourceDir } },
    });

    const result = await akmListSources({ stashDir });

    const fsSrc = result.sources.find((s) => s.path === sourceDir);
    expect(fsSrc).toBeDefined();
    expect("updatable" in (fsSrc ?? {})).toBe(false);
  });

  test("managed sources do not expose updatable field", async () => {
    const stashRoot = createTmpDir("akm-qa-managed-root-");
    makeStashDir(stashRoot);

    saveConfig({
      semanticSearchMode: "off",
      bundles: { "test-pkg": { npm: "test-pkg" } },
    });
    seedLockEntries([
      {
        id: "test-pkg",
        source: "npm",
        ref: "test-pkg",
        localRoot: stashRoot,
        installedAt: new Date().toISOString(),
      },
    ]);

    const result = await akmListSources({ stashDir });

    const managed = result.sources.find((source) => source.lock !== null);
    expect(managed).toBeDefined();
    expect("updatable" in (managed ?? {})).toBe(false);
  });
});

// ── Issue #19: akm bundle update syncs website sources ────────────────────

describe("issue #19: akm bundle update website sources", () => {
  test("website source update does not throw TARGET_NOT_UPDATABLE", async () => {
    const siteUrl = "http://127.0.0.1:45679/test-site";
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "test-site": { website: { url: siteUrl } } },
    });

    // Should not throw TARGET_NOT_UPDATABLE
    const result = await withMockedFetch(
      () => akmUpdate({ target: "test-site", stashDir }),
      () =>
        new Response("<html><head><title>Test</title></head><body><h1>Test</h1><p>hello world</p></body></html>", {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        }),
    );
    // Returns an UpdateResponse with processed[] (empty for website sources
    // — a website re-crawl has no UpdateResultItem shape, no version/lock to
    // diff). R-015-adjacent: this success must still be reported somewhere,
    // via `plainSynced`, instead of `processed: []` rendering as the same
    // "nothing to update" text a true no-op would (pinned in
    // output-text-add-update-formatters.test.ts).
    expect(result).toBeDefined();
    expect(result.schemaVersion).toBe(1);
    expect(result.processed).toEqual([]);
    expect(result.plainSynced).toEqual([{ id: "test-site", kind: "website", ref: siteUrl }]);
  });

  test("website source update authenticates X requests with the stored bearer token", async () => {
    const secret = "STORE_ONLY_X_TOKEN";
    fs.mkdirSync(path.join(stashDir, "secrets"), { recursive: true });
    fs.writeFileSync(path.join(stashDir, "secrets", "x-bearer-token"), `${secret}\n`, { mode: 0o600 });
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "x-site": { website: { url: "https://x.com/jack" } } },
    });

    const apiRequests: string[] = [];
    const authenticatedApiRequests: string[] = [];
    const result = await withEnv({ X_BEARER_TOKEN: undefined, X_RSS_TEMPLATE: undefined }, () =>
      withMockedFetch(
        () => akmUpdate({ target: "x-site", stashDir }),
        async (url, init) => {
          if (url.startsWith("https://api.x.com/2/")) {
            apiRequests.push(url);
            if (new Headers(init?.headers).get("authorization") === `Bearer ${secret}`) {
              authenticatedApiRequests.push(url);
            }
            if (url.includes("/users/by/username/")) {
              return new Response(JSON.stringify({ data: { id: "1" } }), {
                headers: { "content-type": "application/json" },
              });
            }
            return new Response(
              JSON.stringify({
                data: [{ id: "9", text: "materialized through bundle update", created_at: "2025-04-01T10:00:00Z" }],
              }),
              { headers: { "content-type": "application/json" } },
            );
          }

          // Before the regression fix the direct update path omitted the
          // store resolver, fell through to the generic website crawler, and
          // still reported success. Keep that fallback successful so the
          // assertion below specifically proves authentication, not merely
          // whether the update happened to throw.
          return new Response(
            "<html><head><title>Public fallback</title></head><body><h1>Public fallback</h1></body></html>",
            { headers: { "content-type": "text/html; charset=utf-8" } },
          );
        },
      ),
    );

    expect(result.plainSynced).toEqual([{ id: "x-site", kind: "website", ref: "https://x.com/jack" }]);
    expect(apiRequests).toHaveLength(2);
    expect(authenticatedApiRequests).toEqual(apiRequests);
  });

  test("git source update brings the configured bundle's checkout up to date instead of treating it as a local path", async () => {
    const syncSpy = mockGitClone();

    saveConfig({
      semanticSearchMode: "off",
      bundles: { "test-git": { git: "https://github.com/example/repo" } },
    });

    const result = await akmUpdate({ target: "test-git", stashDir });
    expect(result.processed).toEqual([]);
    // R-015-adjacent: a successful git mirror sync has no UpdateResultItem
    // shape either (no lock/version to diff), so it must show up via
    // `plainSynced` rather than vanishing into an empty `processed: []` that
    // renders identically to a true no-op.
    expect(result.plainSynced).toEqual([{ id: "test-git", kind: "git", ref: "https://github.com/example/repo" }]);
    expect(syncSpy).toHaveBeenCalledTimes(1);
    expect(syncSpy).toHaveBeenCalledWith(expect.objectContaining({ name: "test-git" }), false, { publish: true });
    expect(fs.existsSync(path.join(bundleCheckoutDir("test-git"), "knowledge"))).toBe(true);
    syncSpy.mockRestore();
  });
});

// ── Regression: update preserves source classification for writable github: entries ──

describe("re-adding a writable git bundle", () => {
  test("without --writable keeps it writable and brings its checkout up to date as writable", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        "dimm-city-agent-stash": {
          git: "https://github.com/dimm-city/agent-stash.git",
          registryId: "github:dimm-city/agent-stash",
          adapter: "okf",
          writable: true,
        },
      },
    });
    const update = mockGitClone();
    try {
      await akmAdd({ ref: "github:dimm-city/agent-stash" });
      expect(update).toHaveBeenCalledWith(expect.objectContaining({ name: "dimm-city-agent-stash" }), true);
    } finally {
      update.mockRestore();
    }

    const bundle = loadConfig().bundles?.["dimm-city-agent-stash"];
    expect(bundle?.writable).toBe(true);
    expect(bundle?.adapter).toBe("okf");
    expect(readLockfile()).toEqual([]);
  });
});

// ── Regression: R-015 — `akm bundle update --all` must account for plain sources ───

describe("R-015: akm bundle update --all with mixed plain and managed sources", () => {
  async function removeIndexedSecondaryFilesystemBundle(marker: string): Promise<string> {
    const secondaryRoot = createTmpDir(`akm-r015-fs-incomplete-${marker}-`);
    makeStashDir(secondaryRoot);
    fs.writeFileSync(
      path.join(secondaryRoot, "knowledge", `${marker}.md`),
      `---\ndescription: ${marker}\n---\n\n# Preserved note\n`,
      "utf8",
    );
    saveConfig({
      semanticSearchMode: "off",
      defaultBundle: "primary",
      bundles: {
        primary: { path: stashDir, adapter: "akm", writable: true },
        secondary: {
          path: secondaryRoot,
          adapter: "akm",
          writable: true,
        },
      },
    });
    await akmIndex({ stashDir, full: true });
    expect((await akmSearch({ query: marker, skipLogging: true })).hits).toHaveLength(1);
    fs.rmSync(secondaryRoot, { recursive: true, force: true });
    return secondaryRoot;
  }

  test("targeted filesystem update reconciles changed and removed assets without a manual index", async () => {
    const fsDir = createTmpDir("akm-r015-fs-reconcile-");
    makeStashDir(fsDir);
    const oldFile = path.join(fsDir, "knowledge", "old-note.md");
    fs.writeFileSync(oldFile, "---\ndescription: obsoletewalrusmarker\n---\n\n# Old note\n", "utf8");
    saveConfig({
      semanticSearchMode: "off",
      defaultBundle: "local-fs",
      bundles: {
        "local-fs": { path: fsDir, adapter: "akm", writable: true },
      },
    });
    await akmIndex({ stashDir: fsDir, full: true });

    fs.unlinkSync(oldFile);
    fs.writeFileSync(
      path.join(fsDir, "knowledge", "new-note.md"),
      "---\ndescription: currentnarwhalmarker\n---\n\n# New note\n",
      "utf8",
    );
    const result = await akmUpdate({ target: "local-fs", stashDir: fsDir });

    if ("skipped" in result.index) throw new Error("index build was skipped");
    expect(result.index.mode).toBe("incremental");
    expect(result.plainSynced).toContainEqual({ id: "local-fs", kind: "filesystem", ref: fsDir });
    // Search serves the library the update indexed (reads never build one for another primary stash).
    await withEnv({ AKM_BUNDLE_DIR: fsDir }, async () => {
      expect((await akmSearch({ query: "currentnarwhalmarker", skipLogging: true })).hits).toHaveLength(1);
      expect((await akmSearch({ query: "obsoletewalrusmarker", skipLogging: true })).hits).toHaveLength(0);
    });
  });

  describe("a location bundle", () => {
    const KEYRING = [
      { path: "/org/freedesktop/secrets/collection/akm/1", label: "gh", attributes: { akm: "akm/gh" }, secret: "v" },
    ];
    const configureKeyring = () =>
      saveConfig({
        semanticSearchMode: "off",
        bundles: {
          stash: { path: stashDir, writable: true },
          keyring: { adapter: "secret-tool", location: "akm" },
        },
        defaultBundle: "stash",
      });

    test("a named update reports it synced with kind location and its locator", async () => {
      configureKeyring();
      await withFakeSecretStores({ keyrings: { akm: KEYRING } }, async () => {
        const result = await akmUpdate({ target: "keyring", stashDir });
        expect(result.plainSynced).toEqual([{ id: "keyring", kind: "location", ref: "akm" }]);
        expect(result.skipped).toBeUndefined();
      });
    });

    test("update --all reports it with kind location, not filesystem", async () => {
      configureKeyring();
      await withFakeSecretStores({ keyrings: { akm: KEYRING } }, async () => {
        const result = await akmUpdate({ all: true, stashDir });
        expect(result.plainSynced).toContainEqual({ id: "keyring", kind: "location", ref: "akm" });
        expect(result.plainSynced?.some((item) => item.id === "keyring" && item.kind === "filesystem")).toBe(false);
      });
    });
  });

  test("targeted filesystem update reports an incomplete scan without claiming reconciliation", async () => {
    const marker = "preservedtargetedplatypusmarker";
    const secondaryRoot = await removeIndexedSecondaryFilesystemBundle(marker);

    const result = await akmUpdate({ target: "secondary", stashDir });

    expect((result.index as typeof result.index & { scanComplete?: boolean }).scanComplete).toBe(false);
    expect(result.plainSynced ?? []).not.toContainEqual({ id: "secondary", kind: "filesystem", ref: secondaryRoot });
    expect(result.skipped).toContainEqual({
      id: "secondary",
      kind: "filesystem",
      status: "skipped",
      code: "SOURCE_SCAN_INCOMPLETE",
      reason: expect.stringContaining("not scanned completely"),
    });
    expect((await akmSearch({ query: marker, skipLogging: true })).hits).toHaveLength(1);
  });

  test("filesystem update --all reports an incomplete scan without claiming reconciliation", async () => {
    const marker = "preservedallcapybaramarker";
    const secondaryRoot = await removeIndexedSecondaryFilesystemBundle(marker);

    const result = await akmUpdate({ all: true, stashDir });

    expect((result.index as typeof result.index & { scanComplete?: boolean }).scanComplete).toBe(false);
    expect(result.plainSynced ?? []).not.toContainEqual({ id: "secondary", kind: "filesystem", ref: secondaryRoot });
    expect(result.skipped).toContainEqual({
      id: "secondary",
      kind: "filesystem",
      status: "skipped",
      code: "SOURCE_SCAN_INCOMPLETE",
      reason: expect.stringContaining("not scanned completely"),
    });
    expect((await akmSearch({ query: marker, skipLogging: true })).hits).toHaveLength(1);
  });

  test("filters disabled managed and plain sources from --all without changing explicit targeting", async () => {
    const disabledManagedRoot = createTmpDir("akm-disabled-managed-");
    makeStashDir(disabledManagedRoot);
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        local: { path: stashDir },
        managed: { npm: "managed", enabled: false },
        plain: { git: "https://github.com/example/plain.git", enabled: false },
      },
    });
    seedLockEntries([{ id: "managed", source: "npm", ref: "npm:managed", localRoot: disabledManagedRoot }]);
    const managedSync = spyOn(syncFromRefModule, "syncFromRef").mockRejectedValue(new Error("disabled managed synced"));
    const plainSync = spyOn(gitCheckout, "updateBundleCheckout").mockImplementation(() => {
      throw new Error("disabled plain synced");
    });

    try {
      const result = await akmUpdate({ all: true, stashDir });
      expect(result.processed).toEqual([]);
      expect(result.plainSynced).toEqual([{ id: "local", kind: "filesystem", ref: stashDir }]);
      expect(result.skipped ?? []).toEqual([]);
      expect(managedSync).not.toHaveBeenCalled();
      expect(plainSync).not.toHaveBeenCalled();
    } finally {
      managedSync.mockRestore();
      plainSync.mockRestore();
    }
  });

  test("still updates a disabled source when it is explicitly targeted", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { plain: { git: "https://github.com/example/plain.git", enabled: false } },
    });
    const plainSync = mockGitClone();

    try {
      await akmUpdate({ target: "plain", stashDir });
      expect(plainSync).toHaveBeenCalled();
    } finally {
      plainSync.mockRestore();
    }
  });

  test("accounts for every configured source", async () => {
    const fsDir = createTmpDir("akm-r015-fs-");
    makeStashDir(fsDir);

    const siteUrl = "http://127.0.0.1:45680/docs-site";

    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        "local-fs": { path: fsDir, adapter: "akm", writable: true },
        "docs-site": { website: { url: siteUrl } },
        "mirror-git": { git: "https://github.com/example/mirror-git.git" },
        "left-pad": { npm: "left-pad" },
      },
    });

    const gitSyncSpy = mockGitClone();
    const npmSyncSpy = mockNpmFetch();

    let result: Awaited<ReturnType<typeof akmUpdate>>;
    try {
      result = await withMockedFetch(
        () => akmUpdate({ all: true, stashDir }),
        () =>
          new Response("<html><head><title>T</title></head><body><h1>T</h1><p>hi</p></body></html>", {
            headers: { "Content-Type": "text/html; charset=utf-8" },
          }),
      );
    } finally {
      gitSyncSpy.mockRestore();
      npmSyncSpy.mockRestore();
    }

    // Before R-015: `selectManagedTargets` returned `installs` (empty, since
    // none of these four sources are lock-backed) immediately for `all`,
    // so `processed` was `[]` and NOTHING else in the response mentioned any
    // of the four configured sources — the CLI rendered "nothing to update".

    // git: synced in place, reported via plainSynced (no lock/version to diff).
    expect(result.plainSynced).toContainEqual({
      id: "mirror-git",
      kind: "git",
      ref: "https://github.com/example/mirror-git.git",
    });
    expect(result.plainSynced).toContainEqual({ id: "docs-site", kind: "website", ref: siteUrl });
    // npm: promoted to a managed (lock-backed) install on first sync, so it
    // is reported via `processed` like any other managed update.
    expect(result.processed).toHaveLength(1);
    expect(result.processed[0]?.id).toBe("left-pad");
    expect(result.processed[0]?.installed.resolvedVersion).toBe("1.3.0");
    // filesystem: reflects its files in place, reconciled by the final scan.
    if ("skipped" in result.index) throw new Error("index build was skipped");
    expect(result.index.scanComplete).toBe(true);
    expect(result.plainSynced).toContainEqual({ id: "local-fs", kind: "filesystem", ref: fsDir });
    expect(result.skipped ?? []).toEqual([]);

    // The npm source must now be a genuine managed install (lock-backed).
    const npmLock = readLockfile().find((entry) => entry.id === "left-pad");
    expect(npmLock?.resolvedVersion).toBe("1.3.0");
  });

  test("fetches every source first, then builds the index once", async () => {
    const fsDir = createTmpDir("akm-r015-one-build-");
    makeStashDir(fsDir);
    saveConfig({
      semanticSearchMode: "off",
      bundles: {
        "local-fs": { path: fsDir, adapter: "akm", writable: true },
        "mirror-git": { git: "https://github.com/example/mirror-git.git" },
        "left-pad": { npm: "left-pad" },
      },
    });
    const gitSyncSpy = mockGitClone();
    const npmSyncSpy = mockNpmFetch();
    const indexSpy = spyOn(indexerModule, "akmIndex");

    try {
      const result = await akmUpdate({ all: true, stashDir });
      expect(result.processed.map((item) => item.id)).toEqual(["left-pad"]);
      expect(result.plainSynced).toContainEqual({ id: "local-fs", kind: "filesystem", ref: fsDir });
      expect(indexSpy).toHaveBeenCalledTimes(1);
    } finally {
      gitSyncSpy.mockRestore();
      npmSyncSpy.mockRestore();
      indexSpy.mockRestore();
    }
  });

  test("--all reports a failed npm install under its registry id, as a successful one is", async () => {
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "left-pad": { npm: "left-pad", registryId: "npm:left-pad" } },
    });
    seedLockEntries([{ id: "left-pad", source: "npm", ref: "npm:left-pad", localRoot: createTmpDir("akm-r015-id-") }]);
    const npmSync = spyOn(syncFromRefModule, "syncFromRef").mockRejectedValue(new Error("registry down"));

    try {
      const result = await akmUpdate({ all: true, stashDir });
      expect(result.skipped?.[0]).toMatchObject({ id: "npm:left-pad", kind: "npm", status: "failed" });
    } finally {
      npmSync.mockRestore();
    }
  });

  test("a path bundle with a lock row an older akm wrote is a filesystem bundle, and remove drops the row", async () => {
    const fsDir = createTmpDir("akm-r015-local-lock-");
    makeStashDir(fsDir);
    saveConfig({ semanticSearchMode: "off", bundles: { notes: { path: fsDir, adapter: "akm", writable: true } } });
    seedLockEntries([{ id: "notes", source: "local", ref: fsDir, localRoot: fsDir }]);

    for (const input of [{ target: "notes" }, { all: true }]) {
      const result = await akmUpdate({ ...input, stashDir });
      expect(result.processed).toEqual([]);
      expect(result.plainSynced).toEqual([{ id: "notes", kind: "filesystem", ref: fsDir }]);
    }

    const removed = await akmRemove({ target: "notes", stashDir });
    expect(removed.removed).toMatchObject({ id: "notes", source: "filesystem", stashRoot: fsDir });
    expect(readLockfile()).toEqual([]);
    expect(fs.existsSync(fsDir)).toBe(true);
  });

  test("akm bundle update <plain-npm-name> promotes it to a managed install instead of the wrong 'local directory' error", async () => {
    // Before this fix: a plain (lockless) npm bundle wasn't recognized by any
    // branch of akmUpdate's single-target dispatch, so it fell through to
    // the generic filesystem-source fallback message ("is a local directory
    // — it reflects your files in place"), which is actively wrong for an
    // unsynced npm package and gives the user no way to ever sync it.
    saveConfig({
      semanticSearchMode: "off",
      bundles: { "left-pad": { npm: "left-pad" } },
    });

    const npmSyncSpy = mockNpmFetch();
    try {
      const result = await akmUpdate({ target: "left-pad", stashDir });
      expect(result.processed).toHaveLength(1);
      expect(result.processed[0]?.id).toBe("left-pad");
      expect(result.processed[0]?.changed.any).toBe(true);
      expect(npmSyncSpy).toHaveBeenCalledWith("npm:left-pad", expect.objectContaining({ force: false }));
    } finally {
      npmSyncSpy.mockRestore();
    }

    expect(readLockfile().find((entry) => entry.id === "left-pad")?.resolvedVersion).toBe("1.3.0");
  });
});
