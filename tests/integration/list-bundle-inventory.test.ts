// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import fs from "node:fs";
import path from "node:path";
import { main } from "../../src/cli";
import { loadSubCommands } from "../../src/cli/command-traits";
import { akmListSources } from "../../src/commands/sources/installed-stashes";
import { resetConfigCache } from "../../src/core/config/config";
import { getDbPath } from "../../src/core/paths";
import type { IndexDocument } from "../../src/indexer/passes/metadata";
import { writeLockfile } from "../../src/integrations/lockfile";
import { getCachePaths, parseGitRepoUrl } from "../../src/sources/providers/git";
import { closeDatabase, openIndexDatabase } from "../../src/storage/repositories/index-connection";
import { upsertEntry } from "../../src/storage/repositories/index-entries-repository";
import type { EntryProvenance } from "../../src/storage/repositories/index-entry-types";
import { runCliCapture } from "../_helpers/cli";
import { type IsolatedAkmStorage, withIsolatedAkmStorage, writeSandboxConfig } from "../_helpers/sandbox";

// These tests read the whole command tree, whose commands are imported on demand.
await loadSubCommands(main);

let storage: IsolatedAkmStorage;

beforeEach(() => {
  storage = withIsolatedAkmStorage();
  resetConfigCache();
});

afterEach(() => {
  storage.cleanup();
  resetConfigCache();
});

function indexItem(bundleId: string, type: string, conceptId: string): void {
  const provenance: EntryProvenance = {
    itemRef: `${bundleId}//${conceptId}`,
    bundleId,
    conceptId,
    adapterId: "akm",
  };
  const entry: IndexDocument = { type, name: conceptId.split("/").slice(1).join("/"), tags: [] };
  const db = openIndexDatabase(getDbPath());
  try {
    upsertEntry(db, `${storage.stashDir}/${conceptId}`, entry, provenance);
  } finally {
    closeDatabase(db);
  }
}

async function configureInventory(): Promise<void> {
  writeSandboxConfig({
    bundles: {
      primary: {
        path: storage.stashDir,
        adapter: "akm",
        writable: true,
      },
      catalog: {
        git: "https://example.test/catalog.git",
        registryId: "github:example/catalog",
        adapter: "akm",
        root: "content",
      },
    },
    defaultBundle: "primary",
  });
  await writeLockfile([
    {
      id: "catalog",
      source: "git",
      ref: "git:https://example.test/catalog.git",
      resolvedVersion: "1.2.3",
      resolvedRevision: "abc123",
      integrity: "sha256-deadbeef",
      localRoot: storage.cacheDir,
      installedAt: "2026-07-20T00:00:00.000Z",
    },
  ]);
  indexItem("primary", "skill", "skills/review");
  indexItem("catalog", "knowledge", "knowledge/api");
  indexItem("catalog", "knowledge", "knowledge/cli");
  resetConfigCache();
}

describe("akm list bundle inventory", () => {
  // 0.9 CLI overhaul (S7): `akm bundle` is now the canonical group housing
  // `create`/`add`/`list`/`show`/`remove`/`update` (src/commands/sources/
  // bundle-cli.ts) — the guard that used to pin its ABSENCE here predates the
  // overhaul and is obsolete; see tests/integration/commands/bundle-cli-
  // envelope.test.ts for the group's own envelope coverage.
  test("the bundle command namespace is registered exactly once", () => {
    expect(typeof (main.subCommands as Record<string, unknown>).bundle).toBe("object");
  });

  test("joins desired config, lock state, adapter, and indexed counts", async () => {
    await configureInventory();

    const result = await akmListSources({ stashDir: storage.stashDir });
    expect(result.defaultBundle).toBe("primary");
    expect(result.totalSources).toBe(2);

    const byName = new Map(result.sources.map((source) => [source.name, source]));
    expect(byName.get("primary")).toMatchObject({
      kind: "filesystem",
      default: true,
      source: { kind: "path", locator: storage.stashDir },
      adapter: "akm",
      detected: false,
      components: [{ name: "main", adapter: "akm", detected: false }],
      lock: null,
      itemCount: 1,
      byType: { skill: 1 },
    });
    expect(byName.get("catalog")).toMatchObject({
      kind: "git",
      default: false,
      source: { kind: "git", locator: "https://example.test/catalog.git" },
      registryId: "github:example/catalog",
      adapter: "akm",
      detected: false,
      components: [{ name: "main", root: "content", adapter: "akm", detected: false }],
      lock: {
        source: "git",
        ref: "git:https://example.test/catalog.git",
        resolvedVersion: "1.2.3",
        resolvedRevision: "abc123",
        integrity: "sha256-deadbeef",
        localRoot: storage.cacheDir,
        installedAt: "2026-07-20T00:00:00.000Z",
      },
      itemCount: 2,
      byType: { knowledge: 2 },
    });
  });

  test("a git bundle with no lock entry lists the mirror search reads, once it is cloned", async () => {
    const url = "https://example.test/config-only.git";
    writeSandboxConfig({
      bundles: {
        primary: { path: storage.stashDir, adapter: "akm", writable: true },
        "config-only": { git: url, adapter: "akm", writable: true },
      },
      defaultBundle: "primary",
    });
    resetConfigCache();
    const listed = async () =>
      (await akmListSources({ stashDir: storage.stashDir })).sources.find((source) => source.name === "config-only");

    // Not cloned yet: no path, as before.
    expect((await listed())?.path).toBeUndefined();
    expect((await listed())?.status.exists).toBe(true);

    const repoDir = getCachePaths(parseGitRepoUrl(url).canonicalUrl).repoDir;
    fs.mkdirSync(path.join(repoDir, "agents"), { recursive: true });
    expect(await listed()).toMatchObject({ path: repoDir, lock: null, status: { exists: true } });
    expect((await listed())?.version).toBeUndefined();
  });

  test("filters by current provider kinds", async () => {
    await configureInventory();
    const result = await akmListSources({ stashDir: storage.stashDir, kind: ["git"] });
    expect(result.sources.map((source) => source.name)).toEqual(["catalog"]);
  });

  test("the CLI emits the enriched list shape", async () => {
    await configureInventory();
    const result = await runCliCapture(["bundle", "list", "--format", "json"]);
    expect(result.code).toBe(0);
    const output = JSON.parse(result.stdout);
    expect(output.shape).toBe("list");
    expect(output.defaultBundle).toBe("primary");
    expect(output.sources[0]).toHaveProperty("itemCount");
    expect(output.sources[0]).toHaveProperty("lock");
  });

  // #908/#909: `akm bundle list` must disclose, per bundle, the EFFECTIVE
  // adapter and whether it came from auto-detection — before this, an
  // auto-detected adapter was invisible (no "adapter" field at all when no
  // bundle was configured), which is how a mixed-layout bundle's silent
  // shadowing (#908) and an invalid adapter's silent fallback (#909) both
  // escaped notice on the one command an operator would check first.
  test("bundle list reports the effective adapter and detected, and the deprecated components list", async () => {
    const agentSkillsFixture = path.resolve(import.meta.dir, "..", "fixtures", "bundles", "agent-skills");
    writeSandboxConfig({
      semanticSearchMode: "off",
      bundles: {
        primary: {
          path: storage.stashDir,
          adapter: "akm",
          writable: true,
        },
        // No `adapter`: it is auto-detected, never persisted here.
        auto: { path: agentSkillsFixture },
      },
      defaultBundle: "primary",
    });
    resetConfigCache();

    const result = await akmListSources({ stashDir: storage.stashDir });
    const byName = new Map(result.sources.map((source) => [source.name, source]));

    expect(byName.get("primary")).toMatchObject({ adapter: "akm", detected: false });
    expect(byName.get("auto")).toMatchObject({ adapter: "agent-skills", detected: true });
    // Deprecated (removed in 0.11): the one-entry list keeps its 0.10 content, which is what the config's component held.
    expect(byName.get("primary")?.components).toEqual([{ name: "main", adapter: "akm", detected: false }]);
    expect(byName.get("auto")?.components).toEqual([{ name: "main", adapter: "agent-skills", detected: true }]);
  });
  test("bundle list shows a location bundle as a location source, writable by the one default", async () => {
    writeSandboxConfig({
      semanticSearchMode: "off",
      bundles: {
        primary: { path: storage.stashDir, adapter: "akm", writable: true },
        keyring: { adapter: "secret-tool", location: "akm" },
        vault: { adapter: "azure-key-vault", location: "team-vault", writable: false },
      },
      defaultBundle: "primary",
    });
    resetConfigCache();

    const result = await runCliCapture(["bundle", "list", "--format", "json"]);
    expect(result.code).toBe(0);
    const byName = new Map((JSON.parse(result.stdout).sources as { name: string }[]).map((s) => [s.name, s]));
    expect(byName.get("keyring")).toMatchObject({
      kind: "location",
      source: { kind: "location", locator: "akm" },
      adapter: "secret-tool",
      writable: true,
    });
    expect(byName.get("vault")).toMatchObject({
      source: { kind: "location", locator: "team-vault" },
      writable: false,
    });
  });
});
