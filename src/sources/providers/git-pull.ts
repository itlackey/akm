// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ConfigError, TransientError } from "../../core/errors";
import { operationInProgress } from "../../core/git-path-safety";
import { integrateFetchedUpstream, isAncestor, type PullOutcome, readOptionalHead, runGit } from "../../core/git-run";
import { withAssetMutationLeaseSync } from "../../core/index-writer-lock";
import { listShown, localWorkError } from "./git-install";

/** A git bundle's checkout to pull, and what its config says about it. */
export interface PullTarget {
  /** The bundle's name, for messages: `Git bundle "<name>" (<repoDir>)`. */
  name: string;
  /** The checkout's top level. */
  repoDir: string;
  writable: boolean;
  /**
   * A path bundle: its repository is the person's, so it follows whatever branch is checked out, and one with no branch
   * on origin to follow is skipped, not a failure.
   */
  path?: boolean;
  /** A git bundle's locator `#ref`: the branch its checkout follows. Without one, origin's default branch. */
  ref?: string | null;
  /** The environment git reaches the remote with: the bundle's credential. */
  env?: NodeJS.ProcessEnv;
}

export class GitStashPushError extends Error {
  readonly commit: string;
  /** False when the push was of commits made earlier (nothing was committed by this call). */
  readonly committedNow: boolean;

  constructor(message: string, commit: string, committedNow = true) {
    super(message);
    this.name = "GitStashPushError";
    this.commit = commit;
    this.committedNow = committedNow;
  }
}

/** What {@link pullBundle} or {@link publishBundle} did: skipped (a path bundle with nothing to follow), or pulled and maybe pushed. */
export type PullResult = { skipped: string } | { outcome: PullOutcome; pushed?: boolean; output?: string };

const FETCH_TIMEOUT_MS = 120_000;
const GIT_PUSH_TIMEOUT_MS = 120_000;

/**
 * Bring a git bundle's checkout up to date in place: the one way akm pulls (`akm bundle update`, a re-add). It fetches outside the asset-mutation lease and writes the checkout under it.
 *
 * - A person's merge, rebase, cherry-pick, revert or bisect is never touched, and a detached HEAD is refused.
 * - A git bundle's checkout on another branch than the one it follows is refused ({@link assertFollowedBranch}).
 * - It fetches the branch HEAD is on from origin into `refs/remotes/origin/<branch>` and integrates that; neither
 *   origin's nor the branch's config is read or written. No origin, or a branch origin does not have, fails a git
 *   bundle; a path bundle is skipped, and the reason returned.
 * - Integration ({@link integrateFetchedUpstream}): fast-forward or merge. A read-only checkout is only fast-forwarded.
 *   A dirty tracked file already holding exactly what the upstream brings is staged first, so git takes it as merged;
 *   any other local change in the way refuses.
 */
export function pullBundle(target: PullTarget): { skipped: string } | { outcome: PullOutcome } {
  const { repoDir } = target;
  const subject = `Git bundle "${target.name}" (${repoDir})`;
  const head = readOptionalHead(repoDir);
  if (!head) throw new ConfigError(`${subject} has no commit to pull onto.`);
  const operation = operationInProgress(repoDir);
  if (operation) throw localWorkError(`${subject}: ${operation}`);
  const branch = currentBranch(repoDir);
  if (!branch) throw localWorkError(`${subject}: HEAD is detached; check out a branch, then update again`);
  assertFollowedBranch(target);
  const notFollowed = (reason: string, error: Error) => {
    if (target.path) return { skipped: reason };
    throw error;
  };
  if (!runGit(["-C", repoDir, "remote"]).stdout.split("\n").includes("origin")) {
    return notFollowed("local-only", new ConfigError(`${subject}: local-only; nothing to pull from.`));
  }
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
  if (!upstream) {
    const error = new ConfigError(`${subject}: ${branch} is not on origin; nothing pulled.`);
    return notFollowed(`${branch} is not on origin`, error);
  }
  if (isAncestor(repoDir, upstream, head)) return { outcome: "unchanged" };
  if (!target.writable && !isAncestor(repoDir, head, upstream)) {
    const own = runGit(["-C", repoDir, "log", "--oneline", `${upstream}..${head}`])
      .stdout.trim()
      .split("\n");
    throw localWorkError(
      `${subject}: ${branch} has commits its upstream does not (${listShown(own)}), and a read-only bundle is only fast-forwarded`,
    );
  }
  return withAssetMutationLeaseSync("source-update", () => {
    stageAlreadyUpstream(repoDir, subject, upstream);
    const result = integrateFetchedUpstream(repoDir, "origin", head, upstream);
    if ("blocked" in result) throw localWorkError(`${subject}: ${result.blocked}.`);
    return result;
  });
}

/**
 * Publish a writable checkout: pull it ({@link pullBundle}), then push the commit HEAD is on to the same branch on
 * origin when origin does not have it yet. The push is never forced: git refuses it when the remote has moved since, so
 * published commits are never rewritten. Throws when the pull fails, and {@link GitStashPushError} when git refuses the
 * push.
 */
export function publishBundle(target: PullTarget): PullResult {
  const { repoDir } = target;
  const pulled = pullBundle(target);
  if ("skipped" in pulled) return pulled;
  // The head is read once: the push publishes the commit whose ancestry was checked, never a later HEAD.
  const head = readOptionalHead(repoDir) as string;
  const branch = currentBranch(repoDir) as string;
  const upstream = readOptionalHead(repoDir, `refs/remotes/origin/${branch}`);
  // At origin's branch there is nothing to push; a HEAD that moved there was fast-forwarded.
  if (head === upstream) {
    return {
      ...pulled,
      pushed: false,
      ...(pulled.outcome === "fast-forwarded" ? { output: "fast-forwarded to upstream" } : {}),
    };
  }
  const push = runGit(["-C", repoDir, "push", "origin", `${head}:refs/heads/${branch}`], {
    timeout: GIT_PUSH_TIMEOUT_MS,
    env: target.env,
  });
  if (push.status !== 0) {
    throw new GitStashPushError(`git push failed: ${push.stderr?.trim() || "unknown error"}`, head, false);
  }
  return {
    ...pulled,
    pushed: true,
    output: push.stdout.trim() || `pushed ${upstream?.slice(0, 7)}..${head.slice(0, 7)}`,
  };
}

/** The branch HEAD is on; undefined when HEAD is detached. */
export function currentBranch(repoDir: string): string | undefined {
  const ref = runGit(["-C", repoDir, "symbolic-ref", "--quiet", "--short", "HEAD"]);
  return ref.status === 0 && ref.stdout.trim() ? ref.stdout.trim() : undefined;
}

/**
 * The branch a git bundle's checkout follows: its locator's `#ref`, else origin's default branch as the clone recorded
 * it. Undefined when neither is known, and for a path bundle, whose repository is the person's.
 */
export function followedBranch(target: Pick<PullTarget, "repoDir" | "path" | "ref">): string | undefined {
  if (target.path) return undefined;
  if (target.ref) return target.ref;
  const head = runGit(["-C", target.repoDir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return head.status === 0 ? head.stdout.trim().replace(/^origin\//, "") || undefined : undefined;
}

/**
 * Refuse a git bundle's checkout that is on another branch than the one it follows ({@link followedBranch}): someone
 * used akm's checkout as a working repository, and pulling, committing or pushing there would carry their branch as the
 * bundle. akm does not switch it back, since that would move their files.
 */
export function assertFollowedBranch(target: Pick<PullTarget, "name" | "repoDir" | "path" | "ref">): void {
  const branch = currentBranch(target.repoDir);
  const follows = followedBranch(target);
  if (!branch || !follows || branch === follows) return;
  throw localWorkError(
    `Git bundle "${target.name}" (${target.repoDir}) is on branch ${branch}; the bundle follows ${follows}. ` +
      `This directory is akm's checkout, not a working repository: edit files here and run \`akm sync ${target.name}\`, ` +
      `and do branch work in your own clone. To recover, push or move the commits on ${branch}, then run ` +
      `\`git -C ${target.repoDir} checkout ${follows}\``,
  );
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

function namesOf(repoDir: string, args: string[]): string[] {
  const run = runGit(["-C", repoDir, ...args]);
  if (run.status !== 0) throw new ConfigError(`git ${args.join(" ")} failed in ${repoDir}: ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}
