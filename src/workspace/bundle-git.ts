// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { akmUpdate } from "../commands/sources/installed-stashes";
import { resolveBundleTarget } from "../commands/sources/source-manage";
import { getSources, loadConfig } from "../core/config/config";
import { NotFoundError, UsageError } from "../core/errors";
import { findGitRepoRoot, isGitBackedStash, listGitChangedPaths } from "../core/git-path-safety";
import { getCacheDir } from "../core/paths";
import { resolveWritable } from "../core/write-source";
import { gitBundleCheckout } from "../sources/providers/entry-content";
import { pullTargetOf } from "../sources/providers/git-checkout";
import { publishesCommits } from "../sources/providers/git-policy";
import { fetchBundle, GitStashPushError, pushBundle } from "../sources/providers/git-pull";
import { readBundleGitStatus, readUncommittedFiles } from "../sources/providers/git-read";

function selectedBundle(selector?: string) {
  const config = loadConfig();
  const key = selector === undefined ? config.defaultBundle : resolveBundleTarget(config, selector);
  const source = getSources(config).find((entry) => entry.name === key);
  if (!source)
    throw new NotFoundError(
      selector === undefined ? "No default bundle configured." : `Unknown bundle "${selector}".`,
      "SOURCE_NOT_FOUND",
    );
  if (source.enabled === false) throw new UsageError(`Bundle "${source.name}" is disabled.`);
  return source;
}

function checkout(selector?: string) {
  const source = selectedBundle(selector);
  const { name, type } = source;
  const root = type === "git" ? gitBundleCheckout(source)?.repoDir : type === "filesystem" ? source.path : undefined;
  const repoDir =
    root && (type === "filesystem" ? isGitBackedStash(root) && root : findGitRepoRoot(root, getCacheDir()));
  if (!repoDir) throw new UsageError(`Bundle "${name}" has no Git checkout.`);
  const writable = resolveWritable(source);
  return {
    target: { name, repoDir, contentRoot: root, writable },
    remote: () => pullTargetOf(repoDir, writable, source),
  };
}

export async function status(input: { bundle?: string; fetch?: boolean } = {}) {
  const { target, remote } = checkout(input.bundle);
  if (input.fetch) {
    const result = fetchBundle(remote());
    if ("skipped" in result) throw new UsageError(`Cannot fetch "${target.name}": ${result.skipped}.`);
  }
  const git = await readBundleGitStatus(target.repoDir);
  if (!git) throw new UsageError(`Cannot read Git checkout for "${target.name}".`);
  return {
    name: target.name,
    path: target.repoDir,
    ...git,
    ...readUncommittedFiles(target),
    // Whether `commit` also pushes what it records.
    publishes: publishesCommits(target.repoDir, target.writable),
    changes: listGitChangedPaths(target.repoDir),
  };
}

export async function pull(input: { bundle?: string; merge?: boolean } = {}) {
  return akmUpdate({ target: selectedBundle(input.bundle).name, pull: input.merge ? "merge" : "ff-only" });
}

export async function push(input: { bundle?: string } = {}) {
  const { target, remote } = checkout(input.bundle);
  if (!target.writable) throw new UsageError(`Bundle "${target.name}" is read-only.`);
  try {
    const result = pushBundle(remote());
    return { name: target.name, ...result, publication: result.pushed ? "pushed" : "up-to-date" } as const;
  } catch (error) {
    if (!(error instanceof GitStashPushError)) throw error;
    return {
      name: target.name,
      pushed: false,
      publication: error.rejected ? "rejected" : "push-failed",
      reason: error.message,
      commit: error.commit,
    } as const;
  }
}
