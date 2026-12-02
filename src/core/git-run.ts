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

type Integration = { integrated?: string } | { blocked: string };

/**
 * Bring the branch at `head` onto `upstream`, the commit its upstream (`@{u}`) names after a fetch: nothing to do, a
 * fast-forward or a merge. When the upstream was rewritten (force-pushed, e.g. to scrub a secret from its history), only
 * the branch's own commits are rebased onto it, so the commits the rewrite dropped are never merged back and pushed.
 *
 * Where the branch left the upstream comes from git's own record, never from state akm keeps: `merge-base --fork-point`
 * reads the tracking ref's reflog, where every fetch, whoever runs it, logs the commit a forced update replaced. A fork
 * point the upstream no longer contains means it was rewritten. With no fork point in the reflog (reflogs disabled or
 * expired), commits the upstream lacks cannot be told from commits it dropped, so a branch that has any is refused. With
 * no reflog at all, git takes the tracking ref itself as the record, so a rewrite that only removed commits from the
 * tip is not seen.
 *
 * `blocked` says why the branch must not be pushed; the branch is then where it was.
 */
export function integrateFetchedUpstream(repoDir: string, remote: string, head: string, upstream: string): Integration {
  const fork = runGit(["-C", repoDir, "merge-base", "--fork-point", "@{u}", head]).stdout.trim();
  const behind = isAncestor(repoDir, head, upstream);
  if (!fork && !behind) {
    return {
      blocked:
        "git's reflog of the upstream has no record of where this branch left it (reflogs disabled or expired, or no shared history), so its own commits cannot be told from commits a rewritten upstream dropped; merge or rebase it by hand",
    };
  }
  if (fork && !isAncestor(repoDir, fork, upstream)) {
    return integrateBy(repoDir, upstream, {
      doing: "the upstream was rewritten (force-pushed), and rebasing this branch's own commits onto it",
      done: "rebased this branch's own commits onto the rewritten upstream",
      // `--merge` keeps the rebase's state where ontoOfRebaseInProgress reads it. A person's settings that would move
      // their other branches or replay merge commits are pinned off.
      args: [
        ...identityIfMissing(repoDir),
        "-c",
        "rebase.updateRefs=false",
        "-c",
        "rebase.rebaseMerges=false",
        "rebase",
        "--merge",
        "--no-autostash",
        "--onto",
        upstream,
        fork,
      ],
    });
  }
  if (isAncestor(repoDir, upstream, head)) return {};
  // `--no-autostash` overrides a person's merge.autoStash, which would leave conflict markers in a merge that exits 0.
  return integrateBy(
    repoDir,
    upstream,
    behind
      ? {
          doing: "fast-forwarding to the upstream",
          done: "fast-forwarded to upstream",
          args: ["merge", "--ff-only", "--no-overwrite-ignore", "--no-autostash", upstream],
        }
      : {
          doing: "merging the upstream",
          done: "merged upstream",
          args: [
            ...identityIfMissing(repoDir),
            "merge",
            "--no-autostash",
            "--no-edit",
            "-m",
            `akm sync: merge ${remote} upstream`,
            upstream,
          ],
        },
  );
}

/** akm's identity for the commits its merge or rebase writes, only when the repository has none of its own. */
function identityIfMissing(repoDir: string): string[] {
  return runGit(["-C", repoDir, "var", "GIT_COMMITTER_IDENT"]).status === 0
    ? []
    : ["-c", "user.name=akm", "-c", "user.email=akm@local"];
}

/**
 * Run one step that writes the working tree onto `upstream`, unless it would overwrite an ignored local file. A step
 * that fails is aborted only when akm started it: none was in progress before it (the caller checks), and its target is
 * `upstream`.
 */
function integrateBy(
  repoDir: string,
  upstream: string,
  step: { doing: string; done: string; args: string[] },
): Integration {
  const cause =
    ignoredFilesInTheWay(repoDir, upstream) ?? whyFailed(repoDir, upstream, runGit(["-C", repoDir, ...step.args]));
  return cause ? { blocked: `${step.doing} ${cause}; the branch was left where it was` } : { integrated: step.done };
}

/**
 * Why moving the working tree from HEAD to `target` would overwrite ignored local files, or why that could not be
 * checked: the paths it changes that are on disk and ignored. `--no-overwrite-ignore` covers only a fast-forward, not a
 * merge or a rebase. check-ignore without `--no-index` leaves out tracked paths, which every step updates safely.
 */
function ignoredFilesInTheWay(repoDir: string, target: string): string | undefined {
  const changed = runGit(["-C", repoDir, "diff", "--name-only", "-z", "HEAD", target]);
  if (changed.status !== 0) return `could not check for ignored local files (${errorOf(changed)})`;
  const check = runGit(["-C", repoDir, "check-ignore", "-z", "--stdin"], { input: changed.stdout });
  // check-ignore exits 1 when nothing is ignored; any other failure must not pass for that.
  if (check.status !== 0 && check.status !== 1) return `could not check for ignored local files (${errorOf(check)})`;
  const ignored = check.stdout
    .split("\0")
    // asset-io: bundle-root ignored local file probe
    .filter((file) => file && fs.existsSync(path.join(repoDir, file)));
  return ignored.length > 0 ? `would overwrite ignored local files: ${ignored.join(", ")}` : undefined;
}

/** Undefined when `run` succeeded; otherwise why not, after aborting the merge or rebase akm started onto `upstream`. */
function whyFailed(repoDir: string, upstream: string, run: SpawnSyncReturns<string>): string | undefined {
  if (run.status === 0) return undefined;
  const conflicted = runGit(["-C", repoDir, "diff", "--name-only", "--diff-filter=U"])
    .stdout.split("\n")
    .filter(Boolean);
  if (ontoOfRebaseInProgress(repoDir) === upstream) runGit(["-C", repoDir, "rebase", "--abort"]);
  else if (runGit(["-C", repoDir, "rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).stdout.trim() === upstream) {
    runGit(["-C", repoDir, "merge", "--abort"]);
  }
  return conflicted.length > 0 ? `conflicts in ${conflicted.join(", ")}` : `failed (${errorOf(run)})`;
}

function errorOf(run: SpawnSyncReturns<string>): string {
  return run.stderr?.trim() || run.stdout?.trim() || "unknown error";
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
