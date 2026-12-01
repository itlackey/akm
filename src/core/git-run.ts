// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";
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
 * Why akm must not merge with or push onto an upstream whose remote-tracking commit moved from `before` to `after`:
 * `after` no longer holds `before`, so the upstream was force-pushed (e.g. a secret scrubbed from its history), and a
 * merge would publish the dropped commits again. Undefined after a first fetch (no `before`) or when `after` holds it.
 * On a refusal the tracking ref is put back to `before`, so every later sync refuses too until a person reconciles:
 * their own `git fetch` moves the ref to the rewritten head, and akm goes on once the branch is built on it.
 */
export function refuseRewrittenUpstream(
  repoDir: string,
  before: string | undefined,
  after: string,
): string | undefined {
  if (!before || before === after || isAncestor(repoDir, before, after)) return undefined;
  const trackingRef = runGit(["-C", repoDir, "rev-parse", "--symbolic-full-name", "@{u}"]).stdout.trim();
  runGit(["-C", repoDir, "update-ref", trackingRef, before, after]);
  return "the upstream was rewritten (force-pushed); reconcile it with this branch by hand (git fetch, then rebase or reset)";
}
