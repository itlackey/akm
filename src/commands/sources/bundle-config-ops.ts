// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Bundle-map config write helpers.
 *
 * The `stashDir`/`sources[]`/`installed[]` trio is retired: every source is now
 * a `bundles.<slug>` entry, and the primary working stash is the `defaultBundle`.
 * These helpers give the source writers (`akm bundle create`, `akm setup`, `akm bundle add`,
 * `akm sources add/remove`) one place to derive slug-legal bundle keys (via the
 * shared {@link deriveBundleId}), locate an existing bundle by its source
 * descriptor, and set/repoint the primary bundle — without duplicating the
 * keying rules across call sites.
 */

import path from "node:path";
import type { AkmConfig, BundleConfigEntry } from "../../core/config/config";
import { bundleAtDir, primaryBundlePath } from "../../core/config/config";
import { UsageError } from "../../core/errors";
import { deriveBundleId } from "../../indexer/installations";
import { revokeSchedulerActivationsForBundle } from "../../tasks/activation-config";

export { primaryBundlePath };

export interface BundleInsertPosition {
  before?: string;
  after?: string;
}

/**
 * Insert or move a bundle at an explicit config-map position. Object insertion
 * order is bundle resolution priority after `defaultBundle`, which always
 * remains first. Without a position an existing key keeps its place and a new
 * key is appended.
 */
export function placeBundle(
  bundles: Record<string, BundleConfigEntry>,
  key: string,
  entry: BundleConfigEntry,
  position: BundleInsertPosition = {},
): Record<string, BundleConfigEntry> {
  if (position.before && position.after) {
    throw new UsageError("Only one of --before or --after may be used.");
  }
  const target = position.before ?? position.after;
  if (!target) return { ...bundles, [key]: entry };
  if (target === key) throw new UsageError(`Bundle "${key}" cannot be positioned relative to itself.`);
  if (!(target in bundles)) throw new UsageError(`Bundle position target "${target}" is not configured.`);

  const ordered: Record<string, BundleConfigEntry> = {};
  for (const [existingKey, existingEntry] of Object.entries(bundles)) {
    if (existingKey === key) continue;
    if (position.before === existingKey) ordered[key] = entry;
    ordered[existingKey] = existingEntry;
    if (position.after === existingKey) ordered[key] = entry;
  }
  return ordered;
}

/**
 * Upsert the primary filesystem bundle (`{ path, writable: true }`) and point
 * `defaultBundle` at it. The key is the bundle that ALREADY resolves to
 * `stashDir`'s content root (issue #870 — `AKM_BUNDLE_DIR`/`--dir` pointed at a
 * directory already configured under a different id must not mint a second
 * bundle for it), else a fresh slug-legal key. Another bundle's entry, the
 * previous default included, is never rewritten: it stays configured as it was.
 */
export function withPrimaryBundle(config: AkmConfig, stashDir: string): AkmConfig {
  const bundles: Record<string, BundleConfigEntry> = { ...(config.bundles ?? {}) };
  const key =
    bundleAtDir(config, path.resolve(stashDir)) ?? deriveBundleId(undefined, stashDir, new Set(Object.keys(bundles)));
  const { root: _root, ...existing } = bundles[key] ?? {};
  bundles[key] = { ...existing, path: stashDir, writable: true, adapter: "akm" };
  return { ...config, bundles, defaultBundle: key };
}

/** Existing bundle key whose filesystem descriptor resolves to `resolvedPath`, or `undefined`. */
export function bundleKeyForPath(config: AkmConfig, resolvedPath: string): string | undefined {
  for (const [key, bundle] of Object.entries(config.bundles ?? {})) {
    if (typeof bundle.path === "string" && path.resolve(bundle.path) === resolvedPath) return key;
  }
  return undefined;
}

/** Existing bundle key whose git/website/npm descriptor matches `url`, or `undefined`. */
export function bundleKeyForUrl(config: AkmConfig, url: string): string | undefined {
  for (const [key, bundle] of Object.entries(config.bundles ?? {})) {
    if (bundle.git === url || bundle.website?.url === url || bundle.npm === url) return key;
  }
  return undefined;
}

/**
 * Derive a slug-legal, batch-unique bundle key for a new source: prefer the
 * caller's `preferredName` when it is a legal slug, else slug the seed locator
 * (path/url) — the shared {@link deriveBundleId} rule (D-R5), made unique against
 * the currently-configured bundle keys.
 *
 * Every add path validates an explicit `--name` with
 * {@link validateExplicitBundleName} before calling in (an illegal or taken
 * name fails loudly), so a `preferredName` that reaches here is returned as is.
 */
export function nextBundleKey(
  bundles: Record<string, BundleConfigEntry>,
  preferredName: string | undefined,
  seedLocator: string,
): string {
  return deriveBundleId(preferredName, seedLocator, new Set(Object.keys(bundles)));
}

/** `config` without bundle `key`: its scheduler grants are revoked and a default that named it is cleared. */
export function removeBundleFromConfig(config: AkmConfig, key: string): AkmConfig {
  const { [key]: _removed, ...bundles } = config.bundles ?? {};
  return revokeSchedulerActivationsForBundle(
    {
      ...config,
      bundles: Object.keys(bundles).length > 0 ? bundles : undefined,
      ...(config.defaultBundle === key ? { defaultBundle: undefined } : {}),
      ...(config.defaultWriteTarget === key ? { defaultWriteTarget: undefined } : {}),
    },
    key,
  );
}
