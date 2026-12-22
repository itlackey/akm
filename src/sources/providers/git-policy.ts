// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import type { SourceConfigEntry } from "../../core/config/config";
import { getSources, loadConfig } from "../../core/config/config";
import { rethrowIfTestIsolationError, UsageError } from "../../core/errors";
import { findGitRepoRoot, isGitBackedStash } from "../../core/git-path-safety";
import { type PullOutcome, runGit } from "../../core/git-run";
import { getCacheDir } from "../../core/paths";
import { parseGitRepoUrl } from "../git-url";
import { gitBundleCheckout } from "./entry-content";
import { pullTargetOf } from "./git-checkout";
import { assertFollowedBranch, type PullTarget, publishBundle } from "./git-pull";
import { commitBundle } from "./git-stash";

/** The git repository akm commits to and publishes for one bundle (or for a directory a caller holds), and what config lets it do there. */
export interface GitTarget {
  /** The repository's top level. */
  repoDir: string;
  /**
   * The bundle's directory when it can sit below the repository's top: a commit then takes only the changes inside it.
   * Absent: the whole repository.
   */
  contentRoot?: string;
  /** The bundle the caller named, whose name messages carry. */
  name?: string;
  /** The bundle whose checkout this is: the named one, else the configured git bundle at `repoDir`. Its locator's `#ref` is the branch to follow and its credential reaches the remote. */
  owner?: SourceConfigEntry;
}

export interface SyncBundleResult {
  committed: boolean;
  pushed: boolean;
  publication?: ReturnType<typeof publishBundle>["publication"];
  skipped: boolean;
  reason?: string;
  output: string;
  /** Exact commit created by this invocation. */
  commit?: string;
  /** Paths left out of the commit because a person staged only part of their change; their index and file are untouched. */
  partiallyStaged?: string[];
  /** What the pull before the push did, when there was one. */
  outcome?: PullOutcome;
}

/** How a result's `reason` starts when the sync committed but could not push: `akm sync` then fails. */
const NOT_PUSHED = "not pushed: ";

/**
 * The target of a configured bundle: a filesystem bundle's directory, or a git bundle's checkout, whose repository can
 * hold it below its top level (a legacy lock row's install root).
 */
export function gitTargetOf(bundle: SourceConfigEntry): GitTarget {
  const contentRoot = bundle.type === "filesystem" ? bundle.path : gitBundleCheckout(bundle)?.repoDir;
  const repoDir = findGitRepoRoot(contentRoot ?? "", getCacheDir());
  if (!repoDir) throw new UsageError(`Bundle "${bundle.name}" is not a checkout at ${contentRoot}`);
  return { repoDir, contentRoot, name: bundle.name, owner: bundle };
}

/**
 * The target of a repository a caller already holds (akm's own writes, improve's sync), whichever bundle it belongs to.
 * The owner is looked up only when the directory is a git repository, and a bundle whose locator cannot be read owns
 * nothing here.
 */
export function gitTargetAt(repoDir: string): GitTarget {
  const top = path.resolve(repoDir);
  const owns = (entry: SourceConfigEntry): boolean => {
    try {
      return findGitRepoRoot(gitBundleCheckout(entry)?.repoDir ?? "", getCacheDir()) === top;
    } catch (error) {
      rethrowIfTestIsolationError(error);
      return false;
    }
  };
  const owner = isGitBackedStash(repoDir)
    ? getSources(loadConfig()).find((entry) => entry.type === "git" && entry.enabled !== false && owns(entry))
    : undefined;
  return { repoDir, owner };
}

/** The environment git reaches the remote with when the target is to be published, a refusal when it cannot be, or nothing when nothing is published. */
function publicationFor(
  target: GitTarget,
  writable: boolean,
  push: boolean,
): { target: PullTarget } | { blocked: string } | undefined {
  // `--no-push`, a read-only bundle and a bundle without an origin never touch the network.
  if (!push || !writable || !hasOrigin(target.repoDir)) return undefined;
  // The configured credential reaches fetch and push through the child environment only. One that cannot be
  // resolved only skips the network step: the local commit still happens.
  try {
    return { target: pullTargetOf(target.repoDir, true, target.owner, { name: target.name }) };
  } catch (error) {
    return { blocked: `${NOT_PUSHED}${error instanceof Error ? error.message : "credential could not be resolved"}` };
  }
}

/** Whether the repository has `origin`, the one remote akm pulls from and pushes to. */
function hasOrigin(repoDir: string): boolean {
  const remoteResult = runGit(["-C", repoDir, "remote"]);
  if (remoteResult.status !== 0) {
    throw new Error(`git remote failed: ${remoteResult.stderr?.trim() || "unknown error"}`);
  }
  return remoteResult.stdout.split("\n").some((name) => name.trim() === "origin");
}

/**
 * Commit a target's changes and publish them: `akm sync`. Not a git repository: skipped. Otherwise the commit is
 * {@link commitBundle}'s, and a writable target with an origin is then published with {@link publishBundle} (a pull
 * that cannot be made keeps the commit and skips the push, and `reason` says why). `options.push: false` never
 * publishes.
 */
export function syncBundle(
  target: GitTarget,
  options: { message?: string; paths?: string[]; body?: string[]; push?: boolean; writable?: boolean } = {},
): SyncBundleResult {
  const { repoDir, owner } = target;
  if (!isGitBackedStash(repoDir)) {
    return { committed: false, pushed: false, skipped: true, reason: "not a git repository", output: "" };
  }
  // A checkout on the wrong branch is refused before the credential is read.
  if (owner?.type === "git")
    assertFollowedBranch({ name: owner.name ?? "", repoDir, ref: parseGitRepoUrl(owner.url ?? "").ref });
  const publication = publicationFor(target, options.writable === true, options.push !== false);
  const { commit, partiallyStaged, output } = commitBundle(target, options);
  const result: SyncBundleResult = {
    committed: commit !== null,
    pushed: false,
    skipped: false,
    output,
    ...(commit ? { commit } : {}),
    ...(publication && "blocked" in publication
      ? { reason: publication.blocked, publication: "blocked" as const }
      : {}),
    ...(partiallyStaged.length > 0 ? { partiallyStaged } : {}),
  };
  if (!publication || "blocked" in publication) return result;
  return { ...result, ...publishBundle(publication.target) };
}
