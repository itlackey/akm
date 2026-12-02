// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { UsageError } from "../../core/errors";
import { operationInProgress } from "../../core/git-path-safety";
import {
  type DisplacedFile,
  integrateFetchedUpstream,
  isAncestor,
  moveIgnoredFilesAside,
  runGit,
  warnDisplaced,
} from "../../core/git-run";
import { withAssetMutationLeaseSync } from "../../core/index-writer-lock";
import { assertNoLocalWork, isCommitSha, localWorkError } from "./git-install";

/** A git bundle's checkout to pull, and what its config says about it. */
export interface PullTarget {
  /** The bundle's name, for messages: `Git bundle "<name>" (<repoDir>)`. */
  name: string;
  /** The checkout's top level. */
  repoDir: string;
  writable: boolean;
  /** A path bundle: its repository is the person's, so one with no remote or upstream is skipped, not a failure. */
  path?: boolean;
  /** The branch, tag or commit the bundle's locator names. A tag or a full commit hash pins the bundle. */
  ref?: string;
  /** The environment git reaches the remote with: the bundle's credential. */
  env?: NodeJS.ProcessEnv;
  /** Directories below `repoDir` the bundle reads its content from, which the upstream must still have. */
  contentRoots?: readonly string[];
}

/** What a pull did: `outcome` says it, or why a path bundle was `skipped`. */
export interface Pulled {
  outcome: string;
  /** Ignored local files that were in the way, as {@link moveIgnoredFilesAside} moved or deleted them. */
  displaced?: DisplacedFile[];
  skipped?: true;
}

const FETCH_TIMEOUT_MS = 120_000;

/**
 * Bring a git bundle's checkout up to date in place: the one way akm pulls (`akm bundle update`, a re-add, the index's
 * refresh of a writable mirror). It fetches outside the asset-mutation lease and writes the checkout under it.
 *
 * - Pinned to a tag or commit: at the pin, or (writable) with the pin in its history, it is done with no fetch. A
 *   read-only checkout moves to the pin once nothing of the person's would be lost; a writable one without it refuses.
 * - A person's merge, rebase, cherry-pick, revert or bisect is never touched, and neither is a checkout on another
 *   branch than the configured one. A detached HEAD at the branch's tip is put back on the branch; a read-only one
 *   elsewhere is switched to the branch once nothing would be lost.
 * - No remote or no upstream: a path bundle is skipped, a git bundle fails. So does a tracking ref missing after fetch.
 * - Integration ({@link integrateFetchedUpstream}): fast-forward, merge, or the branch's own commits rebased onto a
 *   rewritten upstream. A read-only checkout is only fast-forwarded. A dirty tracked file already holding exactly what
 *   the upstream brings is staged first, so git takes it as merged; any other local change in the way refuses.
 */
export function pullBundle(target: PullTarget): Pulled {
  const { repoDir } = target;
  const subject = `Git bundle "${target.name}" (${repoDir})`;
  const head = revParse(repoDir, "HEAD");
  if (!head) throw new UsageError(`${subject} has no commit to pull onto.`);
  const pin = pinOf(repoDir, target.ref);
  if (pin) return pullPinned(target, subject, head, pin);
  const operation = operationInProgress(repoDir);
  if (operation) throw localWorkError(`${subject}: ${operation}`);

  const current = currentBranch(repoDir);
  const branch = configuredBranch(repoDir, target.ref) ?? current;
  if (!branch) throw localWorkError(`${subject}: HEAD is detached and no branch is configured to put it back on`);
  if (current && current !== branch) {
    throw localWorkError(`${subject} is checked out on ${current}, not its configured branch ${branch}`);
  }
  const tracking = branchUpstream(repoDir, branch);
  if (!tracking) {
    const why = runGit(["-C", repoDir, "remote"]).stdout.trim() ? `branch ${branch} has no upstream` : "local-only";
    if (target.path) return { outcome: why, skipped: true };
    throw new UsageError(`${subject}: ${why}; nothing to pull from.`);
  }
  const reattach = current ? undefined : reattachment(target, subject, branch, head);
  fetchOrThrow(target, subject, [tracking.remote]);
  const upstream = revParse(repoDir, `${branch}@{upstream}`);
  if (!upstream) {
    throw new UsageError(
      `${subject}: ${tracking.mergeRef} is not on ${tracking.remote} after the fetch; nothing pulled.`,
    );
  }
  assertContentRootsKept(target, subject, upstream);
  const from = reattach?.head ?? head;
  const behind = !isAncestor(repoDir, upstream, from);
  // A read-only bundle is only fast-forwarded: commits of its own refuse, named.
  if (behind && !target.writable && !isAncestor(repoDir, from, upstream) && forkPoint(repoDir, branch, from) !== from) {
    assertNoLocalWork(repoDir, subject);
  }
  if (!behind && !reattach) return { outcome: "up to date" };
  return withAssetMutationLeaseSync("source-update", () => {
    const reattached = reattach?.run();
    if (!behind) return { outcome: reattached ?? "up to date" };
    stageAlreadyUpstream(repoDir, subject, upstream);
    const result = integrateFetchedUpstream(repoDir, tracking.remote, from, upstream);
    if ("blocked" in result) throw localWorkError(`${subject}: ${result.blocked}.`);
    return { outcome: result.integrated ?? "up to date", displaced: result.displaced };
  });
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

/** How a detached HEAD is put back on `branch`, and the commit HEAD is then at. Refuses when that could lose work. */
function reattachment(
  target: PullTarget,
  subject: string,
  branch: string,
  head: string,
): { head: string; run(): string } {
  const { repoDir } = target;
  const tip = revParse(repoDir, `refs/heads/${branch}`);
  if (tip === head) {
    const args = ["symbolic-ref", "HEAD", `refs/heads/${branch}`];
    return { head, run: () => gitOrRefuse(repoDir, subject, args, `reattached HEAD to ${branch}`) };
  }
  if (!tip || target.writable) {
    throw localWorkError(
      `${subject}: HEAD is detached at ${head.slice(0, 7)}, not at the tip of ${branch}; check out ${branch}, then update again`,
    );
  }
  assertNoLocalWork(repoDir, subject);
  return {
    head: tip,
    run: () => {
      warnDisplaced(repoDir, clearedFor(repoDir, subject, tip));
      return gitOrRefuse(repoDir, subject, ["checkout", branch], `checked out ${branch}`);
    },
  };
}

/**
 * The branch the locator names, else, for a detached HEAD, the remote's default branch (`origin/HEAD`). Undefined for
 * a pin, or when neither is known.
 */
function configuredBranch(repoDir: string, ref: string | undefined): string | undefined {
  if (ref) return pinOf(repoDir, ref) ? undefined : ref.replace(/^refs\/heads\//, "");
  if (currentBranch(repoDir)) return undefined;
  const originHead = runGit(["-C", repoDir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return originHead.status === 0 ? originHead.stdout.trim().replace(/^origin\//, "") || undefined : undefined;
}

/** The revision a tag or full commit hash `ref` pins the bundle to; undefined when `ref` names a branch, or nothing. */
function pinOf(repoDir: string, ref: string | undefined): { ref: string; rev: string } | undefined {
  if (!ref) return undefined;
  if (isCommitSha(ref)) return { ref, rev: ref };
  if (revParse(repoDir, `refs/heads/${ref}`) || !revParse(repoDir, `refs/tags/${ref}`)) return undefined;
  return { ref, rev: `refs/tags/${ref}` };
}

function pullPinned(target: PullTarget, subject: string, head: string, pin: { ref: string; rev: string }): Pulled {
  const { repoDir } = target;
  const pinned = revParse(repoDir, `${pin.rev}^{commit}`);
  if (pinned === head) return { outcome: `pinned at ${pin.ref}` };
  if (target.writable) {
    if (!pinned || !isAncestor(repoDir, pinned, head)) {
      throw localWorkError(
        `${subject}: HEAD ${head.slice(0, 7)} does not contain its pin ${pin.ref}; check out ${pin.ref}, or remove the pin from the bundle's config, then update again`,
      );
    }
    const ahead = runGit(["-C", repoDir, "rev-list", "--count", `${pinned}..HEAD`]).stdout.trim();
    return { outcome: `pinned at ${pin.ref} (+${ahead} local commits)` };
  }
  assertNoLocalWork(repoDir, subject);
  fetchOrThrow(target, subject, ["origin", isCommitSha(pin.ref) ? pin.ref : `+${pin.rev}:${pin.rev}`]);
  const fetched = revParse(repoDir, `${pin.rev}^{commit}`);
  if (!fetched) throw new UsageError(`${subject}: its pin ${pin.ref} is not on origin; nothing pulled.`);
  return withAssetMutationLeaseSync("source-update", () => {
    const displaced = clearedFor(repoDir, subject, fetched);
    warnDisplaced(repoDir, displaced);
    return {
      outcome: gitOrRefuse(repoDir, subject, ["checkout", "--detach", fetched], `checked out ${pin.ref}`),
      displaced,
    };
  });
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

/** The commit `branch` left its upstream at, as git's reflog of the upstream records it (else their merge base). */
function forkPoint(repoDir: string, branch: string, from: string): string | undefined {
  const upstream = `${branch}@{upstream}`;
  const fork = runGit(["-C", repoDir, "merge-base", "--fork-point", upstream, from]).stdout.trim();
  return fork || runGit(["-C", repoDir, "merge-base", upstream, from]).stdout.trim() || undefined;
}

/** Refuse an upstream that no longer has a directory the bundle reads its content from. */
function assertContentRootsKept(target: PullTarget, subject: string, upstream: string): void {
  for (const root of target.contentRoots ?? []) {
    const relative = path.relative(target.repoDir, root).replaceAll(path.sep, "/");
    if (!relative) continue;
    const tree = runGit(["-C", target.repoDir, "ls-tree", "-d", "-z", "--name-only", upstream, "--", relative]);
    if (tree.status !== 0 || !tree.stdout.split("\0").includes(relative)) {
      throw new UsageError(`${subject}: the upstream removes the configured content root ${root}; nothing pulled.`);
    }
  }
}

function clearedFor(repoDir: string, subject: string, target: string): DisplacedFile[] | undefined {
  const cleared = moveIgnoredFilesAside(repoDir, target);
  if ("blocked" in cleared) throw localWorkError(`${subject}: ${cleared.blocked}`);
  return cleared.displaced;
}

function fetchOrThrow(target: PullTarget, subject: string, args: string[]): void {
  const fetch = runGit(["-C", target.repoDir, "fetch", "--prune", ...args], {
    timeout: FETCH_TIMEOUT_MS,
    env: target.env,
  });
  if (fetch.status !== 0) {
    throw new UsageError(
      `${subject}: could not fetch ${args[0]}; nothing pulled. ${fetch.stderr?.trim() ?? ""}`.trim(),
    );
  }
}

function gitOrRefuse(repoDir: string, subject: string, args: string[], done: string): string {
  const run = runGit(["-C", repoDir, ...args]);
  if (run.status !== 0) throw localWorkError(`${subject}: git ${args[0]} failed (${run.stderr.trim()})`);
  return done;
}

function namesOf(repoDir: string, args: string[]): string[] {
  const run = runGit(["-C", repoDir, ...args]);
  if (run.status !== 0) throw new UsageError(`git ${args.join(" ")} failed in ${repoDir}: ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}

function revParse(repoDir: string, rev: string): string | undefined {
  const result = runGit(["-C", repoDir, "rev-parse", "--verify", "--quiet", rev]);
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : undefined;
}
