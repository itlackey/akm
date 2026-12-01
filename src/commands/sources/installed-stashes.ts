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
import { getSources, loadConfig, mutateConfig, resolveSecret } from "../../core/config/config";
import { retiredBundleComponents } from "../../core/config/config-file-forms";
import { AkmError, ConfigError, NotFoundError, UsageError } from "../../core/errors";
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
import { getCachePaths, parseGitRepoUrl, runGit, syncMirroredRepo } from "../../sources/providers/git";
import { assertCheckoutHasNoLocalWork, LOCAL_WORK_HINT, replaceDirectory } from "../../sources/providers/git-install";
import { deletableInstallDir } from "../../sources/providers/install-dir";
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

/** The git checkout holding a managed install's content, when it is one (a read-only snapshot keeps no `.git`). */
function managedCheckoutDir(managed: ManagedInstall): string | undefined {
  if (!managed.localRoot || !isDirectory(managed.localRoot)) return undefined;
  const top = runGit(["-C", managed.localRoot, "rev-parse", "--show-toplevel"]);
  return top.status === 0 ? top.stdout.trim() : undefined;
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
    // A writable checkout can hold work the local-work check cannot see (ignored files, stashes, other branches), so
    // it stays on disk and the result names it for the person to delete. `dir` is what this removal deletes: a
    // read-only root inside akm's cache (a local install's own directory never is).
    const dir = managed.writable ? undefined : deletableInstallDir(managed.localRoot);
    const updatedConfig = mutateConfig((current) => removeBundleFromConfig(current, key)).config;
    await removeLockEntry(key);
    if (dir) cleanupDirectoryBestEffort(dir, "remove");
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
        keptCheckout: managed.writable ? managedCheckoutDir(managed) : undefined,
      },
      config: {
        sourceCount: getSources(updatedConfig).length,
      },
      index: indexSummary(index),
    };
  }

  // Plain sources (filesystem/git/website bundles) via the bundle-map remover.
  const plainGitUrl = config.bundles?.[key]?.git;
  if (plainGitUrl) assertRemovableCheckout(getCachePaths(parseGitRepoUrl(plainGitUrl).canonicalUrl).repoDir);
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
 * A fetched update that is not live yet. Every remote update fetches into a
 * staging directory beside its cache and only then is published: one rename
 * for a read-only cache, a fast-forward for a writable checkout. A failed
 * update never touches the live content, the lock, or the index.
 */
interface StagedUpdate {
  /** True when publishing would move nothing: the live checkout is already at the fetched commit. */
  unchanged?: boolean;
  publish(): void;
  cleanup(): void;
}

function createStagingParent(parent: string): string {
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  return fs.mkdtempSync(path.join(parent, ".akm-update-stage-"));
}

function gitOrThrow(repoDir: string, args: string[]): string {
  const result = runGit(["-C", repoDir, ...args], { timeout: 120_000 });
  if (result.status !== 0) {
    throw new UsageError(
      `git ${args[0]} failed in ${repoDir}: ${result.stderr.trim() || result.stdout.trim() || "unknown error"}`,
    );
  }
  return result.stdout.trim();
}

/** The current branch's upstream in the origin that the provider verified, when configured. */
function originUpstream(repo: string): { ref: string; revision: string } | undefined {
  // A detached HEAD names no branch, and an unborn one has no ref yet: neither has an upstream.
  const branch = runGit(["-C", repo, "symbolic-ref", "-q", "HEAD"]);
  if (branch.status !== 0) return undefined;
  const [ref, remote] = gitOrThrow(repo, [
    "for-each-ref",
    "--format=%(upstream) %(upstream:remotename)",
    branch.stdout.trim(),
  ]).split(" ");
  return ref && remote === "origin" ? { ref, revision: gitOrThrow(repo, ["rev-parse", "--verify", ref]) } : undefined;
}

/**
 * Publish a staged writable checkout: fast-forward the live checkout to
 * exactly the staged commit. Git refuses a non-fast-forward or a merge that
 * would overwrite local work, preserving those files in that case.
 */
function fastForwardCheckout(
  liveRepo: string,
  stagedRepo: string,
  expectedUpstream: ReturnType<typeof originUpstream>,
): void {
  const head = gitOrThrow(stagedRepo, ["rev-parse", "HEAD"]);
  const upstream = originUpstream(stagedRepo);
  if (upstream?.ref !== expectedUpstream?.ref || originUpstream(liveRepo)?.ref !== expectedUpstream?.ref) {
    throw new UsageError(`Writable Git install at ${liveRepo} changed its upstream while the update was prepared.`);
  }
  gitOrThrow(liveRepo, ["fetch", "--no-tags", stagedRepo, head, ...(upstream ? [upstream.ref] : [])]);
  if (upstream && expectedUpstream) {
    // Use the tip Git fetched, not HEAD: local commits or a moving remote can
    // make them differ. The pre-staging value preserves a concurrent live fetch.
    gitOrThrow(liveRepo, ["update-ref", upstream.ref, upstream.revision, expectedUpstream.revision]);
  }
  const merge = runGit(["-C", liveRepo, "merge", "--ff-only", "--no-overwrite-ignore", head], { timeout: 120_000 });
  if (merge.status !== 0 && upstream && expectedUpstream) {
    // A refused publish publishes nothing: put the tracking ref back, unless another writer has moved it since.
    runGit(["-C", liveRepo, "update-ref", upstream.ref, expectedUpstream.revision, upstream.revision]);
  }
  if (merge.status === null) {
    // Spawn failure, timeout or signal: git may have been interrupted mid-checkout.
    throw new UsageError(
      `git merge did not finish in ${liveRepo} (${merge.error?.message ?? `killed by ${merge.signal}`}); the checkout may be partly updated. Check \`git status\` there.`,
    );
  }
  if (merge.status !== 0) {
    throw new ConfigError(
      `Writable Git install at ${liveRepo} cannot fast-forward without overwriting local work; local work was preserved. ${merge.stderr.trim()}`,
      "SOURCE_HAS_LOCAL_WORK",
      LOCAL_WORK_HINT,
    );
  }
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

function managedCredential(managed: ManagedInstall): string | undefined {
  return managed.credential ? resolveSecret(managed.credential, storeSecretResolver.resolveSecret) : undefined;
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
    gitCredential: managedCredential(managed),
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

/** Fetch a registry-managed install into staging without touching its live content. */
async function stageManagedUpdate(
  managed: ManagedInstall,
  force: boolean,
): Promise<{ synced: SourceLockData; staged: StagedUpdate }> {
  const credential = managedCredential(managed);

  if (managed.writable && managed.localRoot) {
    // A writable install is a checkout that may carry local commits: the
    // provider fast-forwards a copy, and the live checkout is then
    // fast-forwarded to exactly that fetched commit.
    const topLevel = runGit(["-C", managed.localRoot, "rev-parse", "--show-toplevel"]);
    if (topLevel.status !== 0 || !topLevel.stdout.trim()) {
      throw new UsageError(`Writable Git install at ${managed.localRoot} is not a checkout; refusing to update it.`);
    }
    const liveRepo = topLevel.stdout.trim();
    const expectedUpstream = originUpstream(liveRepo);
    const stagingParent = createStagingParent(path.dirname(liveRepo));
    const stagedRepo = path.join(stagingParent, path.basename(liveRepo));
    try {
      // asset-io: install
      fs.cpSync(liveRepo, stagedRepo, { recursive: true, preserveTimestamps: true, verbatimSymlinks: true });
      const stagedRoot = path.join(stagedRepo, path.relative(liveRepo, fs.realpathSync(managed.localRoot)));
      const fetched = await syncFromRef(managed.ref, {
        force,
        writable: true,
        writableRoot: stagedRoot,
        displayRoot: managed.localRoot,
        allowLocalChanges: true,
        writableRequiredRoots: managed.requiredRoots.map((root) =>
          path.join(stagedRoot, path.relative(managed.localRoot, root)),
        ),
        ...(credential ? { credential } : {}),
      });
      return {
        synced: { ...fetched, contentDir: managed.localRoot, cacheDir: liveRepo, extractedDir: liveRepo },
        staged: {
          unchanged:
            gitOrThrow(liveRepo, ["rev-parse", "HEAD"]) === gitOrThrow(stagedRepo, ["rev-parse", "HEAD"]) &&
            expectedUpstream?.revision === originUpstream(stagedRepo)?.revision &&
            originUpstream(liveRepo)?.revision === expectedUpstream?.revision,
          publish: () => fastForwardCheckout(liveRepo, stagedRepo, expectedUpstream),
          cleanup: () => cleanupDirectoryBestEffort(stagingParent, "bundle update"),
        },
      };
    } catch (error) {
      cleanupDirectoryBestEffort(stagingParent, "bundle update");
      throw error;
    }
  }

  if (managed.source === "local") {
    // The user's own directory: nothing to fetch or publish.
    const synced = await syncFromRef(managed.ref, { force, writable: managed.writable });
    return {
      synced,
      staged: { publish() {}, cleanup() {} },
    };
  }

  // A read-only update moves the install off a checkout that is not writable any more; the checkout is
  // abandoned there, so it must hold no local work. Only a checkout inside akm's cache counts: the directory a
  // snapshot sits in can be inside the person's own repository (a git-tracked home).
  deletableInstallDir(managed.localRoot);

  const cacheRoot = getRegistryCacheDir();
  const stagingParent = createStagingParent(cacheRoot);
  try {
    const fetched = await syncFromRef(managed.ref, {
      force,
      writable: false,
      cacheRootDir: stagingParent,
      ...(credential ? { credential } : {}),
    });
    const liveCacheDir = path.join(cacheRoot, path.relative(stagingParent, fetched.cacheDir));
    const toLive = (candidate: string): string => path.join(liveCacheDir, path.relative(fetched.cacheDir, candidate));
    return {
      synced: {
        ...fetched,
        cacheDir: liveCacheDir,
        contentDir: toLive(fetched.contentDir),
        extractedDir: toLive(fetched.extractedDir),
      },
      staged: {
        publish: () => replaceDirectory(fetched.cacheDir, liveCacheDir),
        cleanup: () => cleanupDirectoryBestEffort(stagingParent, "bundle update"),
      },
    };
  } catch (error) {
    cleanupDirectoryBestEffort(stagingParent, "bundle update");
    throw error;
  }
}

/** Fetch a plain git source into staging, publish it, and reindex. */
async function syncGitPlainSource(
  config: AkmConfig,
  gitSource: ConfiguredSource,
  stashDir: string,
): Promise<{ item: UpdatePlainSyncedItem; index: IndexResult }> {
  const id = gitSource.name ?? gitSource.url ?? "";
  const ref = gitSource.url ?? "";
  if (!gitSource.url) throw new ConfigError(`Git source "${id}" has no URL.`);
  const writable = config.bundles?.[id]?.writable === true;
  const canonicalUrl = parseGitRepoUrl(gitSource.url).canonicalUrl;
  const livePaths = getCachePaths(canonicalUrl);
  // A read-only refresh replaces the live directory; a checkout there is replaced only without local work.
  // Checked before the fetch, and again right before the replacement, since work can appear in between.
  const assertLiveCheckoutHasNoWork = () => {
    if (!writable) {
      assertCheckoutHasNoLocalWork(livePaths.repoDir, `Git source checkout at ${livePaths.repoDir}`);
    }
  };
  assertLiveCheckoutHasNoWork();
  const stagingParent = createStagingParent(path.dirname(livePaths.rootDir));
  try {
    const stagedPaths = getCachePaths(canonicalUrl, stagingParent);
    // A writable mirror may carry local commits: pull into a copy, then
    // fast-forward the live checkout to it.
    // asset-io: install
    const liveCheckout = writable && fs.existsSync(livePaths.repoDir);
    const expectedUpstream = liveCheckout ? originUpstream(livePaths.repoDir) : undefined;
    // asset-io: install
    if (liveCheckout) fs.cpSync(livePaths.rootDir, stagedPaths.rootDir, { recursive: true, preserveTimestamps: true });
    await syncMirroredRepo(gitSource, {
      force: true,
      writable,
      cacheRootDir: stagingParent,
      displayRoot: livePaths.repoDir,
      ...(gitSource.credential
        ? { credential: resolveSecret(gitSource.credential, storeSecretResolver.resolveSecret) }
        : {}),
    });
    const index = await publishAndIndex(stashDir, () => {
      if (liveCheckout) fastForwardCheckout(livePaths.repoDir, stagedPaths.repoDir, expectedUpstream);
      else {
        assertLiveCheckoutHasNoWork();
        replaceDirectory(stagedPaths.rootDir, livePaths.rootDir);
      }
    });
    return { item: { id, kind: "git", ref }, index };
  } finally {
    cleanupDirectoryBestEffort(stagingParent, "bundle update");
  }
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
 * Reconcile filesystem sources' current bytes without provider hydration. A build from earlier in this run counts
 * only when it scanned completely: a remote source may have reconciled before a later one finished hydrating, so an
 * incomplete or skipped one is retried once. A filesystem root that is really missing stays incomplete and is
 * reported without claiming reconciliation.
 */
async function reconcileFilesystemSources(
  sources: ConfiguredSource[],
  stashDir: string,
  latest: IndexResult | undefined,
): Promise<{ plainSynced: UpdatePlainSyncedItem[]; skipped: UpdateSkippedItem[]; index: IndexResult }> {
  const index =
    latest && !isSkippedIndexBuild(latest) && latest.scanComplete
      ? latest
      : await withIndexBuildLock((build) => build({ stashDir, hydrateSources: false }));
  const ids = sources.map((source) => source.name ?? source.path ?? "");
  if (isSkippedIndexBuild(index)) return { plainSynced: [], skipped: ids.map(skippedFilesystemOutcome), index };
  if (!index.scanComplete) return { plainSynced: [], skipped: ids.map(incompleteFilesystemOutcome), index };
  const plainSynced = sources.map((source) => ({
    id: source.name ?? source.path ?? "",
    kind: "filesystem" as const,
    ref: source.path ?? source.name ?? "",
  }));
  return { plainSynced, skipped: [], index };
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
 * fetch into staging, publish, write its lock entry, reindex.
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

  const { synced, staged } = await stageManagedUpdate(managed, force);
  try {
    // A check that moved nothing is not an install: the last real install time stays.
    const installedAt = staged.unchanged && managed.installedAt ? managed.installedAt : synced.syncedAt;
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

    // Same commit as the live checkout and the same lock revision/version: the publish and the lock write would
    // change nothing, so there is nothing to index. Local edits are not part of an update; the next build sees them.
    const nothingNew =
      !force &&
      staged.unchanged === true &&
      managed.resolvedRevision === synced.resolvedRevision &&
      (managed.resolvedVersion ?? "") === (synced.resolvedVersion ?? "");
    const index = nothingNew
      ? undefined
      : await publishAndIndex(stashDir, async () => {
          staged.publish();
          await upsertLockEntry({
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
          });
        });

    if (movedRoot) pruneOlderRevisions(managed.localRoot, synced.cacheDir);

    const versionChanged = (managed.resolvedVersion ?? "") !== (synced.resolvedVersion ?? "");
    const revisionChanged = (managed.resolvedRevision ?? "") !== (synced.resolvedRevision ?? "");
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
      },
    };
  } finally {
    staged.cleanup();
  }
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
      const reconciled = await reconcileFilesystemSources(filesystemSources, stashDir, latestIndex);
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

/**
 * Best-effort removal of a directory that is no longer referenced by config
 * or the lockfile. `context` labels the call site (e.g. "remove", "update")
 * in the warning so an operator can tell which command left the directory
 * behind. Failure does not throw — callers already committed the config/lock
 * change that made `target` orphaned — but it must not be silent either:
 * a swallowed `rmSync` error would leave no trace anywhere the
 * caller could inspect, so a confirmed deletion that then failed (permission
 * error, file in use, …) looked identical to a successful one.
 */
function cleanupDirectoryBestEffort(target: string, context: string): void {
  try {
    // asset-io: install
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    warn(
      `[akm ${context}] failed to remove directory ${target}: ${toErrorMessage(err)}. ` +
        "Remove it manually if it is no longer needed.",
    );
  }
}
