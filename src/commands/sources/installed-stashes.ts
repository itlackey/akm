// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Source operations: list, remove, update.
 *
 * Provides unified operations across all configured bundle source providers.
 * The CLI's `akm bundle list`, `akm bundle remove`, and `akm bundle update` commands are wired here.
 *
 * A registry-managed source is an npm `bundles.<slug>` entry (the desired locator)
 * paired with a lock entry (the resolved `localRoot`/version). Every other bundle
 * is a plain filesystem, git or website source.
 */

import fs from "node:fs";
import path from "node:path";
import { bundleStorageExists, detectBundleAdapter } from "../../core/assets/gate";
import { resolveStashDir, toErrorMessage } from "../../core/common";
import type { AkmConfig, BundleConfigEntry } from "../../core/config/config";
import { getSources, loadConfig, mutateConfig } from "../../core/config/config";
import { retiredBundleComponents } from "../../core/config/config-file-forms";
import { AkmError, NotFoundError, UsageError } from "../../core/errors";
import { findGitRepoRoot, isGitBackedStash } from "../../core/git-path-safety";
import { withAssetMutationLease } from "../../core/index-writer-lock";
import { getCacheDir, getDbPath, getRegistryCacheDir } from "../../core/paths";
import { warn } from "../../core/warn";
import { resolveWritable } from "../../core/write-source";
import { buildIndex, indexSummary, isSkippedIndexBuild, withIndexBuildLock } from "../../indexer/index-build";
import { listedBundleRoot } from "../../indexer/search/search-source";
import type { LockfileEntry } from "../../integrations/lockfile";
import { readLockfile, removeLockEntry, upsertLockEntry } from "../../integrations/lockfile";
import { parseRegistryRef, resolveRegistryArtifact } from "../../registry/resolve";
import type { ParsedNpmRef } from "../../registry/types";
import { beforeGitRefresh, gitBundleCheckout, updateBundleCheckout } from "../../sources/providers/git-checkout";
import { assertCheckoutHasNoLocalWork } from "../../sources/providers/git-install";
import { type PullResult, pullBundle } from "../../sources/providers/git-pull";
import { readBundleGitStatus } from "../../sources/providers/git-read";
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
import { removeBundleFromConfig } from "./bundle-config-ops";
import { resolveBundleTarget } from "./source-manage";

/** A registry-managed npm bundle's lock row, with its preserved `registryId`, else its key, as `installId`. */
type ManagedInstall = LockfileEntry & { installId: string };

/**
 * The npm bundles that have a lock row, by key: only an npm install writes one. A row under any other bundle is one an
 * older akm wrote, and that bundle is what its config says it is.
 */
function managedInstalls(config: AkmConfig): Map<string, ManagedInstall> {
  return new Map(
    readLockfile().flatMap((lock) => {
      const bundle = config.bundles?.[lock.id];
      return bundle?.npm === undefined
        ? []
        : [[lock.id, { ...lock, installId: bundle.registryId ?? lock.id }] as const];
    }),
  );
}

function describeBundleSource(entry: BundleConfigEntry): SourceDescriptor {
  if (entry.path) return { kind: "path", locator: entry.path };
  if (entry.git) return { kind: "git", locator: entry.git };
  // asset-io: config the config entry's kind, described
  if (entry.location !== undefined) return { kind: "location", locator: entry.location };
  if (entry.website) {
    return { kind: "website", locator: entry.website.url, maxPages: entry.website.maxPages };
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
  const adapter = bundleRoot === undefined ? "akm" : detectBundleAdapter(path.resolve(bundleRoot, entry.root ?? "."));
  return { adapter, detected: true };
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
  return [{ name: written?.name ?? "main", root, ...described, writable: written?.writable }];
}

function describeLock(entry: LockfileEntry | undefined): SourceLock | null {
  if (!entry) return null;
  const { source, ref, resolvedVersion, resolvedRevision, integrity, localRoot, installedAt } = entry;
  return { source, ref, resolvedVersion, resolvedRevision, integrity, localRoot, installedAt };
}

interface BundleCounts {
  itemCount: number;
  byType: Record<string, number>;
}

function readBundleCounts(): Map<string, BundleCounts> {
  const counts = new Map<string, BundleCounts>();
  const dbPath = getDbPath();
  let db: Database | undefined;
  try {
    // Undefined only for a never-built index; an unreadable one throws, and the catch reports it (#791).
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
    if (db) closeDatabase(db);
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
    const key = bundle.name;
    // getSources reads the bundles map, so every key is in it.
    const configured = config.bundles?.[key] as BundleConfigEntry;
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
      path: root || undefined,
      ref: lock?.ref,
      provider: bundle.url != null ? bundle.type : undefined,
      version: lock?.resolvedVersion,
      writable: resolveWritable(bundle),
      registryId: configured.registryId,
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

export async function akmRemove(input: { target: string; stashDir?: string }): Promise<RemoveResponse> {
  const target = input.target.trim();
  if (!target)
    throw new UsageError(
      "Target is required. Provide the source id, ref, path, URL, or name (e.g. `akm bundle remove npm:@scope/stash` or `akm bundle remove ~/my-stash`).",
    );

  const stashDir = input.stashDir ?? resolveStashDir();
  const config = loadConfig();
  const key = resolveBundleTarget(config, target);
  const source = getSources(config).find((candidate) => candidate.name === key);
  if (!source) throw new NotFoundError(`No matching source for target: ${target}`, "SOURCE_NOT_FOUND");
  const managed = managedInstalls(config).get(source.name);
  const checkout = source.type === "git" ? gitBundleCheckout(source) : undefined;
  // What this removal deletes: an npm install inside akm's cache, or a read-only git bundle's clone akm made, ignored
  // files included, refused while it holds uncommitted changes or unpushed commits. Any other checkout, a writable
  // bundle's always, stays on disk and is named.
  const deleted = managed
    ? deletableSnapshotDir(managed.localRoot ?? "")
    : checkout && !resolveWritable(source)
      ? deletableSnapshotDir(checkout.repoDir)
      : undefined;
  if (checkout && deleted) assertCheckoutHasNoLocalWork(deleted, `Git bundle checkout at ${deleted}`);
  const kept = checkout && !deleted ? findGitRepoRoot(checkout.repoDir, getCacheDir()) : undefined;
  const updatedConfig = mutateConfig((current) => removeBundleFromConfig(current, source.name)).config;
  // A no-op for a bundle with no lock row.
  await removeLockEntry(source.name);
  if (deleted) cleanupDirectoryBestEffort(deleted, "remove");
  const keptCheckout = kept ? leaveCheckout(source.name, kept) : undefined;
  const index = await buildIndex({ stashDir });

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    target,
    removed: {
      id: managed?.installId ?? source.name,
      source: source.type,
      ref: managed?.ref ?? source.path ?? source.url ?? target,
      cacheDir: managed?.localRoot ?? "",
      stashRoot: managed?.localRoot ?? source.path ?? "",
      keptCheckout,
    },
    config: {
      sourceCount: getSources(updatedConfig).length,
    },
    index: indexSummary(index),
  };
}

// ── akmUpdate ────────────────────────────────────────────────────────────────

export const INDEX_NOT_REFRESHED =
  "The bundle was updated but its search index was not refreshed; `akm index` (or the next scheduled build) will index it.";

/**
 * The locked `<rev>` directory of an npm install whose upstream still resolves to the locked revision, so there is
 * nothing to fetch or publish. Undefined when the install must be fetched: `--force`, a lockless install, a missing
 * directory, or a new upstream revision.
 */
async function lockedRevision(managed: ManagedInstall, force: boolean): Promise<SourceLockData | undefined> {
  if (force || !managed.resolvedRevision || !managed.localRoot) return undefined;
  const revisionDir = installRevisionDir(getRegistryCacheDir(), managed.localRoot);
  if (!revisionDir || !isDirectory(managed.localRoot)) return undefined;
  // An npm install's ref, so it parses as one.
  const resolved = await resolveRegistryArtifact(parseRegistryRef(managed.ref) as ParsedNpmRef);
  if (resolved.resolvedRevision !== managed.resolvedRevision) return undefined;
  return {
    id: managed.installId,
    source: "npm",
    ref: managed.ref,
    artifactUrl: resolved.artifactUrl,
    resolvedVersion: managed.resolvedVersion,
    resolvedRevision: managed.resolvedRevision,
    contentDir: managed.localRoot,
    cacheDir: revisionDir,
    extractedDir: path.join(revisionDir, "extracted"),
    syncedAt: managed.installedAt ?? "",
  };
}

function updatedItem(managed: ManagedInstall, synced: SourceLockData): UpdateResultItem {
  const version = (managed.resolvedVersion ?? "") !== (synced.resolvedVersion ?? "");
  const revision = (managed.resolvedRevision ?? "") !== (synced.resolvedRevision ?? "");
  return {
    id: managed.installId,
    source: "npm",
    ref: managed.ref,
    previous: {
      resolvedVersion: managed.resolvedVersion,
      resolvedRevision: managed.resolvedRevision,
      cacheDir: managed.localRoot ?? "",
    },
    installed: {
      id: managed.installId,
      source: "npm",
      ref: synced.ref,
      artifactUrl: synced.artifactUrl,
      resolvedVersion: synced.resolvedVersion,
      resolvedRevision: synced.resolvedRevision,
      stashRoot: synced.contentDir,
      cacheDir: synced.cacheDir,
      installedAt: synced.syncedAt,
      writable: false,
      extractedDir: synced.extractedDir,
    },
    changed: { version, revision, any: version || revision },
  };
}

/**
 * After a real revision change, keep the previous `<rev>` directory (a process may still be running from it) and
 * the current one, and remove every other one in the install's directory: they are akm's re-fetchable cache.
 */
function pruneOlderRevisions(previousRoot: string | undefined, currentCacheDir: string): void {
  const previousDir = previousRoot && installRevisionDir(getRegistryCacheDir(), previousRoot);
  const currentDir = path.resolve(currentCacheDir);
  const installDir = path.dirname(currentDir);
  if (!previousDir || previousDir === currentDir || path.dirname(previousDir) !== installDir) return;
  // asset-io: install
  for (const entry of fs.readdirSync(installDir, { withFileTypes: true })) {
    const dir = path.join(installDir, entry.name);
    if (entry.isDirectory() && dir !== previousDir && dir !== currentDir) cleanupDirectoryBestEffort(dir, "update");
  }
}

/**
 * `akm bundle update <target>` or `--all`. Every source is fetched first: an npm install into a new `<rev>` directory,
 * a git checkout pulled in place, a website re-crawled, a filesystem source that is a git checkout pulled. Then, under
 * the rebuild lock and the asset-mutation lease, each new npm install is published (its lock row) and the index is
 * built once, without hydrating sources and leaving detected adapters out of config.json (the next `akm index` records
 * them). A filesystem source is reconciled by that build only when it scanned completely. With `--all` a source that
 * fails is reported and the others go on.
 */
/** A pulled checkout's branch and commit, what the pull did, and the work in it that is not on origin. */
async function checkoutState(repoDir: string, pulled: PullResult): Promise<Partial<UpdatePlainSyncedItem>> {
  const status = await readBundleGitStatus(repoDir);
  return {
    ...(status?.branch ? { branch: status.branch } : {}),
    ...(status?.lastCommit ? { revision: status.lastCommit.sha } : {}),
    ...("outcome" in pulled ? { outcome: pulled.outcome } : {}),
    ...(typeof status?.ahead === "number" ? { ahead: status.ahead } : {}),
    ...(typeof status?.uncommitted === "number" ? { uncommitted: status.uncommitted } : {}),
  };
}

export async function akmUpdate(input?: {
  target?: string;
  all?: boolean;
  force?: boolean;
  pull?: "ff-only" | "merge";
  stashDir?: string;
}): Promise<UpdateResponse> {
  const target = input?.target?.trim();
  const all = input?.all === true;
  const force = input?.force === true;
  if (all === Boolean(target)) {
    const message = all ? "Specify either <target> or --all, not both." : "Either <target> or --all is required.";
    throw new UsageError(message, "MISSING_OR_AMBIGUOUS_TARGET");
  }
  const config = loadConfig();
  const configured = getSources(config);
  let sources = configured.filter((source) => source.enabled !== false);
  if (target) {
    const key = resolveBundleTarget(config, target);
    sources = configured.filter((source) => source.name === key);
    if (sources.length === 0) throw new NotFoundError(`No matching source for target: ${target}`, "SOURCE_NOT_FOUND");
  }
  const fastForwardOnly = input?.pull === "ff-only";
  if (input?.pull) {
    const source = sources[0];
    if (!target || !source || (source.type !== "git" && source.type !== "filesystem")) {
      throw new UsageError("Pull requires a git-backed bundle.");
    }
    if (source.enabled === false) throw new UsageError(`Bundle "${target}" is disabled and cannot be pulled.`);
    if (input.pull === "merge" && !resolveWritable(source)) {
      throw new UsageError("Pull --merge requires a writable bundle.");
    }
  }
  const initialDir =
    input?.stashDir ??
    beforeGitRefresh(
      config,
      sources.map((source) => source.name),
    );
  const managedByKey = managedInstalls(config);

  const processed: UpdateResultItem[] = [];
  const plainSynced: UpdatePlainSyncedItem[] = [];
  const skipped: UpdateSkippedItem[] = [];
  const fetched: { managed: ManagedInstall; synced: SourceLockData }[] = [];
  const readInPlace: typeof sources = [];
  const gitStates = new Map<string, Partial<UpdatePlainSyncedItem>>();

  // Registry-managed installs first, then the rest, each in config order.
  const ordered = [
    ...sources.filter((source) => managedByKey.has(source.name)),
    ...sources.filter((source) => !managedByKey.has(source.name)),
  ];
  for (const source of ordered) {
    try {
      const sourceType = source.type as SourceKind;
      switch (sourceType) {
        case "git": {
          const updated = updateBundleCheckout(source, resolveWritable(source), fastForwardOnly);
          const state = updated ? await checkoutState(updated.repoDir, updated.pulled) : {};
          plainSynced.push({ id: source.name, kind: "git", ref: source.url ?? "", ...state });
          break;
        }
        case "website":
          // The provider builds its snapshot in a staging directory and swaps it in, so a killed refresh keeps the mirror.
          await createWebsiteProvider(source).sync({
            force: true,
            secrets: storeSecretResolver,
            ensureWebsiteMirror,
          });
          plainSynced.push({ id: source.name, kind: "website", ref: source.url ?? "" });
          break;
        case "npm": {
          // A lockless npm bundle has no content until a registry round-trip picks a version, so it is installed as
          // `akm bundle add` installs one and is a managed install from then on.
          const spec = source.path ?? "";
          const managed = managedByKey.get(source.name) ?? {
            id: source.name,
            source: "npm",
            ref: spec.startsWith("npm:") ? spec : `npm:${spec}`,
            installId: source.name,
          };
          const locked = await lockedRevision(managed, force);
          const synced = locked ?? (await syncFromRef(managed.ref, { force }));
          if (!locked) fetched.push({ managed, synced });
          processed.push(updatedItem(managed, synced));
          break;
        }
        case "filesystem":
          if (source.path && isGitBackedStash(source.path)) {
            const pulled = pullBundle({
              name: source.name,
              repoDir: source.path,
              writable: resolveWritable(source),
              fastForwardOnly,
              path: true,
            });
            if ("skipped" in pulled)
              skipped.push({ id: source.name, kind: "filesystem", status: "skipped", reason: pulled.skipped });
            else {
              readInPlace.push(source);
              gitStates.set(source.name, await checkoutState(source.path, pulled));
            }
          } else {
            if (input?.pull) throw new UsageError("Pull requires a git-backed bundle.");
            readInPlace.push(source);
          }
          break;
        case "location":
          readInPlace.push(source);
          break;
        default: {
          const unhandled: never = sourceType;
          throw new Error(`Unhandled source type: ${String(unhandled)}`);
        }
      }
    } catch (error) {
      if (!all) throw error;
      const code = error instanceof AkmError ? error.code : undefined;
      const reason = `failed: ${toErrorMessage(error)}`;
      const id = managedByKey.get(source.name)?.installId ?? source.name;
      skipped.push({ id, kind: source.type as SourceKind, status: "failed", code, reason });
    }
  }

  const stashDir = initialDir ?? resolveStashDir();
  const index = await withIndexBuildLock((build) =>
    withAssetMutationLease("source-update", async () => {
      for (const { managed, synced } of fetched) {
        await upsertLockEntry({
          id: managed.id,
          source: "npm",
          ref: synced.ref,
          resolvedVersion: synced.resolvedVersion,
          resolvedRevision: synced.resolvedRevision,
          integrity: synced.integrity,
          localRoot: synced.contentDir,
          installedAt: synced.syncedAt,
        });
      }
      try {
        const built = await build({ stashDir, hydrateSources: false, persistDetectedAdapters: false });
        if (isSkippedIndexBuild(built)) warn(INDEX_NOT_REFRESHED);
        return built;
      } catch (error) {
        warn(INDEX_NOT_REFRESHED);
        throw error;
      }
    }),
  );
  for (const { managed, synced } of fetched) pruneOlderRevisions(managed.localRoot, synced.cacheDir);

  for (const source of readInPlace) {
    const { name: id } = source;
    const type = source.type as "filesystem" | "location";
    if (isSkippedIndexBuild(index)) {
      const reason = `Another akm process is building the index; ${type} source "${id}" is reconciled by the next build.`;
      skipped.push({ id, kind: type, status: "skipped", reason });
    } else if (!index.scanComplete) {
      const reason = `${type === "location" ? "Location" : "Filesystem"} source "${id}" was not scanned completely; preserving its last-known-good index rows.`;
      skipped.push({ id, kind: type, status: "skipped", code: "SOURCE_SCAN_INCOMPLETE", reason });
    } else {
      plainSynced.push({
        id,
        kind: type,
        ref: (type === "location" ? source.location : source.path) ?? id,
        ...gitStates.get(id),
      });
    }
  }

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    target,
    all,
    processed,
    ...(plainSynced.length ? { plainSynced } : {}),
    ...(skipped.length ? { skipped } : {}),
    config: { sourceCount: configured.length },
    index: isSkippedIndexBuild(index)
      ? indexSummary(index)
      : { ...indexSummary(index), scanComplete: index.scanComplete, semanticStatus: index.verification.semanticStatus },
  };
}
