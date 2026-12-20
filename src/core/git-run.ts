// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";

/** Git's repository-local variables less its configuration ones, cached after a successful probe. */
let repositoryVariables: string[] | undefined;

/**
 * The environment akm starts git with: `process.env` without git's repository-local variables (`GIT_DIR`,
 * `GIT_WORK_TREE`, `GIT_INDEX_FILE`, ...: `git rev-parse --local-env-vars`), then `env`, then no terminal prompt.
 * Git exports those variables to hooks and `rebase --exec` commands, and they override `-C`; without them git acts on
 * the repository akm names, not the caller's. `GIT_CONFIG_PARAMETERS` and `GIT_CONFIG_COUNT` (with its keys and
 * values) are kept, as git keeps them when it runs a command in another repository (`sanitize_repo_env`). A variable
 * in `env` is set on purpose and kept.
 */
export function gitEnvironment(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  // An unavailable Git or an empty response must not disable isolation for later commands in this process.
  if (!repositoryVariables?.length) {
    const probe = spawnSync("git", ["rev-parse", "--local-env-vars"], { encoding: "utf8", windowsHide: true });
    repositoryVariables =
      probe.status === 0
        ? probe.stdout
            .split(/\r?\n/)
            .filter((name) => name !== "" && name !== "GIT_CONFIG_PARAMETERS" && name !== "GIT_CONFIG_COUNT")
        : [];
  }
  const inherited = { ...process.env };
  for (const name of repositoryVariables) delete inherited[name];
  return { ...inherited, ...env, GIT_TERMINAL_PROMPT: "0" };
}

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
    windowsHide: true,
    maxBuffer: Number.POSITIVE_INFINITY,
    env: gitEnvironment(options?.env),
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

/** What bringing a branch onto its upstream did. */
export type PullOutcome = "unchanged" | "fast-forwarded" | "merged";

type Integration = { outcome: PullOutcome } | { blocked: string };

/**
 * Bring the branch at `head` onto `upstream`, the commit its upstream names after a fetch: nothing to do, a
 * fast-forward or a merge. `blocked` says why it could not; the branch is then where it was.
 */
export function integrateFetchedUpstream(repoDir: string, remote: string, head: string, upstream: string): Integration {
  if (isAncestor(repoDir, upstream, head)) return { outcome: "unchanged" };
  const fastForward = isAncestor(repoDir, head, upstream);
  const args = fastForward
    ? ["merge", "--ff-only", "--no-squash", "--no-autostash", "--no-overwrite-ignore", upstream]
    : [
        "-c",
        "user.name=akm",
        "-c",
        "user.email=akm@local",
        "merge",
        "--no-ff",
        "--no-squash",
        "--commit",
        "--no-edit",
        "--no-autostash",
        "--no-overwrite-ignore",
        "-m",
        `akm sync: merge ${remote} upstream`,
        upstream,
      ];
  const doing = fastForward ? "fast-forwarding to the upstream" : "merging the upstream";
  const cause = whyFailed(repoDir, upstream, runGit(["-C", repoDir, ...args]));
  if (cause) return { blocked: `${doing} ${cause}; the branch was left where it was` };
  return { outcome: fastForward ? "fast-forwarded" : "merged" };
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
