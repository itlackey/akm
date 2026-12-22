// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Where a bundle's content is, by kind. This module is a leaf on purpose: `core/config` finds a bundle's directory
 * with it, so it imports no config module, no provider and no adapter (`provider-utils`, `git-checkout`).
 */

import fs from "node:fs";
import path from "node:path";
import { isBundleSlug } from "../../core/asset/asset-ref";
import { toErrorMessage } from "../../core/common";
import type { SourceConfigEntry } from "../../core/config/config-types";
import { rethrowIfTestIsolationError } from "../../core/errors";
import { bundleCheckoutDir } from "../../core/paths";
import { lockContentRootFor } from "../../integrations/lockfile";
import { getCachePaths, parseGitRepoUrl } from "../git-url";
import { getWebsiteCachePaths, validateWebsiteUrl } from "../website-url";

/** Where a git bundle's checkout is on disk. */
export interface GitBundleCheckout {
  /**
   * The directory akm keeps the checkout in, and the extent of what `akm sync` commits. A legacy lock row's is the
   * install root it recorded, which can sit below the repository's top level.
   */
  readonly repoDir: string;
  /** The directory the bundle's content is read from, before its configured `root`. */
  readonly contentRoot: string;
}

/**
 * The one place that finds a git bundle's checkout: `$DATA/bundles/<name>` when it exists, else the install root its
 * lock row records, else the mirror an older akm cloned from the URL, when it exists. Undefined when there is none.
 */
export function gitBundleCheckout(bundle: Pick<SourceConfigEntry, "name" | "url">): GitBundleCheckout | undefined {
  const own = bundle.name && isBundleSlug(bundle.name) ? bundleCheckoutDir(bundle.name) : undefined;
  if (own && fs.existsSync(own)) return { repoDir: own, contentRoot: own };
  // TODO(0.11:reader-conversions): the install root a legacy lock row records.
  const locked = lockContentRootFor(bundle.name, "git");
  if (locked) return { repoDir: locked, contentRoot: locked };
  // TODO(0.11:reader-conversions): the legacy lockless mirror, whose content is its content/ directory when it has one.
  if (!bundle.url) return undefined;
  const mirror = getCachePaths(parseGitRepoUrl(bundle.url).canonicalUrl).repoDir;
  if (!fs.existsSync(mirror)) return undefined;
  const content = path.join(mirror, "content");
  // asset-io: bundle-root git checkout layout
  return {
    repoDir: mirror,
    contentRoot: fs.statSync(content, { throwIfNoEntry: false })?.isDirectory() ? content : mirror,
  };
}

/**
 * The content directory the indexer walks for a config entry: `{ dir }`, or `{ error }` with the reason there is
 * none, so the caller can skip the entry and say why. An npm bundle's is its lock row's root, a git bundle's its
 * checkout's (which writes use too), a website's its cache's.
 */
export function resolveEntryContent(entry: SourceConfigEntry): { dir: string } | { error: string } {
  try {
    switch (entry.type) {
      case "filesystem":
        return entry.path ? { dir: entry.path } : { error: "filesystem source requires a `path`" };
      case "git": {
        const checkout = gitBundleCheckout(entry);
        const name = entry.name ?? "git";
        return checkout
          ? { dir: checkout.contentRoot }
          : { error: `Git bundle "${name}" has no checkout; run \`akm bundle update ${name}\`.` };
      }
      case "npm": {
        const root = lockContentRootFor(entry.name, "npm");
        return root
          ? { dir: root }
          : {
              error: `npm source "${entry.name ?? entry.url ?? "npm"}" has no resolved content path — run \`akm bundle update\` to sync it before indexing.`,
            };
      }
      case "website":
        return { dir: getWebsiteCachePaths(validateWebsiteUrl(entry.url ?? "", { allowPrivateHosts: true })).rootDir };
      case "location":
        return { error: 'no source provider is registered for type "location"' };
    }
  } catch (error) {
    rethrowIfTestIsolationError(error);
    return { error: toErrorMessage(error) };
  }
}
