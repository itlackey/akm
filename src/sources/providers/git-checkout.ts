// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { isBundleSlug } from "../../core/asset/asset-ref";
import { resolveStashDir, toErrorMessage } from "../../core/common";
import { type AkmConfig, getSources, resolveSecret, type SourceConfigEntry } from "../../core/config/config";
import { ConfigError, UsageError } from "../../core/errors";
import { findGitRepoRoot } from "../../core/git-path-safety";
import { runGit } from "../../core/git-run";
import { bundleCheckoutDir, getCacheDir } from "../../core/paths";
import { warn } from "../../core/warn";
import { lockContentRootFor } from "../../integrations/lockfile";
import { gitCredentialEnvironment } from "../../registry/resolve";
import { storeSecretResolver } from "../snapshot-fetchers/secret-seam";
import { assertCheckoutHasNoLocalWork, classifyCloneFailure } from "./git-install";
import { getCachePaths, parseGitRepoUrl } from "./git-provider";
import { currentBranch, type PullResult, pullBundle } from "./git-pull";
import { deletableSnapshotDir } from "./install-dir";

/** A managed default can be missing on a fresh host. Resolve its directory after the operation clones it. */
export function beforeGitRefresh(config: AkmConfig, targets: (string | undefined)[]): string | undefined {
  const key = config.defaultBundle;
  if (
    key &&
    targets.includes(key) &&
    config.bundles?.[key]?.git &&
    !process.env.AKM_BUNDLE_DIR?.trim() &&
    !fs.existsSync(bundleCheckoutDir(key))
  )
    return undefined;
  return resolveStashDir();
}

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

const CLONE_TIMEOUT_MS = 120_000;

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
 * Move a git bundle's clone from `$DATA/bundles/<from>` to `$DATA/bundles/<to>` (`akm bundle rename`). False when it
 * has none there; refused when `<to>` already exists.
 */
export function moveBundleCheckout(from: string, to: string): boolean {
  const source = bundleCheckoutDir(from);
  if (!fs.existsSync(source)) return false;
  const target = bundleCheckoutDir(to);
  if (fs.existsSync(target))
    throw new UsageError(`${target} already exists; not moving bundle "${from}"'s checkout over it.`);
  fs.renameSync(source, target);
  return true;
}

/** A git bundle's configured credential, resolved from the environment or akm's store. Throws when it cannot be. */
export function gitCredentialFor(bundle: Pick<SourceConfigEntry, "credential">): string | undefined {
  return bundle.credential ? resolveSecret(bundle.credential, storeSecretResolver.resolveSecret) : undefined;
}

/**
 * Bring a configured git bundle's checkout up to date where it is ({@link pullBundle}), or clone it when it has none.
 * A checkout HEAD keeps detached at the tag or commit its locator names is left as it is: `unchanged`.
 * Returns the checkout and what the pull did; undefined when it cloned.
 */
export function updateBundleCheckout(
  bundle: SourceConfigEntry,
  writable: boolean,
  fastForwardOnly = false,
): { repoDir: string; pulled: PullResult } | undefined {
  const name = bundle.name ?? "";
  const checkout = gitBundleCheckout(bundle);
  if (!checkout) {
    cloneBundle(bundle);
    return undefined;
  }
  const repoDir = findGitRepoRoot(checkout.repoDir, getCacheDir());
  // TODO(0.11:reader-conversions): a read-only install an older akm extracted, with no `.git`.
  if (!repoDir)
    throw new ConfigError(
      `Git bundle "${name}": ${checkout.repoDir} is a snapshot an older akm extracted; run \`akm migrate apply\` to clone it.`,
    );
  const { ref } = parseGitRepoUrl(bundle.url ?? "");
  if (ref && !currentBranch(repoDir)) return { repoDir, pulled: { outcome: "unchanged" } };
  const target = {
    name,
    repoDir,
    writable,
    fastForwardOnly,
    ref,
    env: gitCredentialEnvironment(gitCredentialFor(bundle)),
  };
  return { repoDir, pulled: pullBundle(target) };
}

/**
 * Re-adding a git bundle at another ref (`#v1` to `#v2`, `#main` to `#dev`): a read-only clone is deleted, as `bundle
 * remove` deletes one, so the clone that follows checks the new ref out. A writable checkout is never replaced, so
 * that re-add is refused.
 */
export function dropCheckoutForRef(bundle: SourceConfigEntry, previous: SourceConfigEntry): void {
  const from = parseGitRepoUrl(previous.url ?? "").ref ?? "the default branch";
  const to = parseGitRepoUrl(bundle.url ?? "").ref ?? "the default branch";
  const checkout = from === to ? undefined : gitBundleCheckout(bundle);
  if (!checkout) return;
  const dir = previous.writable === true ? undefined : deletableSnapshotDir(checkout.repoDir);
  if (!dir)
    throw new ConfigError(
      `Git bundle "${bundle.name}": the checkout at ${checkout.repoDir} is at ${from}; not switching it to ${to}. ` +
        "Check the ref out there yourself, or remove the bundle and add it again.",
    );
  assertCheckoutHasNoLocalWork(dir, `Git bundle checkout at ${dir}`);
  fs.rmSync(dir, { recursive: true, force: true });
}

/**
 * Clone a git bundle into `$DATA/bundles/<name>`: a full clone into `.<name>.akm-tmp` beside it, renamed into place.
 * An existing checkout is never replaced; a failed clone leaves nothing behind.
 */
export function cloneBundle(bundle: Pick<SourceConfigEntry, "name" | "url" | "credential">): string {
  const name = bundle.name ?? "";
  if (!bundle.url) throw new ConfigError(`Git bundle "${name}" has no URL.`);
  const target = bundleCheckoutDir(name);
  if (fs.existsSync(target))
    throw new ConfigError(`Git bundle "${name}": ${target} already exists; not cloning over it.`);
  const tmp = path.join(path.dirname(target), `.${name}.akm-tmp`);
  // A clone killed before its rename leaves this behind.
  fs.rmSync(tmp, { recursive: true, force: true });
  const { cloneUrl, ref } = parseGitRepoUrl(bundle.url);
  cloneRepository(cloneUrl, ref, tmp, gitCredentialFor(bundle));
  fs.renameSync(tmp, target);
  return target;
}

/**
 * Clone each enabled git bundle in `config` that has no checkout yet, as `akm setup` does, since indexing never clones.
 * A failed clone fails nothing: it is named with the command that retries it.
 */
export function cloneMissingBundles(config: AkmConfig): void {
  for (const entry of getSources(config)) {
    if (entry.type !== "git" || entry.enabled === false || gitBundleCheckout(entry)) continue;
    try {
      cloneBundle(entry);
    } catch (err) {
      warn(
        `Git bundle "${entry.name}" was not cloned (${toErrorMessage(err)}); run \`akm bundle update ${entry.name}\` to clone it.`,
      );
    }
  }
}

/**
 * A full clone of `cloneUrl` at `ref` (a branch, a tag, or a full commit hash, which `git clone --branch` cannot name)
 * into `dest`. A failed clone is removed and reported.
 */
export function cloneRepository(cloneUrl: string, ref: string | null, dest: string, credential?: string): void {
  const commit = ref !== null && /^([0-9a-f]{40}|[0-9a-f]{64})$/i.test(ref);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const env = gitCredentialEnvironment(credential);
  const branch = ref && !commit ? ["--branch", ref] : [];
  const clone = runGit(["clone", ...branch, cloneUrl, dest], { env, timeout: CLONE_TIMEOUT_MS });
  const checkout = clone.status === 0 && commit ? runGit(["-C", dest, "checkout", "--detach", ref]) : undefined;
  if (clone.status === 0 && (checkout === undefined || checkout.status === 0)) return;
  fs.rmSync(dest, { recursive: true, force: true });
  const failed = checkout ?? clone;
  throw new Error(classifyCloneFailure(cloneUrl, failed.stderr, failed.error));
}
