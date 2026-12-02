// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";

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

/** The commit `revision` names in `repoDir`; undefined when it names none. */
export function readOptionalHead(repoDir: string, revision = "HEAD"): string | undefined {
  const result = runGit(["-C", repoDir, "rev-parse", "--verify", revision]);
  return result.status === 0 && result.stdout.trim() ? result.stdout.trim() : undefined;
}

/** Whether `descendant` contains `ancestor` (a commit contains itself). */
export function isAncestor(repoDir: string, ancestor: string, descendant: string): boolean {
  return runGit(["-C", repoDir, "merge-base", "--is-ancestor", ancestor, descendant]).status === 0;
}

type Integration = { integrated?: string } | { blocked: string };

/**
 * Bring the branch at `head` onto `upstream`, the commit its upstream names after a fetch: nothing to do, a
 * fast-forward or a merge. `blocked` says why it could not; the branch is then where it was.
 */
export function integrateFetchedUpstream(repoDir: string, remote: string, head: string, upstream: string): Integration {
  if (isAncestor(repoDir, upstream, head)) return {};
  const fastForward = isAncestor(repoDir, head, upstream);
  // `--no-autostash` overrides a person's merge.autoStash, which would leave conflict markers in a merge that exits 0.
  const args = fastForward
    ? ["merge", "--ff-only", "--no-overwrite-ignore", "--no-autostash", upstream]
    : [
        ...identityIfMissing(repoDir),
        "merge",
        "--no-autostash",
        "--no-edit",
        "-m",
        `akm sync: merge ${remote} upstream`,
        upstream,
      ];
  const doing = fastForward ? "fast-forwarding to the upstream" : "merging the upstream";
  const cause = whyFailed(repoDir, upstream, runGit(["-C", repoDir, ...args]));
  if (cause) return { blocked: `${doing} ${cause}; the branch was left where it was` };
  return { integrated: fastForward ? "fast-forwarded to upstream" : "merged upstream" };
}

/** akm's identity for the merge commit it writes, only when the repository has none of its own. */
function identityIfMissing(repoDir: string): string[] {
  return runGit(["-C", repoDir, "var", "GIT_COMMITTER_IDENT"]).status === 0
    ? []
    : ["-c", "user.name=akm", "-c", "user.email=akm@local"];
}

/** Undefined when `run` succeeded; otherwise why not, after aborting the merge akm started onto `upstream`. */
function whyFailed(repoDir: string, upstream: string, run: SpawnSyncReturns<string>): string | undefined {
  if (run.status === 0) return undefined;
  const conflicted = runGit(["-C", repoDir, "diff", "--name-only", "--diff-filter=U"])
    .stdout.split("\n")
    .filter(Boolean);
  if (runGit(["-C", repoDir, "rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).stdout.trim() === upstream) {
    runGit(["-C", repoDir, "merge", "--abort"]);
  }
  return conflicted.length > 0 ? `conflicts in ${conflicted.join(", ")}` : `failed (${errorOf(run)})`;
}

function errorOf(run: SpawnSyncReturns<string>): string {
  return run.stderr?.trim() || run.stdout?.trim() || (run.signal ? `killed by ${run.signal}` : "unknown error");
}
