// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { ConfigError, TransientError } from "../../core/errors";
import { operationInProgress } from "../../core/git-path-safety";
import {
  forkPoint,
  integrateFetchedUpstream,
  isAncestor,
  moveIgnoredFilesAside,
  readOptionalHead,
  runGit,
  warnDisplaced,
} from "../../core/git-run";
import { withAssetMutationLeaseSync } from "../../core/index-writer-lock";
import { redactUrlCredentials } from "../../core/redaction";
import { assertNoLocalWork, isCommitSha, listShown, localWorkError } from "./git-install";

/** A git bundle's checkout to pull, and what its config says about it. */
export interface PullTarget {
  /** The bundle's name, for messages: `Git bundle "<name>" (<repoDir>)`. */
  name: string;
  /** The checkout's top level. */
  repoDir: string;
  writable: boolean;
  /**
   * A git bundle's configured repository URL, which its checkout's origin is pointed at ({@link applyRemote}). A path
   * bundle has none: its repository is the person's, so one with no remote or upstream is skipped, not a failure.
   */
  url?: string;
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
  skipped?: true;
}

const FETCH_TIMEOUT_MS = 120_000;

/**
 * Bring a git bundle's checkout up to date in place: the one way akm pulls (`akm bundle update`, a re-add, the index's
 * refresh of a writable mirror). It fetches outside the asset-mutation lease and writes the checkout under it.
 *
 * - Pinned to a tag or commit: at the pin, or (writable) with the pin in its history, it is done with no fetch. A
 *   read-only checkout moves to the pin once nothing of the person's would be lost; a writable one without it refuses.
 * - A person's merge, rebase, cherry-pick, revert or bisect is never touched. A git bundle's checkout is pointed at its
 *   config ({@link applyRemote}). The branch HEAD is on is pulled from its upstream; a detached HEAD at the configured
 *   branch's tip is put back on it, and a read-only one elsewhere is switched to it once nothing would be lost.
 * - No remote or no upstream: a path bundle is skipped, a git bundle fails. So does a tracking ref missing after fetch.
 * - Integration ({@link integrateFetchedUpstream}): fast-forward, merge, or the branch's own commits rebased onto a
 *   rewritten upstream. A read-only checkout is only fast-forwarded. A dirty tracked file already holding exactly what
 *   the upstream brings is staged first, so git takes it as merged; any other local change in the way refuses.
 */
export function pullBundle(target: PullTarget): Pulled {
  const { repoDir } = target;
  const subject = `Git bundle "${target.name}" (${repoDir})`;
  const head = readOptionalHead(repoDir);
  if (!head) throw new ConfigError(`${subject} has no commit to pull onto.`);
  const pin = pinOf(repoDir, target.ref);
  if (pin) return pullPinned(target, subject, head, pin);
  const operation = operationInProgress(repoDir);
  if (operation) throw localWorkError(`${subject}: ${operation}`);

  const current = currentBranch(repoDir);
  const configured = configuredBranch(repoDir, target.ref);
  const branch = current ?? configured;
  if (!branch) throw localWorkError(`${subject}: HEAD is detached and no branch is configured to put it back on`);
  if (target.url) applyRemote(repoDir, subject, target.url, branch, configured);
  const tracking = branchUpstream(repoDir, branch);
  if (!tracking) {
    const why = runGit(["-C", repoDir, "remote"]).stdout.trim() ? `branch ${branch} has no upstream` : "local-only";
    if (!target.url) return { outcome: why, skipped: true };
    throw new ConfigError(`${subject}: ${why}; nothing to pull from.`);
  }
  const reattach = current ? undefined : reattachment(target, subject, branch, head);
  fetchOrThrow(target, subject, [tracking.remote]);
  const upstream = readOptionalHead(repoDir, `${branch}@{upstream}`);
  if (!upstream) {
    throw new ConfigError(
      `${subject}: ${tracking.mergeRef} is not on ${tracking.remote} after the fetch; nothing pulled.`,
    );
  }
  assertContentRootsKept(target, subject, upstream);
  const from = reattach?.head ?? head;
  const behind = !isAncestor(repoDir, upstream, from);
  if (
    behind &&
    !target.writable &&
    !isAncestor(repoDir, from, upstream) &&
    forkPoint(repoDir, `${branch}@{upstream}`, from) !== from
  ) {
    const own = runGit(["-C", repoDir, "log", "--oneline", `${upstream}..${from}`])
      .stdout.trim()
      .split("\n");
    throw localWorkError(
      `${subject}: ${branch} has commits its upstream does not (${listShown(own)}), and a read-only bundle is only fast-forwarded`,
    );
  }
  if (!behind && !reattach) return { outcome: "up to date" };
  return withAssetMutationLeaseSync("source-update", () => {
    const reattached = reattach?.run();
    if (!behind) return { outcome: reattached ?? "up to date" };
    stageAlreadyUpstream(repoDir, subject, upstream);
    const result = integrateFetchedUpstream(repoDir, tracking.remote, from, upstream);
    if ("blocked" in result) throw localWorkError(`${subject}: ${result.blocked}.`);
    return { outcome: result.integrated ?? "up to date" };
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

/**
 * Point a git bundle's checkout at its config: origin's URL, a fetch refspec that covers the `configured` branch (a
 * shallow or single-branch clone fetches only its own), and `branch` tracking the configured branch on origin. The
 * local branch keeps its name; nothing is checked out, and origin's `pushurl` is left alone. An origin that names the
 * URL apart from its userinfo (a credential in the URL), a trailing `.git` or `/` is kept, so a checkout that signs in
 * through its URL goes on doing so. A checkout whose `.git` is a file (a linked worktree, which shares its main
 * repository's config) is left alone. git's `config.lock` serialises these writes with any other git process.
 */
function applyRemote(repoDir: string, subject: string, url: string, branch: string, configured?: string): void {
  // asset-io: bundle-root git checkout layout
  if (!fs.statSync(path.join(repoDir, ".git"), { throwIfNoEntry: false })?.isDirectory()) return;
  const set = (...args: string[]) => {
    const run = runGit(["-C", repoDir, "config", ...args]);
    if (run.status !== 0) throw new ConfigError(`${subject}: could not set ${args.at(-2)} (${run.stderr.trim()})`);
  };
  const bare = (remote: string) => redactUrlCredentials(remote).replace(/(\.git)?\/*$/i, "");
  if (bare(runGit(["-C", repoDir, "config", "--get", "remote.origin.url"]).stdout.trim()) !== bare(url)) {
    set("remote.origin.url", url);
  }
  if (!configured) return;
  const refspec = `+refs/heads/${configured}:refs/remotes/origin/${configured}`;
  const refspecs = runGit(["-C", repoDir, "config", "--get-all", "remote.origin.fetch"]).stdout.split("\n");
  if (!refspecs.includes(refspec) && !refspecs.includes("+refs/heads/*:refs/remotes/origin/*")) {
    set("--add", "remote.origin.fetch", refspec);
  }
  set(`branch.${branch}.remote`, "origin");
  set(`branch.${branch}.merge`, `refs/heads/${configured}`);
}

/** How a detached HEAD is put back on `branch`, and the commit HEAD is then at. Refuses when that could lose work. */
function reattachment(
  target: PullTarget,
  subject: string,
  branch: string,
  head: string,
): { head: string; run(): string } {
  const { repoDir } = target;
  const tip = readOptionalHead(repoDir, `refs/heads/${branch}`);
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
      clearIgnoredFiles(repoDir, subject, tip);
      return gitOrRefuse(repoDir, subject, ["checkout", branch], `checked out ${branch}`);
    },
  };
}

/**
 * The branch a detached HEAD is put back on: the one the locator names, else the remote's default branch
 * (`origin/HEAD`). Undefined for a pin, or when neither is known.
 */
function configuredBranch(repoDir: string, ref: string | undefined): string | undefined {
  if (ref) return pinOf(repoDir, ref) ? undefined : ref.replace(/^refs\/heads\//, "");
  const originHead = runGit(["-C", repoDir, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD"]);
  return originHead.status === 0 ? originHead.stdout.trim().replace(/^origin\//, "") || undefined : undefined;
}

/** The revision a tag or full commit hash `ref` pins the bundle to; undefined when `ref` names a branch, or nothing. */
function pinOf(repoDir: string, ref: string | undefined): { ref: string; rev: string } | undefined {
  if (!ref) return undefined;
  if (isCommitSha(ref)) return { ref, rev: ref };
  if (readOptionalHead(repoDir, `refs/heads/${ref}`) || !readOptionalHead(repoDir, `refs/tags/${ref}`))
    return undefined;
  return { ref, rev: `refs/tags/${ref}` };
}

function pullPinned(target: PullTarget, subject: string, head: string, pin: { ref: string; rev: string }): Pulled {
  const { repoDir } = target;
  const pinned = readOptionalHead(repoDir, `${pin.rev}^{commit}`);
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
  const fetched = readOptionalHead(repoDir, `${pin.rev}^{commit}`);
  if (!fetched) throw new ConfigError(`${subject}: its pin ${pin.ref} is not on origin; nothing pulled.`);
  return withAssetMutationLeaseSync("source-update", () => {
    clearIgnoredFiles(repoDir, subject, fetched);
    return { outcome: gitOrRefuse(repoDir, subject, ["checkout", "--detach", fetched], `checked out ${pin.ref}`) };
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

/** Move the ignored local files in the way of checking out `target` aside, saying where; refuse when they cannot be. */
function clearIgnoredFiles(repoDir: string, subject: string, target: string): void {
  const cleared = moveIgnoredFilesAside(repoDir, target);
  if ("blocked" in cleared) throw localWorkError(`${subject}: ${cleared.blocked}`);
  warnDisplaced(repoDir, cleared.displaced);
}

function fetchOrThrow(target: PullTarget, subject: string, args: string[]): void {
  const fetch = runGit(["-C", target.repoDir, "fetch", "--prune", ...args], {
    timeout: FETCH_TIMEOUT_MS,
    env: target.env,
  });
  if (fetch.status !== 0) {
    throw new TransientError(
      `${subject}: could not fetch ${args[0]}; nothing pulled. ${fetch.stderr?.trim() ?? ""}`.trim(),
      "GIT_REMOTE_UNREACHABLE",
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
  if (run.status !== 0) throw new ConfigError(`git ${args.join(" ")} failed in ${repoDir}: ${run.stderr.trim()}`);
  return run.stdout.split("\0").filter(Boolean);
}
