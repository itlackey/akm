// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactUrlCredentials } from "./redaction";

/**
 * Shared subprocess wrapper for `git` invocations. Disables git's interactive
 * terminal prompt so a missing credential never hangs the process. Output is
 * not capped: spawnSync's default 1 MB cap kills git on a large repository
 * (a long `ls-files` or `log`) and reports it as a failure with empty stderr.
 */
export function runGit(
  args: string[],
  options?: Omit<SpawnSyncOptionsWithStringEncoding, "encoding" | "maxBuffer">,
): SpawnSyncReturns<string> {
  return spawnSync("git", args, {
    encoding: "utf8",
    ...options,
    maxBuffer: Number.POSITIVE_INFINITY,
    env: { ...process.env, ...options?.env, GIT_TERMINAL_PROMPT: "0" },
  });
}

/**
 * A remote (or URL) as an origin check compares it: as git expands it, so a `url.<base>.insteadOf` rule that
 * rewrites a URL names the same origin, without its credentials, trailing `/` or `.git`. Undefined when git cannot.
 */
export function comparableRemoteUrl(repoDir: string, remote: string): string | undefined {
  const url = runGit(["-C", repoDir, "ls-remote", "--get-url", remote]);
  return url.status === 0 ? redactUrlCredentials(url.stdout.trim()).replace(/(\.git)?\/*$/i, "") : undefined;
}

/** Whether `descendant` contains `ancestor` (a commit contains itself). */
export function isAncestor(repoDir: string, ancestor: string, descendant: string): boolean {
  return runGit(["-C", repoDir, "merge-base", "--is-ancestor", ancestor, descendant]).status === 0;
}

/**
 * Bring the branch onto an upstream whose remote-tracking commit moved from `before` to an `after` that no longer holds
 * it: the upstream was rewritten (force-pushed, e.g. to scrub a secret from its history). The commits this host had
 * from the remote (reachable from `before`) are the old published history and are dropped; its own commits after them
 * are replayed onto `after` with `git rebase --onto`, so the push that follows is a fast-forward and never publishes
 * the dropped commits again. Undefined after a first fetch (no `before`) or when `after` holds `before`.
 *
 * When the rebase would overwrite an ignored local file, cannot start (uncommitted changes) or conflicts, the branch,
 * index and working tree are left as they were, and the tracking ref is put back to `before`: the next sync sees the
 * rewrite again and retries once the cause is gone.
 */
export function rebaseOntoRewrittenUpstream(
  repoDir: string,
  before: string | undefined,
  after: string,
): { integrated: string } | { blocked: string } | undefined {
  if (!before || before === after || isAncestor(repoDir, before, after)) return undefined;
  const trackingRef = runGit(["-C", repoDir, "rev-parse", "--symbolic-full-name", "@{u}"]).stdout.trim();
  const cause = ignoredFilesInTheWay(repoDir, after) ?? rebaseOnto(repoDir, after, before);
  if (!cause) return { integrated: "rebased this branch's own commits onto the rewritten upstream" };
  runGit(["-C", repoDir, "update-ref", trackingRef, before, after]);
  return {
    blocked: `the upstream was rewritten (force-pushed), and rebasing this branch's own commits onto it ${cause}; the branch, index and working tree were left as they were`,
  };
}

/**
 * Why checking out `after` would overwrite ignored local files (a rebase has no `--no-overwrite-ignore`): the paths it
 * changes from HEAD that are on disk and ignored. check-ignore without `--no-index` leaves out tracked paths, which a
 * rebase updates safely.
 */
function ignoredFilesInTheWay(repoDir: string, after: string): string | undefined {
  const changed = runGit(["-C", repoDir, "diff", "--name-only", "-z", "HEAD", after]).stdout;
  const ignored = runGit(["-C", repoDir, "check-ignore", "-z", "--stdin"], { input: changed })
    .stdout.split("\0")
    // asset-io: bundle-root ignored local file probe
    .filter((file) => file && fs.existsSync(path.join(repoDir, file)));
  return ignored.length > 0 ? `would overwrite ignored local files: ${ignored.join(", ")}` : undefined;
}

/**
 * Replay the branch's commits after `before` onto `after`. Undefined on success; otherwise why not, with only the rebase
 * akm started aborted: none was in progress before it (the caller checks), and its onto commit is `after`.
 */
function rebaseOnto(repoDir: string, after: string, before: string): string | undefined {
  // `--merge` keeps the rebase's state where ontoOfRebaseInProgress reads it; `--no-autostash` overrides a person's
  // rebase.autoStash, so uncommitted changes refuse the rebase instead of being stashed.
  const rebase = runGit([
    "-C",
    repoDir,
    "-c",
    "user.name=akm",
    "-c",
    "user.email=akm@local",
    "rebase",
    "--merge",
    "--no-autostash",
    "--onto",
    after,
    before,
  ]);
  if (rebase.status === 0) return undefined;
  const conflicted = runGit(["-C", repoDir, "diff", "--name-only", "--diff-filter=U"])
    .stdout.split("\n")
    .filter(Boolean);
  if (ontoOfRebaseInProgress(repoDir) === after) runGit(["-C", repoDir, "rebase", "--abort"]);
  return conflicted.length > 0
    ? `conflicts in ${conflicted.join(", ")}`
    : `could not start (${rebase.stderr?.trim() || rebase.stdout?.trim() || "unknown error"})`;
}

/** The commit an unfinished `git rebase --merge` is rebasing onto; undefined when none is in progress. */
function ontoOfRebaseInProgress(repoDir: string): string | undefined {
  const ontoPath = runGit(["-C", repoDir, "rev-parse", "--git-path", "rebase-merge/onto"]).stdout.trim();
  try {
    // asset-io: bundle-root git operation state probe
    return fs.readFileSync(path.resolve(repoDir, ontoPath), "utf8").trim();
  } catch {
    return undefined;
  }
}
