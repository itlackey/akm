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
  fastForwardOnly?: boolean;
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
  readonly rejected: boolean;

  constructor(message: string, commit: string, rejected = false) {
    super(message);
    this.name = "GitStashPushError";
    this.commit = commit;
    this.rejected = rejected;
  }
}

/** What {@link pullBundle} did, including a path bundle with nothing to follow. */
export type PullResult = { skipped: string } | { outcome: PullOutcome };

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
export function pullBundle(target: PullTarget): PullResult {
  const fetched = fetchBundle(target);
  if ("skipped" in fetched) return fetched;
  return integrateBundle(target, fetched);
}

function integrateBundle(
  target: PullTarget,
  fetched: Exclude<ReturnType<typeof fetchBundle>, { skipped: string }>,
): { outcome: PullOutcome } {
  const { repoDir } = target;
  const { head, branch, upstream, subject } = fetched;
  if (isAncestor(repoDir, upstream, head)) return { outcome: "unchanged" };
  if ((!target.writable || target.fastForwardOnly) && !isAncestor(repoDir, head, upstream)) {
    if (target.writable) throw localWorkError(`${subject}: ${branch} diverged from origin/${branch}; use pull --merge`);
    const own = runGit(["-C", repoDir, "log", "--oneline", `${upstream}..${head}`])
      .stdout.trim()
      .split("\n");
    throw localWorkError(
      `${subject}: ${branch} has commits its upstream does not (${listShown(own)}), and a read-only bundle is only fast-forwarded`,
    );
  }
  return withAssetMutationLeaseSync("source-update", () => {
    // Fetch and waiting for the lease both leave time for a different writer.
    const current = checkedBranch(target);
    if (current.branch !== branch || current.head !== head)
      throw localWorkError(`${subject}: checkout changed during fetch; retry`);
    const staged = stageAlreadyUpstream(repoDir, subject, upstream);
    const result = integrateFetchedUpstream(repoDir, "origin", head, upstream);
    if ("blocked" in result) {
      if (staged.length) {
        const undo = stagePaths(repoDir, ["restore", "--staged", "--source", head], staged);
        if (undo.status !== 0)
          throw localWorkError(`${subject}: ${result.blocked}; restoring staging failed: ${undo.stderr.trim()}`);
      }
      throw localWorkError(`${subject}: ${result.blocked}.`);
    }
    return result;
  });
}

function checkedBranch(target: PullTarget) {
  const { repoDir } = target;
  const subject = `Git bundle "${target.name}" (${repoDir})`;
  const head = readOptionalHead(repoDir);
  if (!head) throw new ConfigError(`${subject} has no commit.`);
  const operation = operationInProgress(repoDir);
  if (operation) throw localWorkError(`${subject}: ${operation}`);
  const branch = currentBranch(repoDir);
  if (!branch) throw localWorkError(`${subject}: HEAD is detached; check out a branch, then update again`);
  assertFollowedBranch(target);
  return { subject, head, branch };
}

/** Fetch just the followed branch, leaving the checkout and its index alone. */
export function fetchBundle(target: PullTarget) {
  const { repoDir } = target;
  const { subject, head, branch } = checkedBranch(target);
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
  return { subject, head, branch, upstream };
}

/** Preserve the local commit on failure. Report incoming changes even if the push fails so sync can reindex. */
export function publishBundle(target: PullTarget) {
  let outcome: PullOutcome | undefined;
  try {
    const fetched = fetchBundle(target);
    if ("skipped" in fetched) return { publication: "blocked", reason: `not pushed: ${fetched.skipped}` } as const;
    outcome = integrateBundle(target, fetched).outcome;
    const { branch, head } = checkedBranch(target);
    // Only publish the original tip or the merge of the two checked commits. A
    // post-merge hook or a concurrent writer can already have made another commit.
    const expected =
      outcome === "merged"
        ? runGit(["-C", target.repoDir, "log", "-1", "--format=%P", head]).stdout.trim() ===
          `${fetched.head} ${fetched.upstream}`
        : head === (outcome === "unchanged" ? fetched.head : fetched.upstream);
    if (branch !== fetched.branch || !expected)
      throw localWorkError(`${fetched.subject}: checkout changed during fetch; retry`);
    if (head === fetched.upstream) {
      return {
        outcome,
        publication: "up-to-date",
        ...(outcome === "fast-forwarded" ? { output: "fast-forwarded to upstream" } : {}),
      } as const;
    }
    const result = pushCommit(target, head, branch);
    return { outcome, ...result, publication: result.pushed ? "pushed" : "up-to-date" } as const;
  } catch (error) {
    const reason = `not pushed: ${error instanceof Error ? error.message : String(error)}`;
    if (error instanceof GitStashPushError)
      return { reason, outcome, publication: error.rejected ? "rejected" : "push-failed" } as const;
    const fetchFailed = error instanceof TransientError && error.code === "GIT_REMOTE_UNREACHABLE";
    return { reason, outcome, publication: fetchFailed ? "fetch-failed" : "integration-failed" } as const;
  }
}

/** Push the checked tip even if the cached origin branch looks current. */
export function pushBundle(target: PullTarget) {
  const { branch, head } = checkedBranch(target);
  return pushCommit(target, head, branch);
}

function pushCommit(target: PullTarget, head: string, branch: string) {
  if (!target.writable) throw localWorkError(`Git bundle "${target.name}" is read-only`);
  const { repoDir } = target;
  if (runGit(["-C", repoDir, "remote", "get-url", "--push", "origin"]).status !== 0)
    throw new ConfigError(`Git bundle "${target.name}" has no origin to push to.`);
  const push = runGit(
    ["-C", repoDir, "push", "--porcelain", "--no-follow-tags", "origin", `${head}:refs/heads/${branch}`],
    {
      timeout: GIT_PUSH_TIMEOUT_MS,
      env: target.env,
    },
  );
  if (push.status !== 0) {
    const rejected = push.stdout?.split("\n").find((line) => line.startsWith("!\t"));
    const reason = rejected?.split("\t")[2] || push.stderr?.trim() || "unknown error";
    throw new GitStashPushError(`git push failed: ${reason}`, head, Boolean(rejected));
  }
  // Porcelain also contains the remote URL, which may carry credentials.
  const pushed = !/^=\t/m.test(push.stdout);
  return { pushed, output: pushed ? `pushed ${head.slice(0, 7)}` : "already up to date" };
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
 * merge then takes it as done. Return only the paths staged here, so a refusal can unstage
 * them without touching existing staged or partially staged work.
 */
function stageAlreadyUpstream(repoDir: string, subject: string, upstream: string): string[] {
  const incoming = new Set(namesOf(repoDir, ["diff", "--name-only", "--no-renames", "-z", "HEAD", upstream]));
  refuseIgnoredCollisions(repoDir, subject, incoming);
  const dirty = namesOf(repoDir, ["diff", "--name-only", "-z", "HEAD"]).filter((file) => incoming.has(file));
  if (dirty.length === 0) return [];
  const differs = new Set(namesOf(repoDir, ["diff", "--name-only", "-z", upstream]));
  const stagedOffHead = new Set(namesOf(repoDir, ["diff", "--cached", "--name-only", "-z", "HEAD"]));
  const same = dirty.filter((file) => !differs.has(file) && !stagedOffHead.has(file));
  if (same.length === 0) return [];
  const add = stagePaths(repoDir, ["add"], same);
  if (add.status !== 0) throw localWorkError(`${subject}: could not stage ${same.join(", ")} (${add.stderr.trim()})`);
  return same;
}

function stagePaths(repoDir: string, args: string[], paths: string[]) {
  return runGit(["-C", repoDir, "--literal-pathspecs", ...args, "--pathspec-from-file=-", "--pathspec-file-nul"], {
    input: `${paths.join("\0")}\0`,
  });
}

// Git's true merge can overwrite ignored files even with --no-overwrite-ignore.
// Check file vs directory collisions in both directions as well as exact paths.
function refuseIgnoredCollisions(repoDir: string, subject: string, incoming: Set<string>) {
  const ignored = namesOf(repoDir, ["ls-files", "--others", "--ignored", "--exclude-standard", "-z"]);
  if (!ignored.length) return;
  const directories = new Set<string>();
  for (const file of incoming) {
    for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1)) directories.add(file.slice(0, i));
  }
  const collisions = ignored.filter((file) => {
    if (incoming.has(file) || directories.has(file)) return true;
    for (let i = file.indexOf("/"); i !== -1; i = file.indexOf("/", i + 1)) {
      if (incoming.has(file.slice(0, i))) return true;
    }
    return false;
  });
  if (collisions.length)
    throw localWorkError(`${subject}: ignored files would be overwritten: ${listShown(collisions)}`);
}

function namesOf(repoDir: string, args: string[]): string[] {
  const run = runGit(["-C", repoDir, ...args]);
  if (run.status !== 0) throw new ConfigError(`git ${args.join(" ")} failed in ${repoDir}: ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}
