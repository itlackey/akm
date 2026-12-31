// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { adapterSkipMessage, adapterSkipOf } from "../../core/adapter/adapter-skips";
import { isBundleSlug } from "../../core/asset/asset-ref";
import { adapterAddressedBy, assertKnownAdapter, detectBundleAdapter } from "../../core/assets/gate";
import { slugForRegistryId, validateExplicitBundleName } from "../../core/bundle-id";
import { isHttpUrl, isWithin, resolveStashDir } from "../../core/common";
import type { AkmConfig, BundleConfigEntry, SourceConfigEntry } from "../../core/config/config";
import {
  bundleEntryToSourceEntry,
  getSources,
  installedSourceDescriptor,
  loadConfig,
  mutateConfig,
} from "../../core/config/config";
import { ConfigError, UsageError } from "../../core/errors";
import { isGitBackedStash } from "../../core/git-path-safety";
import { readOptionalHead } from "../../core/git-run";
import { warn } from "../../core/warn";
import { buildIndex, indexSummary, isSkippedIndexBuild, type SkippedIndexBuild } from "../../indexer/index-build";
import type { IndexResponse } from "../../indexer/indexer";
import { deriveBundleId } from "../../indexer/installations";
import { readLockfile, upsertLockEntry } from "../../integrations/lockfile";
import { parseRegistryRef, toReadableLocalId } from "../../registry/resolve";
import type { InstalledBundle, ParsedGithubRef, ParsedGitRef } from "../../registry/types";
import { parseGitRepoUrl } from "../../sources/git-url";
import { gitBundleCheckout } from "../../sources/providers/entry-content";
import { beforeGitRefresh, dropCheckoutForRef, updateBundleCheckout } from "../../sources/providers/git-checkout";
import { currentBranch } from "../../sources/providers/git-pull";
import { cleanupDirectoryBestEffort, deletableSnapshotDir } from "../../sources/providers/install-dir";
import { detectStashRoot } from "../../sources/providers/provider-utils";
import { syncFromRef } from "../../sources/providers/sync-from-ref";
import { storeSecretResolver } from "../../sources/snapshot-fetchers/secret-seam";
import type { AddResponse } from "../../sources/types";
import { shouldAllowPrivateWebsiteUrlForTests, validateWebsiteInputUrl } from "../../sources/website-url";
import {
  type BundleInsertPosition,
  bundleKeyForPath,
  bundleKeyForUrl,
  nextBundleKey,
  placeBundle,
} from "./bundle-config-ops";
import { assertSourceOptionsSupported } from "./source-manage";

export async function akmAdd(
  input: {
    ref: string;
    name?: string;
    options?: Record<string, unknown>;
    writable?: boolean;
    /** Symbolic Git credential reference; resolved only for Git subprocesses. */
    credential?: string;
    /** Override the auto-detected adapter (#909) for a local directory, or name the adapter that reads a store: `ref` is then its `location`. */
    adapter?: string;
  } & BundleInsertPosition,
): Promise<AddResponse> {
  const ref = input.ref.trim();
  if (!ref)
    throw new UsageError(
      "Install ref or local directory is required. " +
        "Examples: `akm bundle add @scope/stash`, `akm bundle add github:owner/repo`, `akm bundle add ./local/path`",
    );

  // An adapter that reads a store (a keyring, a vault) takes the store's name, not a directory or a package.
  if (input.adapter !== undefined && adapterAddressedBy(input.adapter) === "location") {
    return addLocationSource(ref, resolveStashDir(), input.name, input.adapter, input);
  }

  if (shouldAddAsWebsiteUrl(ref)) {
    return addWebsiteSource(ref, resolveStashDir(), input.name, input.options, input);
  }

  // Local directories become filesystem bundles; registry refs use the
  // registry-backed bundle installer below.
  const parsed = parseRegistryRef(ref);
  if (parsed.source === "local") {
    return addLocalSource({
      ref,
      sourcePath: parsed.sourcePath,
      stashDir: resolveStashDir(),
      explicitName: input.name,
      explicitAdapter: input.adapter,
      position: input,
    });
  }

  return addRegistryStash({
    ref,
    parsedRef: parsed,
    explicitName: input.name,
    writable: input.writable,
    credentialRef: input.credential,
    position: input,
  });
}

/** Add a local directory as a filesystem bundle. */
async function addLocalSource({
  ref,
  sourcePath,
  stashDir,
  explicitName,
  explicitAdapter,
  position,
}: {
  ref: string;
  sourcePath: string;
  stashDir: string;
  explicitName?: string;
  explicitAdapter?: string;
  position: BundleInsertPosition;
}): Promise<AddResponse> {
  const stashRoot = detectStashRoot(sourcePath);
  const resolvedPath = path.resolve(stashRoot);
  if (isGitBackedStash(resolvedPath) && !currentBranch(resolvedPath)) {
    throw new UsageError(
      `${resolvedPath} is a git checkout with a detached HEAD; check out a branch first, then add it.`,
    );
  }
  const adapter = explicitAdapter ?? detectBundleAdapter(resolvedPath);
  let bundleKey = explicitName ?? toReadableLocalId(resolvedPath);
  assertKnownAdapter(bundleKey, adapter);
  mutateConfig((config) => {
    const existing = bundleKeyForPath(config, resolvedPath);
    if (existing) {
      if (explicitName !== undefined) {
        validateExplicitBundleName(config.bundles ?? {}, explicitName, existing);
      }
      bundleKey = existing;
      const current = config.bundles?.[existing];
      if (current?.adapter !== undefined && explicitAdapter === undefined) return config;
      const bundles = { ...(config.bundles ?? {}) };
      const { root: _root, ...rest } = current ?? {};
      bundles[existing] = { ...rest, path: resolvedPath, adapter };
      return { ...config, bundles };
    }
    const bundles: Record<string, BundleConfigEntry> = { ...(config.bundles ?? {}) };
    // D6: an explicit `--name` is a contract on this (local) add path — validated
    // strictly before nextBundleKey derives a key, since that shared helper is also
    // used by the out-of-scope `akm source add` (`addStash`) and stays forgiving.
    if (explicitName !== undefined) validateExplicitBundleName(bundles, explicitName);
    bundleKey = nextBundleKey(bundles, explicitName, resolvedPath);
    const entry: BundleConfigEntry = { path: resolvedPath, adapter };
    return { ...config, bundles: placeBundle(bundles, bundleKey, entry, position) };
  });

  // The adapter is compared with akm's here and in `akm doctor`; the index no longer says it.
  const skip = adapterSkipOf({ name: bundleKey, path: resolvedPath, adapterId: adapter });
  if (skip) warn(adapterSkipMessage(bundleKey, skip));

  const index = await buildIndex({ stashDir });
  const updatedConfig = loadConfig();

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    ref,
    bundleId: bundleKey,
    sourceAdded: {
      type: "filesystem",
      path: resolvedPath,
      name: bundleKey,
      stashRoot: resolvedPath,
    },
    config: {
      sourceCount: getSources(updatedConfig).length,
    },
    index: addedIndexSummary(index),
  };
}

/** Add a store a location adapter reads (a keyring, a vault) as a bundle: `location` names it. */
async function addLocationSource(
  location: string,
  stashDir: string,
  explicitName: string | undefined,
  adapter: string,
  position: BundleInsertPosition = {},
): Promise<AddResponse> {
  let bundleKey = explicitName ?? "";
  mutateConfig((config) => {
    const bundles: Record<string, BundleConfigEntry> = { ...(config.bundles ?? {}) };
    const existing = Object.entries(bundles).find(
      // asset-io: config the config entry already naming this location
      ([, bundle]) => bundle.location === location && bundle.adapter === adapter,
    )?.[0];
    if (existing) {
      if (explicitName !== undefined) validateExplicitBundleName(bundles, explicitName, existing);
      bundleKey = existing;
      return config;
    }
    if (explicitName !== undefined) validateExplicitBundleName(bundles, explicitName);
    bundleKey = nextBundleKey(bundles, explicitName, location);
    return { ...config, bundles: placeBundle(bundles, bundleKey, { location, adapter }, position) };
  });

  const index = await buildIndex({ stashDir });
  const updatedConfig = loadConfig();

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    ref: location,
    bundleId: bundleKey,
    sourceAdded: { type: "location", location, name: bundleKey },
    config: { sourceCount: getSources(updatedConfig).length },
    index: addedIndexSummary(index),
  };
}

async function addWebsiteSource(
  ref: string,
  stashDir: string,
  name?: string,
  options?: Record<string, unknown>,
  position: BundleInsertPosition = {},
): Promise<AddResponse> {
  const allowPrivateHosts = shouldAllowPrivateWebsiteUrlForTests(ref);
  const normalizedUrl = validateWebsiteInputUrl(ref, { allowPrivateHosts });
  const numberOption = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
  const maxPages = numberOption(options?.maxPages);
  const maxDepth = numberOption(options?.maxDepth);
  let entry: SourceConfigEntry | undefined;
  let bundleId = "";
  mutateConfig((config) => {
    const bundles: Record<string, BundleConfigEntry> = { ...(config.bundles ?? {}) };
    const existingKey = bundleKeyForUrl(config, normalizedUrl);
    if (existingKey && name !== undefined) {
      validateExplicitBundleName(bundles, name, existingKey);
    }
    // An explicit `--name` is a contract (D6) — validated strictly and used
    // as-is, never silently substituted. A DERIVED default (no --name) keeps
    // the forgiving `deriveBundleId` fallback, so a dotted hostname or a
    // URL collision still mints a usable id instead of erroring.
    let key: string;
    if (existingKey) {
      key = existingKey;
    } else if (name !== undefined) {
      validateExplicitBundleName(bundles, name);
      key = name;
    } else {
      key = deriveBundleId(toWebsiteName(normalizedUrl), normalizedUrl, new Set(Object.keys(bundles)));
    }
    bundleId = key;
    // Merge onto the existing descriptor rather than replacing it: re-running
    // `bundle add` for a URL that already has a bundle would otherwise drop
    // respectRobots / refresh, silently restoring default robots enforcement
    // and changing what the next update fetches. Explicitly-passed maxPages /
    // maxDepth still win over the stored values.
    const existingWebsite = existingKey ? ((bundles[key]?.website ?? {}) as Record<string, unknown>) : {};
    const website = {
      ...existingWebsite,
      url: normalizedUrl,
      ...(maxPages !== undefined ? { maxPages } : {}),
      ...(maxDepth !== undefined ? { maxDepth } : {}),
    };
    const nextBundle: BundleConfigEntry = {
      ...(existingKey ? bundles[key] : {}),
      website,
      adapter: "website-snapshot",
      writable: false,
    };
    if (JSON.stringify(bundles[key]) === JSON.stringify(nextBundle)) {
      entry = bundleEntryToSourceEntry(key, bundles[key]!) as SourceConfigEntry;
      return config;
    }
    const nextBundles = placeBundle(bundles, key, nextBundle, position);
    entry = bundleEntryToSourceEntry(key, nextBundle) as SourceConfigEntry;
    return { ...config, bundles: nextBundles };
  });

  const { ensureWebsiteMirror } = await import("../../sources/snapshot-fetchers/website-ingest");
  const cachePaths = await ensureWebsiteMirror(entry as SourceConfigEntry, {
    requireStashDir: true,
    resolveSecret: storeSecretResolver.resolveSecret,
    ...(allowPrivateHosts ? { allowPrivateHosts: true } : {}),
  });
  const index = await buildIndex({ stashDir });
  const updatedConfig = loadConfig();

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    ref,
    bundleId,
    sourceAdded: {
      type: "website",
      url: normalizedUrl,
      name: entry?.name,
      stashRoot: cachePaths.stashDir,
    },
    config: {
      sourceCount: getSources(updatedConfig).length,
    },
    index: addedIndexSummary(index),
  };
}

/**
 * Install a stash from a registry (npm, github, git): a git bundle is cloned into `$DATA/bundles/<name>`
 * ({@link addGitBundle}); anything else is fetched by the matching syncable provider and recorded in the lock.
 */
async function addRegistryStash({
  ref,
  parsedRef,
  explicitName,
  writable,
  credentialRef,
  position,
}: {
  ref: string;
  parsedRef: ReturnType<typeof parseRegistryRef>;
  explicitName?: string;
  writable?: boolean;
  credentialRef?: string;
  position: BundleInsertPosition;
}): Promise<AddResponse> {
  const git = parsedRef.source === "git" || parsedRef.source === "github";
  assertSourceOptionsSupported({ writable, credential: credentialRef, git, filesystem: false });

  const currentConfig = loadConfig();
  const existingBundleKey = findInstalledBundleKey(currentConfig.bundles ?? {}, parsedRef.id);
  // D6: validate an explicit `--name` before any network sync or write — an
  // illegal name, a name already taken by a different bundle, or re-adding
  // this same install under a different name than it already carries must
  // fail loudly here, not mint a `-<hash>` fallback deep inside the config
  // mutation below.
  if (explicitName !== undefined) {
    validateExplicitBundleName(currentConfig.bundles ?? {}, explicitName, existingBundleKey);
  }
  const existingBundle = existingBundleKey ? currentConfig.bundles?.[existingBundleKey] : undefined;
  if (parsedRef.source === "git" || parsedRef.source === "github") {
    let stashDir: string | undefined;
    try {
      stashDir = beforeGitRefresh(currentConfig, [existingBundleKey]);
    } catch (error) {
      // Without an existing working directory, the first clone becomes the working bundle.
      if (currentConfig.defaultBundle || !(error instanceof ConfigError && error.code === "STASH_DIR_NOT_FOUND"))
        throw error;
    }
    return addGitBundle({
      ref,
      parsedRef,
      bundleId:
        existingBundleKey ??
        explicitName ??
        deriveBundleId(slugForRegistryId(parsedRef.id), ref, new Set(Object.keys(currentConfig.bundles ?? {}))),
      stashDir,
      credential: credentialRef || existingBundle?.credential,
      writable: writable === true || existingBundle?.writable === true,
      position,
      previous: existingBundle,
    });
  }
  const stashDir = resolveStashDir();
  const priorLock = existingBundleKey ? readLockfile().find((entry) => entry.id === existingBundleKey) : undefined;
  // The install directory this re-add moves off is deleted below.
  const priorDir = priorLock?.localRoot ? deletableSnapshotDir(priorLock.localRoot) : undefined;
  const synced = await syncFromRef(ref);

  const { config: updatedConfig, bundleId } = upsertInstalledRegistryEntry(
    {
      id: synced.id,
      source: synced.source,
      ref: synced.ref,
      artifactUrl: synced.artifactUrl,
      resolvedVersion: synced.resolvedVersion,
      resolvedRevision: synced.resolvedRevision,
      stashRoot: synced.contentDir,
      cacheDir: synced.cacheDir,
      installedAt: synced.syncedAt,
    },
    position,
    credentialRef,
    explicitName,
  );

  await upsertLockEntry({
    id: bundleId,
    source: synced.source,
    ref: synced.ref,
    resolvedVersion: synced.resolvedVersion,
    resolvedRevision: synced.resolvedRevision,
    integrity: synced.integrity,
    // §10.2 resolved lock state the install flow has on hand.
    localRoot: synced.contentDir,
    installedAt: synced.syncedAt,
  });

  // Clean up the old install on re-install (moved cache), unless the new root is inside it.
  if (priorDir && !isWithin(synced.contentDir, priorDir)) cleanupDirectoryBestEffort(priorDir, "bundle add");

  const index = await buildIndex({ stashDir });

  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    ref,
    bundleId,
    registryId: synced.id,
    installed: {
      id: synced.id,
      source: synced.source,
      ref: synced.ref,
      artifactUrl: synced.artifactUrl,
      resolvedVersion: synced.resolvedVersion,
      resolvedRevision: synced.resolvedRevision,
      stashRoot: synced.contentDir,
      cacheDir: synced.cacheDir,
      extractedDir: synced.extractedDir,
      installedAt: synced.syncedAt,
    },
    config: {
      sourceCount: getSources(updatedConfig).length,
    },
    index: addedIndexSummary(index),
  };
}

/**
 * Add a git bundle: clone it into `$DATA/bundles/<name>`, or bring the checkout it already has up to date
 * ({@link updateBundleCheckout}), then write its config entry, with the content root found in it as `root`. No lock
 * row: config alone says where the checkout is.
 */
async function addGitBundle(input: {
  ref: string;
  parsedRef: ParsedGitRef | ParsedGithubRef;
  bundleId: string;
  stashDir?: string;
  credential?: string;
  writable: boolean;
  position: BundleInsertPosition;
  /** The bundle's config entry before this re-add. */
  previous?: BundleConfigEntry;
}): Promise<AddResponse> {
  const { ref, parsedRef, bundleId } = input;
  const entry = bundleEntryToSourceEntry(bundleId, {
    ...installedSourceDescriptor(parsedRef.source, parsedRef.ref, ""),
    ...(input.credential ? { credential: input.credential } : {}),
  }) as SourceConfigEntry;
  if (input.previous)
    dropCheckoutForRef(entry, bundleEntryToSourceEntry(bundleId, input.previous) as SourceConfigEntry);
  updateBundleCheckout(entry, input.writable);
  const checkout = gitBundleCheckout(entry);
  if (!checkout) throw new ConfigError(`Git bundle "${bundleId}" has no checkout after the clone.`);
  const installed: InstalledBundle = {
    id: parsedRef.id,
    source: parsedRef.source,
    ref: parsedRef.ref,
    artifactUrl: parseGitRepoUrl(entry.url ?? "").cloneUrl,
    resolvedVersion: parsedRef.requestedRef,
    resolvedRevision: readOptionalHead(checkout.repoDir),
    stashRoot: detectStashRoot(checkout.contentRoot),
    cacheDir: checkout.repoDir,
    installedAt: new Date().toISOString(),
    writable: input.writable,
  };
  const root = path.relative(checkout.contentRoot, installed.stashRoot);
  const { config } = upsertInstalledRegistryEntry(
    installed,
    input.position,
    input.credential,
    bundleId,
    root,
    !input.stashDir,
  );
  const stashDir = input.stashDir ?? resolveStashDir();
  const index = await buildIndex({ stashDir });
  return {
    schemaVersion: 1,
    bundleDir: stashDir,
    ref,
    bundleId,
    registryId: parsedRef.id,
    installed: { ...installed, extractedDir: checkout.repoDir },
    config: { sourceCount: getSources(config).length },
    index: addedIndexSummary(index),
  };
}

/**
 * Persist or replace a registry-installed source as a `bundles` entry
 * (the desired/resolved split). The bundle carries ONLY the
 * desired descriptor (git/npm locator + preserved `registryId` + `writable`);
 * the resolved cache root belongs exclusively in the lock (written by callers
 * via {@link upsertLockEntry} with the returned `bundleId`). A new install is
 * keyed by `explicitName` (the CLI's `--name`) when given. Returns the config
 * plus the derived bundle id so the caller keys its lock entry identically.
 */
function upsertInstalledRegistryEntry(
  entry: InstalledBundle,
  position: BundleInsertPosition = {},
  credential?: string,
  explicitName?: string,
  root?: string,
  bootstrap = false,
): { config: AkmConfig; bundleId: string } {
  let bundleId = entry.id;
  const config = mutateConfig((current) => {
    const bundles: Record<string, BundleConfigEntry> = { ...(current.bundles ?? {}) };
    bundleId = resolveInstalledBundleKey(bundles, entry.id, entry.stashRoot, explicitName);
    const existing = bundles[bundleId];
    const descriptor = installedSourceDescriptor(entry.source, entry.ref, path.resolve(entry.stashRoot));
    const effectiveCredential = credential ?? bundles[bundleId]?.credential;
    const nextEntry: BundleConfigEntry = {
      ...descriptor,
      ...(effectiveCredential ? { credential: effectiveCredential } : {}),
      ...(entry.writable === true ? { writable: true } : {}),
      ...(entry.id !== bundleId ? { registryId: entry.id } : {}),
      adapter: existing?.adapter ?? detectBundleAdapter(path.resolve(entry.stashRoot)),
      ...(existing?.root !== undefined ? { root: existing.root } : root ? { root } : {}),
    };
    return {
      ...current,
      ...(bootstrap && !current.defaultBundle ? { defaultBundle: bundleId } : {}),
      bundles: placeBundle(bundles, bundleId, nextEntry, position),
    };
  }).config;
  return { config, bundleId };
}

/**
 * The bundle key that maps to a registry install id, or `undefined` when no
 * bundle currently represents it. A non-slug-legal install id (e.g.
 * `github:owner/repo`) is preserved verbatim on the bundle's `registryId`; a
 * slug-legal id is used directly as the key.
 */
function findInstalledBundleKey(bundles: Record<string, BundleConfigEntry>, installId: string): string | undefined {
  for (const [key, bundle] of Object.entries(bundles)) {
    if (bundle.registryId === installId) return key;
  }
  if (isBundleSlug(installId) && installId in bundles) return installId;
  return undefined;
}

/**
 * The stable bundle key for a registry install: reuse the existing bundle for
 * this install id (so re-installs keep the same key — a caller-visible name
 * mismatch was already rejected upstream, by {@link validateExplicitBundleName}
 * in `addRegistryStash`, before any write). Otherwise an explicit `--name`
 * (D6) is a contract — validated strictly and used as-is, never silently
 * substituted. Without one, a batch-unique key is derived via the shared
 * {@link deriveBundleId} (D-R5) from the package/repo name the install id
 * names rather than the basename of the materialized cache directory
 * (`extracted`) — unique against the currently-configured bundle keys.
 */
function resolveInstalledBundleKey(
  bundles: Record<string, BundleConfigEntry>,
  installId: string,
  stashRoot: string,
  explicitName?: string,
): string {
  const existing = findInstalledBundleKey(bundles, installId);
  if (existing) return existing;
  if (explicitName !== undefined) {
    validateExplicitBundleName(bundles, explicitName);
    return explicitName;
  }
  return deriveBundleId(slugForRegistryId(installId), path.resolve(stashRoot), new Set(Object.keys(bundles)));
}

/** The index block an add reports: {@link indexSummary} with the build's warnings. */
function addedIndexSummary(index: IndexResponse | SkippedIndexBuild): AddResponse["index"] {
  if (isSkippedIndexBuild(index) || !index.warnings?.length) return indexSummary(index);
  return { ...indexSummary(index), warnings: index.warnings };
}

// Keep this list limited to widely-used git hosts for the non-breaking
// "repo-like URL" fast-path; everything else continues to default to website snapshots.
const KNOWN_GIT_HOSTS = new Set(["github.com", "gitlab.com", "bitbucket.org", "codeberg.org", "git.sr.ht"]);

export function shouldAddAsWebsiteUrl(ref: string): boolean {
  return isHttpUrl(ref) && !isLikelyGitRepositoryUrl(ref);
}

function isLikelyGitRepositoryUrl(ref: string): boolean {
  try {
    const parsed = new URL(ref);
    return KNOWN_GIT_HOSTS.has(parsed.hostname.toLowerCase()) || parsed.pathname.endsWith(".git");
  } catch {
    return false;
  }
}

function toWebsiteName(siteUrl: string): string {
  try {
    return new URL(siteUrl).hostname;
  } catch {
    return siteUrl;
  }
}
