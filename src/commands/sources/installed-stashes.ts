// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Source operations: list, remove, update.
 *
 * Provides unified operations across all configured bundle source providers.
 * The CLI's `akm bundle list`, `akm bundle remove`, and `akm bundle update` commands are wired here.
 *
 * A registry-managed source is a `bundles.<slug>` entry (the desired locator)
 * paired with a lock entry (the resolved `localRoot`/version). A bundle that has
 * a lock entry is "managed" (installed from a registry and refreshed by
 * `akm bundle update`); a bundle with no lock is a plain filesystem/git/website source.
 */

import fs from "node:fs";
import path from "node:path";
import { bundleStorageExists, detectBundleAdapter } from "../../core/assets/gate";
import { isWithin, resolveStashDir, toErrorMessage } from "../../core/common";
import type { AkmConfig, BundleConfigEntry } from "../../core/config/config";
import { bundleEntryToSourceEntry, getSources, loadConfig, mutateConfig } from "../../core/config/config";
import { retiredBundleComponents } from "../../core/config/config-file-forms";
import { AkmError, ConfigError, NotFoundError, UsageError } from "../../core/errors";
import { isGitBackedStash } from "../../core/git-path-safety";
import { withAssetMutationLease } from "../../core/index-writer-lock";
import { isPathAbsent } from "../../core/path-access";
import { getDbPath, getRegistryCacheDir } from "../../core/paths";
import { warn } from "../../core/warn";
import { resolveWritable } from "../../core/write-source";
import {
  buildIndex,
  indexSummary,
  isSkippedIndexBuild,
  type SkippedIndexBuild,
  withIndexBuildLock,
} from "../../indexer/index-build";
import type { SemanticSearchStatus } from "../../indexer/index-context";
import type { IndexOptions, IndexResponse } from "../../indexer/indexer";
import { listedBundleRoot } from "../../indexer/search/search-source";
import type { LockfileEntry } from "../../integrations/lockfile";
import { readLockfile, removeLockEntry, upsertLockEntry } from "../../integrations/lockfile";
import { parseRegistryRef, resolveRegistryArtifact } from "../../registry/resolve";
import type { InstalledBundle, InstallKind } from "../../registry/types";
import { parseGitRepoUrl, syncMirroredRepo } from "../../sources/providers/git";
import { gitBundleCheckout, gitCredentialFor, gitEnvFor } from "../../sources/providers/git-checkout";
import { assertCheckoutHasNoLocalWork } from "../../sources/providers/git-install";
import { type Pulled, pullBundle } from "../../sources/providers/git-pull";
import { cleanupDirectoryBestEffort, deletableSnapshotDir, leaveCheckout } from "../../sources/providers/install-dir";
import type { SourceLockData } from "../../sources/providers/install-types";
import { installRevisionDir, isDirectory } from "../../sources/providers/provider-utils";
import { syncFromRef } from "../../sources/providers/sync-from-ref";
import { createWebsiteProvider } from "../../sources/providers/website";
import { storeSecretResolver } from "../../sources/snapshot-fetchers/secret-seam";
import { ensureWebsiteMirror } from "../../sources/snapshot-fetchers/website-ingest";
import type {
  RemoveResponse,
  SourceDescriptor,
  SourceEntry,
  SourceKind,
  SourceListResponse,
  SourceLock,
  UpdatePlainSyncedItem,
  UpdateResponse,
  UpdateResultItem,
  UpdateSkippedItem,
} from "../../sources/types";
import type { Database } from "../../storage/database";
import { closeDatabase, openReadonlyExistingDatabase } from "../../storage/repositories/index-connection";
import { getAllEntries } from "../../storage/repositories/index-entries-repository";
import { readSemanticSearchState, semanticSearchStatus } from "../health/semantic-search-check";
import { removeBundleFromConfig } from "./bundle-config-ops";
import { removeStash, resolveBundleTarget } from "./source-manage";

/**
 * A registry-managed source: its `bundles` entry (desired locator) joined with
 * its lock entry (resolved cache state). `installId` is the original registry id
 * — the bundle's preserved `registryId`, else the slug-legal bundle key used
 * verbatim.
 */
interface ManagedInstall {
  bundleKey: string;
  installId: string;
  source: InstallKind;
  ref: string;
  localRoot: string;
  installedAt: string;
  resolvedVersion?: string;
  resolvedRevision?: string;
  writable: boolean;
  requiredRoots: string[];
  credential?: string;
}

/** Enumerate the registry-managed installs (lock-backed bundles) in a config. */
function listManagedInstalls(config: AkmConfig): ManagedInstall[] {
  const bundles = config.bundles ?? {};
  const locks = new Map(readLockfile().map((entry) => [entry.id, entry]));
  const out: ManagedInstall[] = [];
  for (const [key, bundle] of Object.entries(bundles)) {
    const lock = locks.get(key);
    if (!lock) continue; // only lock-backed bundles are registry-managed
    out.push({
      bundleKey: key,
      installId: bundle.registryId ?? key,
      source: lock.source,
      ref: lock.ref,
      localRoot: lock.localRoot ?? "",
      installedAt: lock.installedAt ?? "",
      resolvedVersion: lock.resolvedVersion,
      resolvedRevision: lock.resolvedRevision,
      writable: bundle.writable === true,
      requiredRoots: lock.localRoot ? [path.resolve(lock.localRoot, bundle.root ?? ".")] : [],
      ...(bundle.credential !== undefined ? { credential: bundle.credential } : {}),
    });
  }
  return out;
}

function describeBundleSource(entry: BundleConfigEntry): SourceDescriptor {
  if (entry.path) return { kind: "path", locator: entry.path };
  if (entry.git) return { kind: "git", locator: entry.git };
  // asset-io: config the config entry's kind, described
  if (entry.location !== undefined) return { kind: "location", locator: entry.location };
  if (entry.website) {
    return {
      kind: "website",
      locator: entry.website.url,
      ...(entry.website.maxPages !== undefined ? { maxPages: entry.website.maxPages } : {}),
    };
  }
  return { kind: "npm", locator: entry.npm ?? "" };
}

/**
 * `{ adapter, detected }` disclosure (#908/#909): `adapter` is the EFFECTIVE
 * adapter (explicit config, or auto-detected via the same ordered probe `akm
 * index` uses) and `detected` is `true` exactly when no explicit `adapter` was
 * configured. Before this, an auto-detected adapter was invisible on `akm bundle
 * list` — a mixed-layout bundle silently shadowed by a narrower adapter (#908)
 * gave no sign a choice had even been made. `bundleRoot` is the bundle's
 * resolved root (lock `localRoot` or its plain `path`), or `undefined` when
 * neither is known yet (an unresolved registry/website source) — detection is
 * skipped in that case rather than probing a path that may not exist.
 */
function describeAdapter(
  entry: BundleConfigEntry,
  bundleRoot: string | undefined,
): { adapter: string; detected: boolean } {
  if (entry.adapter !== undefined) return { adapter: entry.adapter, detected: false };
  const contentRoot = bundleRoot !== undefined ? path.resolve(bundleRoot, entry.root ?? ".") : undefined;
  return { adapter: contentRoot !== undefined ? detectBundleAdapter(contentRoot) : "akm", detected: true };
}

/**
 * Deprecated, removed in 0.11: the one-entry `components` list `akm bundle list` showed before a bundle named its
 * adapter itself. It holds what the config's component held (its name, and its root and writable when it had them), or
 * for a bundle with none the implicit `main` one.
 */
function describeComponents(
  entry: BundleConfigEntry,
  described: { adapter: string; detected: boolean },
  written: { name: string; root?: string; writable?: boolean } | undefined,
): SourceEntry["components"] {
  const root = written === undefined ? entry.root : written.root;
  return [
    {
      name: written?.name ?? "main",
      ...(root !== undefined ? { root } : {}),
      ...described,
      ...(written?.writable !== undefined ? { writable: written.writable } : {}),
    },
  ];
}

function describeLock(entry: LockfileEntry | undefined): SourceLock | null {
  if (!entry) return null;
  return {
    source: entry.source,
    ref: entry.ref,
    ...(entry.resolvedVersion !== undefined ? { resolvedVersion: entry.resolvedVersion } : {}),
    ...(entry.resolvedRevision !== undefined ? { resolvedRevision: entry.resolvedRevision } : {}),
    ...(entry.integrity !== undefined ? { integrity: entry.integrity } : {}),
    ...(entry.localRoot !== undefined ? { localRoot: entry.localRoot } : {}),
    ...(entry.installedAt !== undefined ? { installedAt: entry.installedAt } : {}),
  };
}

interface BundleCounts {
  itemCount: number;
  byType: Record<string, number>;
}

function readBundleCounts(): Map<string, BundleCounts> {
  const counts = new Map<string, BundleCounts>();
  const dbPath = getDbPath();
  // An empty map renders as `itemCount: 0` for every bundle — indistinguishable
  // from "these bundles really are empty". Only a never-built index gets to say
  // that silently; an unreadable one falls through to the opener and is
  // reported by the `warn` in the catch below (#791).
  if (isPathAbsent(dbPath)) return counts;

  let db: Database | undefined;
  try {
    db = openReadonlyExistingDatabase(dbPath);
    if (!db) return counts;
    for (const row of getAllEntries(db)) {
      if (!row.bundleId) continue;
      const count = counts.get(row.bundleId) ?? { itemCount: 0, byType: {} };
      count.itemCount += 1;
      count.byType[row.entry.type] = (count.byType[row.entry.type] ?? 0) + 1;
      counts.set(row.bundleId, count);
    }
  } catch (error) {
    warn(`[akm bundle list] failed to read bundle counts from ${dbPath}: ${String(error)}`);
  } finally {
    if (db) {
      try {
        closeDatabase(db);
      } catch {
        // The inventory read is already complete; a close failure is non-fatal.
      }
    }
  }
  return counts;
}

export async function akmListSources(input?: { stashDir?: string; kind?: SourceKind[] }): Promise<SourceListResponse> {
  const stashDir = input?.stashDir ?? resolveStashDir();
  const config = loadConfig();
  const kindFilter = input?.kind;
  const locks = new Map(readLockfile().map((entry) => [entry.id, entry]));
  const counts = readBundleCounts();
  const retired = retiredBundleComponents();

  const sources: SourceEntry[] = [];

  for (const bundle of getSources(config)) {
    const key = bundle.name ?? bundle.path ?? bundle.url ?? "unknown";
    const configured = config.bundles?.[key];
    if (!configured) continue;
    const lock = locks.get(key);
    const kind = bundle.type as SourceKind;
    if (kindFilter && !kindFilter.includes(kind)) continue;
    const root = listedBundleRoot(bundle, lock?.localRoot);
    const described = describeAdapter(configured, root || undefined);
    const bundleCounts = counts.get(key) ?? { itemCount: 0, byType: {} };
    sources.push({
      name: key,
      kind,
      default: key === config.defaultBundle,
      source: describeBundleSource(configured),
      ...(root ? { path: root } : {}),
      ...(lock ? { ref: lock.ref } : {}),
      provider: bundle.url != null ? bundle.type : undefined,
      ...(lock?.resolvedVersion !== undefined ? { version: lock.resolvedVersion } : {}),
      writable: resolveWritable(bundle),
      ...(configured.registryId !== undefined ? { registryId: configured.registryId } : {}),
      ...described,
      components: describeComponents(configured, described, retired.get(key)),
      lock: describeLock(lock),
      itemCount: bundleCounts.itemCount,
      byType: bundleCounts.byType,
      status: {
        exists:
          // asset-io: config a config entry with a location and adapter is probed through its adapter
          configured.location !== undefined && configured.adapter !== undefined
            ? bundleStorageExists({
                name: key,
                path: root,
                location: configured.location,
                adapterId: configured.adapter,
              })
            : root
              ? isDirectory(root)
              : true,
      },
    });
  }

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    defaultBundle: config.defaultBundle ?? null,
    sources,
    totalSources: sources.length,
  };
}

/**
 * Removing a git bundle deletes or abandons its checkout: refuse while the checkout holds work that exists
 * nowhere else. The person pushes, moves or discards it, then removes again.
 */
function assertRemovableCheckout(repoDir: string | undefined): void {
  if (repoDir) assertCheckoutHasNoLocalWork(repoDir, `Git bundle checkout at ${repoDir}`);
}

export async function akmRemove(input: { target: string; stashDir?: string }): Promise<RemoveResponse> {
  const target = input.target.trim();
  if (!target)
    throw new UsageError(
      "Target is required. Provide the source id, ref, path, URL, or name (e.g. `akm bundle remove npm:@scope/stash` or `akm bundle remove ~/my-stash`).",
    );

  const stashDir = input.stashDir ?? resolveStashDir();
  const config = loadConfig();
  const key = resolveBundleTarget(config, target);
  if (!key) throw new NotFoundError(`No matching source for target: ${target}`, "SOURCE_NOT_FOUND");

  // Registry-managed installs (lock-backed bundles) lose their lock entry too.
  const managed = listManagedInstalls(config).find((install) => install.bundleKey === key);
  if (managed) {
    // `dir` is what this removal deletes: a snapshot inside akm's cache. A checkout stays on disk, writable or not.
    const dir = deletableSnapshotDir(managed.localRoot);
    const updatedConfig = mutateConfig((current) => removeBundleFromConfig(current, key)).config;
    await removeLockEntry(key);
    if (dir) cleanupDirectoryBestEffort(dir, "remove");
    const keptCheckout = leaveCheckout(key, managed.source, managed.localRoot);
    const index = await buildIndex({ stashDir });

    return {
      schemaVersion: 1,
      bundleDir: stashDir,
      target,
      removed: {
        id: managed.installId,
        source: managed.source,
        ref: managed.ref,
        cacheDir: managed.localRoot,
        stashRoot: managed.localRoot,
        keptCheckout,
      },
      config: {
        sourceCount: getSources(updatedConfig).length,
      },
      index: indexSummary(index),
    };
  }

  // Plain sources (filesystem/git/website bundles) via the bundle-map remover.
  const bundle = config.bundles?.[key];
  const plainGit = bundle?.git ? bundleEntryToSourceEntry(key, bundle) : undefined;
  if (plainGit) assertRemovableCheckout(gitBundleCheckout(plainGit)?.repoDir);
  const stashResult = removeStash(key);
  if (!stashResult.removed || !stashResult.entry) {
    throw new NotFoundError(`No matching source for target: ${target}`, "SOURCE_NOT_FOUND");
  }

  const removedEntry = stashResult.entry;
  const index = await buildIndex({ stashDir });
  const updatedConfig = loadConfig();

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    target,
    removed: {
      id: removedEntry.name ?? removedEntry.path ?? removedEntry.url ?? target,
      source: removedEntry.type,
      ref: removedEntry.path ?? removedEntry.url ?? target,
      cacheDir: "",
      stashRoot: removedEntry.path ?? "",
    },
    config: {
      sourceCount: getSources(updatedConfig).length,
    },
    index: indexSummary(index),
  };
}

// ── akmUpdate helpers ────────────────────────────────────────────────────────

type IndexResult = IndexResponse | SkippedIndexBuild;
type ConfiguredSource = ReturnType<typeof getSources>[number];

type UpdateIndexSummary =
  | (Pick<IndexResponse, "mode" | "totalEntries" | "directoriesScanned" | "directoriesSkipped"> & {
      scanComplete?: boolean;
      verification?: IndexResponse["verification"];
    })
  | SkippedIndexBuild;

/**
 * Read the current index generation without creating or hydrating anything.
 * This path never ran an embedding pass (#954, field-report follow-up), so it has no
 * `verification` to report — {@link buildUpdateResponse} falls back to the
 * two facts it can actually know (whether semantic search is configured on
 * at all) rather than fabricating verification numbers (`entryCount: 0`,
 * `ok: true`) for a run that never verified anything.
 */
function readCurrentIndexSummary(): UpdateIndexSummary {
  const db = openReadonlyExistingDatabase(getDbPath());
  if (!db) {
    return { mode: "incremental", totalEntries: 0, directoriesScanned: 0, directoriesSkipped: 0 };
  }
  try {
    return {
      mode: "incremental",
      totalEntries: getAllEntries(db).length,
      directoriesScanned: 0,
      directoriesSkipped: 0,
    };
  } finally {
    closeDatabase(db);
  }
}

/** A pass that ran reports its own verified status; otherwise the index's recorded state is the answer. */
function semanticFields(
  verification: IndexResponse["verification"] | undefined,
  config: AkmConfig,
): { semanticStatus: SemanticSearchStatus; semanticReason?: string } {
  if (verification) return { semanticStatus: verification.semanticStatus };
  const recorded = semanticSearchStatus(readSemanticSearchState(config.semanticSearchMode));
  return { semanticStatus: recorded.status, ...(recorded.reason ? { semanticReason: recorded.reason } : {}) };
}

/** Build a standard UpdateResponse summary block from a committed or unchanged index generation. */
function buildUpdateResponse(
  stashDir: string,
  target: string | undefined,
  all: boolean,
  processed: UpdateResponse["processed"],
  opts: {
    plainSynced?: UpdatePlainSyncedItem[];
    skipped?: UpdateSkippedItem[];
    index: UpdateIndexSummary;
  },
): UpdateResponse {
  const index = opts.index;
  const finalConfig = loadConfig();
  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    target,
    all,
    processed,
    ...(opts?.plainSynced?.length ? { plainSynced: opts.plainSynced } : {}),
    ...(opts?.skipped?.length ? { skipped: opts.skipped } : {}),
    config: {
      sourceCount: getSources(finalConfig).length,
    },
    index: isSkippedIndexBuild(index)
      ? indexSummary(index)
      : {
          ...indexSummary(index),
          ...(index.scanComplete !== undefined ? { scanComplete: index.scanComplete } : {}),
          ...semanticFields(index.verification, finalConfig),
        },
  };
}

function skippedFilesystemOutcome(id: string): UpdateSkippedItem {
  return {
    id,
    kind: "filesystem",
    status: "skipped",
    reason: `Another akm process is building the index; filesystem source "${id}" is reconciled by the next build.`,
  };
}

function incompleteFilesystemOutcome(id: string): UpdateSkippedItem {
  return {
    id,
    kind: "filesystem",
    status: "skipped",
    code: "SOURCE_SCAN_INCOMPLETE",
    reason: `Filesystem source "${id}" was not scanned completely; preserving its last-known-good index rows.`,
  };
}

/**
 * Reindex after an update. Sources are not re-fetched (the update just did
 * that) and detected adapters are not written to config.json — an update
 * leaves config alone; the next `akm index` records them.
 */
function reindexAfterUpdate(stashDir: string): Promise<IndexResult> {
  return withIndexBuildLock((build) => build(updateIndexOptions(stashDir)));
}

function updateIndexOptions(stashDir: string): IndexOptions {
  return { stashDir, hydrateSources: false, persistDetectedAdapters: false };
}

/**
 * Publish, then reindex, holding the rebuild lock across both and the asset-mutation lease around them so no other
 * writer interleaves. When another build holds the rebuild lock the publish still happens and the build is skipped.
 * When the index step is skipped or fails after the publish, the bundle is updated and only its index is stale: say
 * so (a failure is then rethrown).
 */
const INDEX_NOT_REFRESHED =
  "The bundle was updated but its search index was not refreshed; `akm index` (or the next scheduled build) will index it.";

function publishAndIndex(stashDir: string, publish: () => Promise<void> | void): Promise<IndexResult> {
  return withIndexBuildLock((build) =>
    withAssetMutationLease("source-update", async () => {
      await publish();
      try {
        const index = await build(updateIndexOptions(stashDir));
        if (isSkippedIndexBuild(index)) warn(INDEX_NOT_REFRESHED);
        return index;
      } catch (error) {
        warn(INDEX_NOT_REFRESHED);
        throw error;
      }
    }),
  );
}

/**
 * The unchanged result for a read-only git or npm install whose upstream still
 * resolves to the locked revision while its `<rev>` directory is in place, so
 * there is nothing to fetch, publish or replace. Undefined when the install
 * must be updated: `--force`, a writable or lockless install, a missing
 * directory, or a new upstream revision.
 */
async function unchangedManagedItem(managed: ManagedInstall, force: boolean): Promise<UpdateResultItem | undefined> {
  if (force || managed.writable || !managed.resolvedRevision || !managed.localRoot) return undefined;
  if (managed.source !== "git" && managed.source !== "github" && managed.source !== "npm") return undefined;
  const revisionDir = installRevisionDir(getRegistryCacheDir(), managed.localRoot);
  if (!revisionDir || !isDirectory(managed.localRoot)) return undefined;
  const resolved = await resolveRegistryArtifact(parseRegistryRef(managed.ref), {
    gitCredential: gitCredentialFor(managed),
  });
  if (resolved.resolvedRevision !== managed.resolvedRevision) return undefined;
  return {
    id: managed.installId,
    source: managed.source,
    ref: managed.ref,
    previous: {
      resolvedVersion: managed.resolvedVersion,
      resolvedRevision: managed.resolvedRevision,
      cacheDir: managed.localRoot,
    },
    installed: {
      id: managed.installId,
      source: managed.source,
      ref: managed.ref,
      artifactUrl: resolved.artifactUrl,
      resolvedVersion: managed.resolvedVersion,
      resolvedRevision: managed.resolvedRevision,
      stashRoot: managed.localRoot,
      cacheDir: revisionDir,
      installedAt: managed.installedAt,
      writable: false,
      extractedDir: path.join(revisionDir, "extracted"),
    },
    changed: { version: false, revision: false, any: false },
  };
}

/**
 * Fetch a registry-managed install: a writable checkout is pulled in place, anything else is fetched into its cache
 * (a read-only one into the directory of its resolved revision).
 */
function syncManagedInstall(managed: ManagedInstall, force: boolean): Promise<SourceLockData> {
  const credential = gitCredentialFor(managed);
  const pull = managed.writable && managed.localRoot !== "";
  return syncFromRef(managed.ref, {
    force,
    writable: pull || (managed.writable && managed.source === "local"),
    ...(pull
      ? { writableRoot: managed.localRoot, writableRequiredRoots: managed.requiredRoots, name: managed.bundleKey }
      : {}),
    ...(credential ? { credential } : {}),
  });
}

/**
 * Update a plain git source: its checkout is pulled in place; without one (not cloned yet, or a read-only snapshot,
 * which keeps no `.git`) it is cloned afresh. Then reindex.
 */
async function syncGitPlainSource(
  config: AkmConfig,
  gitSource: ConfiguredSource,
  stashDir: string,
): Promise<{ item: UpdatePlainSyncedItem; index: IndexResult }> {
  const id = gitSource.name ?? gitSource.url ?? "";
  const ref = gitSource.url ?? "";
  if (!gitSource.url) throw new ConfigError(`Git source "${id}" has no URL.`);
  const writable = config.bundles?.[id]?.writable === true;
  const checkout = gitBundleCheckout(gitSource);
  let pulled: Pulled | undefined;
  if (checkout && isGitBackedStash(checkout.repoDir)) {
    const locatorRef = parseGitRepoUrl(gitSource.url).ref;
    const target = { name: id, repoDir: checkout.repoDir, writable, env: gitEnvFor(gitSource) };
    pulled = pullBundle(locatorRef ? { ...target, ref: locatorRef } : target);
  } else {
    await syncMirroredRepo(gitSource, {
      force: true,
      writable,
      ...(gitSource.credential ? { credential: gitCredentialFor(gitSource) } : {}),
    });
  }
  return { item: { id, kind: "git", ref, ...pulled }, index: await reindexAfterUpdate(stashDir) };
}

/**
 * Re-crawl a website source and reindex. The website provider already builds
 * its snapshot in a staging directory and swaps it in, so a killed refresh
 * keeps the previous mirror; a snapshot holds only knowledge pages, so there
 * is no env file in it.
 */
async function syncWebsitePlainSource(
  websiteSource: ConfiguredSource,
  stashDir: string,
): Promise<{ item: UpdatePlainSyncedItem; index: IndexResult }> {
  const id = websiteSource.name ?? websiteSource.url ?? "";
  await createWebsiteProvider(websiteSource).sync({
    force: true,
    secrets: storeSecretResolver,
    ensureWebsiteMirror,
  });
  const index = await reindexAfterUpdate(stashDir);
  return { item: { id, kind: "website", ref: websiteSource.url ?? "" }, index };
}

/** A plain (lockless) source an update re-fetches; any other plain source is reconciled in place as a filesystem one. */
function isFetchedPlainSource(source: ConfiguredSource): boolean {
  return source.type === "git" || source.type === "website" || source.type === "npm";
}

/** Re-fetch a plain git or website source, or promote a plain npm one to a managed install, and reindex. */
async function updatePlainSource(
  config: AkmConfig,
  source: ConfiguredSource,
  force: boolean,
  stashDir: string,
): Promise<{ processed: UpdateResultItem[]; plainSynced: UpdatePlainSyncedItem[]; index?: IndexResult }> {
  if (source.type === "npm") {
    // managedInstallViewOfPlainNpm says why npm cannot stay plain the way git and website do.
    const updated = await updateManagedInstall(managedInstallViewOfPlainNpm(source), force, stashDir);
    return { processed: [updated.item], plainSynced: [], index: updated.index };
  }
  const synced =
    source.type === "git"
      ? await syncGitPlainSource(config, source, stashDir)
      : await syncWebsitePlainSource(source, stashDir);
  return { processed: [], plainSynced: [synced.item], index: synced.index };
}

/**
 * Pull each filesystem source whose directory is a git checkout ({@link pullBundle}), then reconcile their current
 * bytes without provider hydration. One with nowhere to pull from is skipped; one that cannot be pulled fails, and
 * with `isolate` (`--all`) the others still go on. A build from earlier in this run counts only when nothing was pulled
 * and it scanned completely: a remote source may have reconciled before a later one finished hydrating, so an
 * incomplete or skipped one is retried once. A filesystem root that is really missing stays incomplete and is
 * reported without claiming reconciliation.
 */
async function reconcileFilesystemSources(
  sources: ConfiguredSource[],
  stashDir: string,
  latest: IndexResult | undefined,
  isolate = false,
): Promise<{ plainSynced: UpdatePlainSyncedItem[]; skipped: UpdateSkippedItem[]; index: IndexResult }> {
  const pulled = new Map<string, Pulled>();
  const notPulled: UpdateSkippedItem[] = [];
  for (const source of sources) {
    const id = source.name ?? source.path ?? "";
    if (!source.path || !isGitBackedStash(source.path)) continue;
    try {
      const pull = pullBundle({ name: id, repoDir: source.path, writable: resolveWritable(source), path: true });
      if (pull.skipped) notPulled.push({ id, kind: "filesystem", status: "skipped", reason: pull.outcome });
      else pulled.set(id, pull);
    } catch (error) {
      if (!isolate) throw error;
      notPulled.push(updateFailureOutcome(id, "filesystem", error));
    }
  }
  const index =
    latest && pulled.size === 0 && !isSkippedIndexBuild(latest) && latest.scanComplete
      ? latest
      : await withIndexBuildLock((build) => build({ stashDir, hydrateSources: false }));
  const ids = sources
    .map((source) => source.name ?? source.path ?? "")
    .filter((id) => !notPulled.some((item) => item.id === id));
  if (isSkippedIndexBuild(index))
    return { plainSynced: [], skipped: [...notPulled, ...ids.map(skippedFilesystemOutcome)], index };
  if (!index.scanComplete)
    return { plainSynced: [], skipped: [...notPulled, ...ids.map(incompleteFilesystemOutcome)], index };
  const plainSynced = sources
    .filter((source) => ids.includes(source.name ?? source.path ?? ""))
    .map((source) => ({
      id: source.name ?? source.path ?? "",
      kind: "filesystem" as const,
      ref: source.path ?? source.name ?? "",
      ...pulled.get(source.name ?? source.path ?? ""),
    }));
  return { plainSynced, skipped: notPulled, index };
}

/**
 * A plain (lockless) npm bundle has no deterministic content path — unlike
 * git/website, resolving an npm package requires a registry round-trip to
 * pick a concrete version/tarball, which is exactly what the lock records.
 * So a plain npm source is synced via the same registry-install pipeline as
 * `akm bundle add <package>` and PROMOTED to a registry-managed (lock-backed)
 * install as a side effect of its first successful sync; it is reported via
 * `processed` like any other managed install from then on. Building a
 * {@link ManagedInstall} view onto the plain entry lets this reuse
 * {@link updateManagedInstall} verbatim rather than duplicating its lock/config
 * bookkeeping.
 */
function managedInstallViewOfPlainNpm(npmSource: ConfiguredSource): ManagedInstall {
  const id = npmSource.name ?? npmSource.path ?? "";
  const spec = npmSource.path ?? "";
  return {
    bundleKey: id,
    installId: id,
    source: "npm",
    ref: spec.startsWith("npm:") ? spec : `npm:${spec}`,
    localRoot: "",
    installedAt: "",
    writable: false,
    requiredRoots: [],
  };
}

/**
 * Sync a single registry-managed install and return the processed record:
 * fetch it, write its lock entry, reindex.
 *
 * Read-only installs are keyed by resolved revision. An unchanged revision
 * returns early: nothing is fetched or published. After a real change the new
 * <rev> directory is published, the previous <rev> directory is kept, and older
 * ones are pruned, unless another bundle or lock entry still references them.
 * Those directories are a re-fetchable cache (local and writable installs never
 * take this path), so none of this prompts.
 */
async function updateManagedInstall(
  managed: ManagedInstall,
  force: boolean,
  stashDir: string,
): Promise<{ item: UpdateResultItem; index?: IndexResult }> {
  const unchanged = await unchangedManagedItem(managed, force);
  if (unchanged) return { item: unchanged };

  const synced = await syncManagedInstall(managed, force);
  const versionChanged = (managed.resolvedVersion ?? "") !== (synced.resolvedVersion ?? "");
  const revisionChanged = (managed.resolvedRevision ?? "") !== (synced.resolvedRevision ?? "");
  // A pull that left the checkout at its locked commit is not an install: the last real install time stays.
  const pulledNothing = synced.pulled !== undefined && !versionChanged && !revisionChanged;
  const installedAt = pulledNothing && managed.installedAt ? managed.installedAt : synced.syncedAt;
  const installedEntry: InstalledBundle = {
    id: managed.installId,
    // Preserve the original source classification. syncFromRef() re-derives the
    // source type from the ref scheme (e.g. "github:" → source: "github"), but
    // an update should not reclassify an existing entry.
    source: managed.source,
    ref: synced.ref,
    artifactUrl: synced.artifactUrl,
    resolvedVersion: synced.resolvedVersion,
    resolvedRevision: synced.resolvedRevision,
    stashRoot: synced.contentDir,
    cacheDir: synced.cacheDir,
    installedAt,
    writable: synced.writable ?? managed.writable,
  };
  const movedRoot =
    managed.localRoot !== "" &&
    path.resolve(managed.localRoot) !== path.resolve(synced.contentDir) &&
    managed.source !== "local" &&
    !managed.writable;

  // The lock write would change nothing, so there is nothing to index. Local edits are not part of an update; the
  // next build sees them.
  const index =
    !force && pulledNothing
      ? undefined
      : await publishAndIndex(stashDir, () =>
          upsertLockEntry({
            id: managed.bundleKey,
            // Preserve the STORED install kind: a `github:`-ref entry recorded as
            // source "git" must not be reclassified by the sync flow's re-derivation.
            source: managed.source,
            ref: synced.ref,
            resolvedVersion: synced.resolvedVersion,
            resolvedRevision: synced.resolvedRevision,
            integrity: synced.integrity ?? (synced.source === "local" ? "local" : undefined),
            localRoot: synced.contentDir,
            installedAt,
          }),
        );

  if (movedRoot) pruneOlderRevisions(managed.localRoot, synced.cacheDir);
  const keptCheckout = leaveCheckout(managed.bundleKey, managed.source, managed.localRoot, synced.contentDir);

  return {
    index,
    item: {
      id: managed.installId,
      source: managed.source,
      ref: managed.ref,
      previous: {
        resolvedVersion: managed.resolvedVersion,
        resolvedRevision: managed.resolvedRevision,
        cacheDir: managed.localRoot,
      },
      installed: { ...installedEntry, extractedDir: synced.extractedDir },
      changed: {
        version: versionChanged,
        revision: revisionChanged,
        any: versionChanged || revisionChanged,
      },
      keptCheckout,
      ...synced.pulled,
    },
  };
}

/**
 * After a real revision change, keep the previous `<rev>` directory (a process
 * may still be running from it) and remove every older sibling in the install's
 * directory, unless another configured or locked bundle still uses it.
 */
function pruneOlderRevisions(previousRoot: string, currentCacheDir: string): void {
  const previousDir = installRevisionDir(getRegistryCacheDir(), previousRoot);
  const installDir = path.dirname(path.resolve(currentCacheDir));
  if (!previousDir || path.dirname(previousDir) !== installDir) return;
  const keep = new Set([previousDir, path.resolve(currentCacheDir)]);
  const config = loadConfig();
  const locks = readLockfile();
  // asset-io: install
  for (const entry of fs.readdirSync(installDir, { withFileTypes: true })) {
    const dir = path.join(installDir, entry.name);
    if (!entry.isDirectory() || keep.has(dir)) continue;
    if (referencesRoot(dir, config, locks)) {
      warn(
        `[akm bundle update] kept older install directory at ${dir} because another configured or locked bundle still references it.`,
      );
    } else {
      cleanupDirectoryBestEffort(dir, "update");
    }
  }
}

function referencesRoot(target: string, config: AkmConfig, locks: LockfileEntry[]): boolean {
  const resolvedTarget = path.resolve(target);
  const locksById = new Map(locks.map((entry) => [entry.id, entry]));
  for (const [bundleId, bundle] of Object.entries(config.bundles ?? {})) {
    const root = bundle.path ?? locksById.get(bundleId)?.localRoot;
    if (!root) continue;
    if (isRootAtOrBelow(root, resolvedTarget)) return true;
    if (bundle.root !== undefined && isRootAtOrBelow(path.resolve(root, bundle.root), resolvedTarget)) return true;
  }
  return locks.some((entry) => entry.localRoot && isRootAtOrBelow(entry.localRoot, resolvedTarget));
}

function isRootAtOrBelow(candidate: string, root: string): boolean {
  const relative = path.relative(path.resolve(root), path.resolve(candidate));
  const lexicallyWithin =
    relative === "" || (relative !== ".." && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative));
  return lexicallyWithin || isWithin(candidate, root);
}

// ── akmUpdate dispatcher ─────────────────────────────────────────────────────

export async function akmUpdate(input?: {
  target?: string;
  all?: boolean;
  force?: boolean;
  stashDir?: string;
}): Promise<UpdateResponse> {
  const stashDir = input?.stashDir ?? resolveStashDir();
  const target = input?.target?.trim();
  const all = input?.all === true;
  const force = input?.force === true;
  const config = loadConfig();
  const managedInstalls = listManagedInstalls(config);
  if (all && target) {
    throw new UsageError("Specify either <target> or --all, not both.", "MISSING_OR_AMBIGUOUS_TARGET");
  }
  if (!all) {
    if (!target) throw new UsageError("Either <target> or --all is required.", "MISSING_OR_AMBIGUOUS_TARGET");
    return updateTarget(config, managedInstalls, target, force, stashDir);
  }

  const processed: UpdateResponse["processed"] = [];
  const plainSynced: UpdatePlainSyncedItem[] = [];
  const skipped: UpdateSkippedItem[] = [];
  let latestIndex: IndexResult | undefined;
  for (const managed of managedInstalls) {
    if (config.bundles?.[managed.bundleKey]?.enabled === false) continue;
    try {
      const updated = await updateManagedInstall(managed, force, stashDir);
      processed.push(updated.item);
      latestIndex = updated.index ?? latestIndex;
    } catch (error) {
      skipped.push(updateFailureOutcome(managed.installId, sourceKindForInstall(managed.source), error));
    }
  }

  // `--all` accounts for every configured source, not only the registry-managed (lock-backed) ones: plain git,
  // website and npm sources are fetched as a single target is, and the rest are reconciled as filesystem sources.
  const managedKeys = new Set(managedInstalls.map((m) => m.bundleKey));
  const plainSources = getSources(config).filter(
    (source) => source.enabled !== false && !managedKeys.has(source.name ?? ""),
  );
  for (const plain of plainSources.filter(isFetchedPlainSource)) {
    try {
      const updated = await updatePlainSource(config, plain, force, stashDir);
      processed.push(...updated.processed);
      plainSynced.push(...updated.plainSynced);
      latestIndex = updated.index ?? latestIndex;
    } catch (error) {
      skipped.push(updateFailureOutcome(plain.name ?? plain.path ?? plain.url ?? "", plain.type as SourceKind, error));
    }
  }
  const filesystemSources = plainSources.filter((source) => !isFetchedPlainSource(source));
  if (filesystemSources.length > 0) {
    try {
      const reconciled = await reconcileFilesystemSources(filesystemSources, stashDir, latestIndex, true);
      plainSynced.push(...reconciled.plainSynced);
      skipped.push(...reconciled.skipped);
      latestIndex = reconciled.index;
    } catch (error) {
      for (const source of filesystemSources) {
        skipped.push(updateFailureOutcome(source.name ?? source.path ?? "", "filesystem", error));
      }
    }
  }

  return buildUpdateResponse(stashDir, target, all, processed, {
    plainSynced,
    skipped,
    index: latestIndex ?? readCurrentIndexSummary(),
  });
}

/** `akm bundle update <target>`: the one bundle the target names, re-fetched or reconciled as its kind is. */
async function updateTarget(
  config: AkmConfig,
  managedInstalls: ManagedInstall[],
  target: string,
  force: boolean,
  stashDir: string,
): Promise<UpdateResponse> {
  const key = resolveBundleTarget(config, target);
  const managed = managedInstalls.find((install) => install.bundleKey === key);
  if (managed) {
    const updated = await updateManagedInstall(managed, force, stashDir);
    return buildUpdateResponse(stashDir, target, false, [updated.item], {
      index: updated.index ?? readCurrentIndexSummary(),
    });
  }
  const source = getSources(config).find((candidate) => candidate.name === key);
  if (source?.type === "filesystem") {
    return buildUpdateResponse(
      stashDir,
      target,
      false,
      [],
      await reconcileFilesystemSources([source], stashDir, undefined),
    );
  }
  if (!source || !isFetchedPlainSource(source)) {
    throw new NotFoundError(`No matching source for target: ${target}`, "SOURCE_NOT_FOUND");
  }
  const updated = await updatePlainSource(config, source, force, stashDir);
  return buildUpdateResponse(stashDir, target, false, updated.processed, {
    plainSynced: updated.plainSynced,
    index: updated.index ?? readCurrentIndexSummary(),
  });
}

function sourceKindForInstall(source: InstallKind): SourceKind {
  if (source === "local") return "filesystem";
  if (source === "github") return "git";
  return source;
}

function updateFailureOutcome(id: string, kind: SourceKind, error: unknown): UpdateSkippedItem {
  const code = error instanceof AkmError ? error.code : undefined;
  const message = toErrorMessage(error);
  return {
    id,
    kind,
    status: "failed",
    ...(code ? { code } : {}),
    reason: `failed: ${message}`,
  };
}
