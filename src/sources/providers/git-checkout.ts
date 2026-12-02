// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { isBundleSlug } from "../../core/asset/asset-ref";
import { resolveSecret, type SourceConfigEntry } from "../../core/config/config";
import { getDataDir } from "../../core/paths";
import { lockContentRootFor } from "../../integrations/lockfile";
import { storeSecretResolver } from "../snapshot-fetchers/secret-seam";
import { getCachePaths, parseGitRepoUrl } from "./git-provider";

/** Where a git bundle's checkout is on disk. */
interface GitBundleCheckout {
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
 * lock row records, else the mirror its provider clones from the URL (undefined without one). The mirror comes last:
 * it is keyed by URL, so two bundles of one repository share it.
 */
export function gitBundleCheckout(bundle: Pick<SourceConfigEntry, "name" | "url">): GitBundleCheckout | undefined {
  const own = bundle.name && isBundleSlug(bundle.name) ? path.join(getDataDir(), "bundles", bundle.name) : undefined;
  if (own && fs.existsSync(own)) return { repoDir: own, contentRoot: own };
  // TODO(0.11:reader-conversions): the install root a legacy lock row records.
  const locked = lockContentRootFor(bundle.name, "git");
  if (locked) return { repoDir: locked, contentRoot: locked };
  // TODO(0.11:reader-conversions): the legacy lockless mirror, whose content is its content/ directory when it has one.
  if (!bundle.url) return undefined;
  const mirror = getCachePaths(parseGitRepoUrl(bundle.url).canonicalUrl).repoDir;
  const content = path.join(mirror, "content");
  // asset-io: bundle-root git checkout layout
  return {
    repoDir: mirror,
    contentRoot: fs.statSync(content, { throwIfNoEntry: false })?.isDirectory() ? content : mirror,
  };
}

/** A git bundle's configured credential, resolved from the environment or akm's store. Throws when it cannot be. */
export function gitCredentialFor(bundle: Pick<SourceConfigEntry, "credential">): string | undefined {
  return bundle.credential ? resolveSecret(bundle.credential, storeSecretResolver.resolveSecret) : undefined;
}
