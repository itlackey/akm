// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The improve passes iterate index rows (a snapshot: its membership and order) and read each row's asset through the
 * facade. A row whose asset no bundle holds any more, or whose bytes cannot be read, is a stale row: it reads as absent.
 * A pass over many rows makes one `assetFinder` and hands it in as `find`, so a bundle is listed once and not asked per
 * asset; without one each asset is read as it is now.
 */

import { makeBundleRef, parseBundleRef } from "../../core/asset/asset-ref";
import { bundleNameOf } from "../../core/assets/gate";
import { type Asset, type AssetFinder, assetFinder, findAsset, lookupAsset } from "../../core/assets/read";
import { bundleAt } from "../../core/bundle-at-dir";

export type FindAsset = (ref: string) => Asset | undefined;

/** The asset an index row names, or undefined when no bundle holds it. A stored row is not the caller's to fix, so an outdated spelling resolves quietly. */
export function indexedAsset(
  bundleId: string | undefined,
  conceptId: string,
  find: FindAsset = findAsset,
): Asset | undefined {
  try {
    const ref = makeBundleRef(bundleId, conceptId);
    return bundleId === undefined ? lookupAsset(ref) : find(ref);
  } catch {
    return undefined;
  }
}

/** The text of the asset an index row names; undefined when it is gone or cannot be read. */
export function indexedContent(bundleId: string | undefined, conceptId: string, find?: FindAsset): string | undefined {
  try {
    return indexedAsset(bundleId, conceptId, find)?.entry.content();
  } catch {
    return undefined;
  }
}

/** When the asset an index row names last changed (ms); undefined when it is gone or its bundle does not know. */
export function indexedModifiedMs(
  bundleId: string | undefined,
  conceptId: string,
  find?: FindAsset,
): number | undefined {
  try {
    return indexedAsset(bundleId, conceptId, find)?.entry.modified?.().getTime();
  } catch {
    return undefined;
  }
}

type PlannedRef = { ref: string; itemRef?: string };
export type FindPlanned = (planned: PlannedRef) => Asset | undefined;

/**
 * The asset a planned ref names: its qualified spelling when the planner recorded one, else the ref as written (a
 * qualified spelling no bundle holds any more is gone, not another bundle's copy), in the bundles of `stashDir` when given.
 */
export function plannedAsset(planned: PlannedRef, stashDir?: string, find?: FindAsset): Asset | undefined {
  try {
    const ref = planned.itemRef ?? planned.ref;
    const qualified = parseBundleRef(ref).bundle !== undefined;
    if (qualified && find) return find(ref);
    const bundle = stashDir === undefined ? undefined : bundleAt(stashDir);
    if (qualified) return findAsset(ref, bundle);
    return lookupAsset(ref, bundle === undefined ? undefined : { bundle });
  } catch {
    return undefined;
  }
}

/** The finder of a run over the bundles of `stashDir`. A directory that cannot be read is each lookup's miss, as in `plannedAsset`. */
export function stashFinder(stashDir?: string): AssetFinder {
  return assetFinder(stashDir === undefined ? undefined : () => bundleAt(stashDir));
}

/** {@link plannedAsset} for a pass over many planned refs: it looks them up with one {@link assetFinder}. */
export function plannedAssetFinder(stashDir?: string, find: FindAsset = stashFinder(stashDir)): FindPlanned {
  return (planned) => plannedAsset(planned, stashDir, find);
}

/** The asset `ref` names in the bundle at `stashDir` (a ref that names another bundle is not found here). */
export function assetInStash(stashDir: string, ref: string): Asset | undefined {
  try {
    const bundle = bundleAt(stashDir);
    const parsed = parseBundleRef(ref);
    if (parsed.bundle !== undefined && parsed.bundle !== bundleNameOf(bundle)) return undefined;
    return findAsset(makeBundleRef(bundleNameOf(bundle), parsed.conceptId), bundle);
  } catch {
    return undefined;
  }
}
