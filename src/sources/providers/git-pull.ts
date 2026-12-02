// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { ConfigError, TransientError } from "../../core/errors";
import { operationInProgress } from "../../core/git-path-safety";
import { integrateFetchedUpstream, isAncestor, readOptionalHead, runGit } from "../../core/git-run";
import { withAssetMutationLeaseSync } from "../../core/index-writer-lock";
import { listShown, localWorkError } from "./git-install";

/** A git bundle's checkout to pull, and what its config says about it. */
export interface PullTarget {
  /** The bundle's name, for messages: `Git bundle "<name>" (<repoDir>)`. */
  name: string;
  /** The checkout's top level. */
  repoDir: string;
  writable: boolean;
  /** A path bundle: its repository is the person's, so one with no origin is skipped, not a failure. */
  path?: boolean;
  /** The branch the bundle's locator names. */
  ref?: string;
  /** The environment git reaches the remote with: the bundle's credential. */
  env?: NodeJS.ProcessEnv;
  /** Directories below `repoDir` the bundle reads its content from, which the upstream must still have. */
  contentRoots?: readonly string[];
}

const FETCH_TIMEOUT_MS = 120_000;

/**
 * Bring a git bundle's checkout up to date in place: the one way akm pulls (`akm bundle update`, a re-add, the index's
 * refresh of a writable mirror). It fetches outside the asset-mutation lease and writes the checkout under it.
 *
 * - A person's merge, rebase, cherry-pick, revert or bisect is never touched, and a detached HEAD is refused.
 * - It fetches one branch from origin into `refs/remotes/origin/<branch>` and integrates that into the branch HEAD is
 *   on: the branch the locator names, else origin's default branch; for a path bundle, its own branch. Neither origin's
 *   nor the branch's config is read or written. A path bundle with no origin is skipped, and the reason returned; a git
 *   bundle with none, or a branch origin does not have, fails.
 * - Integration ({@link integrateFetchedUpstream}): fast-forward or merge. A read-only checkout is only fast-forwarded.
 *   A dirty tracked file already holding exactly what the upstream brings is staged first, so git takes it as merged;
 *   any other local change in the way refuses.
 */
export function pullBundle(target: PullTarget): string | undefined {
  const { repoDir } = target;
  const subject = `Git bundle "${target.name}" (${repoDir})`;
  const head = readOptionalHead(repoDir);
  if (!head) throw new ConfigError(`${subject} has no commit to pull onto.`);
  const operation = operationInProgress(repoDir);
  if (operation) throw localWorkError(`${subject}: ${operation}`);
  const current = currentBranch(repoDir);
  if (!current) throw localWorkError(`${subject}: HEAD is detached; check out a branch, then update again`);
  if (!runGit(["-C", repoDir, "remote"]).stdout.split("\n").includes("origin")) {
    if (target.path) return "local-only";
    throw new ConfigError(`${subject}: local-only; nothing to pull from.`);
  }
  const branch = (!target.path && configuredBranch(repoDir, target.ref)) || current;
  const tracking = `refs/remotes/origin/${branch}`;
  const fetch = runGit(["-C", repoDir, "fetch", "origin", `+refs/heads/${branch}:${tracking}`], {
    timeout: FETCH_TIMEOUT_MS,
    env: target.env,
  });
  const why = fetch.stderr?.trim() ?? "";
  if (fetch.status !== 0 && !why.includes("couldn't find remote ref")) {
    throw new TransientError(
      `${subject}: could not fetch origin; nothing pulled. ${why}`.trim(),
      "GIT_REMOTE_UNREACHABLE",
    );
  }
  const upstream = fetch.status === 0 ? readOptionalHead(repoDir, tracking) : undefined;
  if (!upstream) throw new ConfigError(`${subject}: ${branch} is not on origin; nothing pulled.`);
  assertContentRootsKept(target, subject, upstream);
  if (isAncestor(repoDir, upstream, head)) return undefined;
  if (!target.writable && !isAncestor(repoDir, head, upstream)) {
    const own = runGit(["-C", repoDir, "log", "--oneline", `${upstream}..${head}`])
      .stdout.trim()
      .split("\n");
    throw localWorkError(
      `${subject}: ${current} has commits its upstream does not (${listShown(own)}), and a read-only bundle is only fast-forwarded`,
    );
  }
  withAssetMutationLeaseSync("source-update", () => {
    stageAlreadyUpstream(repoDir, subject, upstream);
    const result = integrateFetchedUpstream(repoDir, "origin", head, upstream);
    if ("blocked" in result) throw localWorkError(`${subject}: ${result.blocked}.`);
  });
  return undefined;
}

/** The branch HEAD is on; undefined when HEAD is detached. */
export function currentBranch(repoDir: string): string | undefined {
  const ref = runGit(["-C", repoDir, "symbolic-ref", "--quiet", "--short", "HEAD"]);
  return ref.status === 0 && ref.stdout.trim() ? ref.stdout.trim() : undefined;
}

/** The remote and remote branch `branch` tracks (`branch.<name>.remote` and `.merge`); undefined when it tracks none. */
export function branchUpstream(repoDir: string, branch: string): { remote: string; mergeRef: string } | undefined {
  const remote = runGit(["-C", repoDir, "config", "--get", `branch.${branch}.remote`]);
  const merge = runGit(["-C", repoDir, "config", "--get", `branch.${branch}.merge`]);
  if (remote.status !== 0 || merge.status !== 0) return undefined;
  return { remote: remote.stdout.trim(), mergeRef: merge.stdout.trim() };
}

/** The branch the locator names, else origin's default branch (`origin/HEAD`); undefined when neither is known. */
function configuredBranch(repoDir: string, ref: string | undefined): string | undefined {
  if (ref) return ref.replace(/^refs\/heads\//, "");
  const originHead = runGit(["-C", repoDir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return originHead.status === 0 ? originHead.stdout.trim().replace(/^origin\//, "") || undefined : undefined;
}

/**
 * Stage each dirty tracked path that already holds, in bytes and mode, what `upstream` brings: git's fast-forward or
 * merge then takes it as done. The working tree is not touched, so a step that fails after this reverts nothing. A path
 * whose index holds a third version (staged in part) is left alone.
 */
function stageAlreadyUpstream(repoDir: string, subject: string, upstream: string): void {
  const incoming = new Set(namesOf(repoDir, ["diff", "--name-only", "-z", "HEAD", upstream]));
  const dirty = namesOf(repoDir, ["diff", "--name-only", "-z", "HEAD"]).filter((file) => incoming.has(file));
  if (dirty.length === 0) return;
  const differs = new Set(namesOf(repoDir, ["diff", "--name-only", "-z", upstream]));
  const stagedOffHead = new Set(namesOf(repoDir, ["diff", "--cached", "--name-only", "-z", "HEAD"]));
  const stagedOffUpstream = new Set(namesOf(repoDir, ["diff", "--cached", "--name-only", "-z", upstream]));
  const same = dirty.filter((file) => !differs.has(file) && !(stagedOffHead.has(file) && stagedOffUpstream.has(file)));
  if (same.length === 0) return;
  const add = runGit(["-C", repoDir, "add", "--pathspec-from-file=-", "--pathspec-file-nul"], {
    input: `${same.join("\0")}\0`,
  });
  if (add.status !== 0) throw localWorkError(`${subject}: could not stage ${same.join(", ")} (${add.stderr.trim()})`);
}

/** Refuse an upstream that no longer has a directory the bundle reads its content from. */
function assertContentRootsKept(target: PullTarget, subject: string, upstream: string): void {
  for (const root of target.contentRoots ?? []) {
    const relative = path.relative(target.repoDir, root).replaceAll(path.sep, "/");
    if (!relative) continue;
    const tree = runGit(["-C", target.repoDir, "ls-tree", "-d", "-z", "--name-only", upstream, "--", relative]);
    if (tree.status !== 0 || !tree.stdout.split("\0").includes(relative)) {
      throw new ConfigError(`${subject}: the upstream removes the configured content root ${root}; nothing pulled.`);
    }
  }
}

function namesOf(repoDir: string, args: string[]): string[] {
  const run = runGit(["-C", repoDir, ...args]);
  if (run.status !== 0) throw new ConfigError(`git ${args.join(" ")} failed in ${repoDir}: ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}
