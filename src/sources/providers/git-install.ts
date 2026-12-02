// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ConfigError, UsageError } from "../../core/errors";
import { runGit } from "../../core/git-run";

const DIRTY_PATHS_SHOWN = 5;
const LOCAL_WORK_HINT =
  "Local work was preserved. Commit, move or discard the paths or commits named above in the checkout, then run the command again.";

/** The refusal for local work in a checkout: an environment error, since the work is the person's and only they can move it. */
export function localWorkError(message: string): ConfigError {
  return new ConfigError(message, "SOURCE_HAS_LOCAL_WORK", LOCAL_WORK_HINT);
}

/**
 * The one guard for a git checkout that akm is about to replace or delete. It refuses, naming what it found,
 * when the checkout holds uncommitted paths or commits that are not on its upstream (else on any remote).
 * The refusal is an environment error: the work is the person's, and only they can move it.
 * `subject` names the live checkout in the message; `repoDir` is the directory inspected.
 */
export function assertNoLocalWork(repoDir: string, subject: string): void {
  const status = runGit(["-C", repoDir, "-c", "core.quotePath=false", "status", "--porcelain"]);
  if (status.error || status.status !== 0) {
    throw new UsageError(
      `${subject}: git status failed (${status.error?.message || status.stderr?.trim() || `exit ${status.status}`}).`,
    );
  }
  const paths = status.stdout
    .split("\n")
    .filter((line) => line.trim())
    .map((line) => line.slice(3));
  const found: string[] = [];
  if (paths.length > 0) found.push(`uncommitted changes: ${listShown(paths)}`);
  const unpushed = unpushedCommits(repoDir);
  if (unpushed.commits.length > 0) found.push(`commits not on ${unpushed.against}: ${listShown(unpushed.commits)}`);
  if (found.length === 0) return;
  throw localWorkError(`${subject} holds local work that would be lost; it has ${found.join("; it has ")}.`);
}

/** {@link assertNoLocalWork} for `dir` when it is a git checkout; a directory with no `.git` holds none. */
export function assertCheckoutHasNoLocalWork(dir: string, subject: string): void {
  if (fs.existsSync(path.join(dir, ".git"))) assertNoLocalWork(dir, subject);
}

export function listShown(items: string[]): string {
  const more = items.length > DIRTY_PATHS_SHOWN ? ` (and ${items.length - DIRTY_PATHS_SHOWN} more)` : "";
  return `${items.slice(0, DIRTY_PATHS_SHOWN).join(", ")}${more}`;
}

function unpushedCommits(repoDir: string): { against: string; commits: string[] } {
  const own = runGit(["-C", repoDir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  const against = own.status === 0 && own.stdout.trim() ? own.stdout.trim() : undefined;
  const range = against ? [`${against}..HEAD`] : ["HEAD", "--not", "--remotes"];
  const log = runGit(["-C", repoDir, "log", "--oneline", ...range]);
  if (log.error || log.status !== 0) {
    // An unborn HEAD has no commits to lose; any other failure must not read as "no local work".
    const head = runGit(["-C", repoDir, "rev-parse", "--verify", "-q", "HEAD"]);
    if (head.status !== 0) return { against: against ?? "any remote", commits: [] };
    throw new UsageError(
      `Cannot list the commits of ${repoDir} (${log.error?.message || log.stderr?.trim() || `exit ${log.status}`}).`,
    );
  }
  return {
    against: against ?? "any remote",
    commits: log.stdout.split("\n").filter((line) => line.trim()),
  };
}
/**
 * Move a fully materialized directory into place. POSIX cannot rename over a
 * non-empty directory, so the old one is renamed aside first and restored if
 * the second rename fails; the destination is missing for one syscall at most.
 */
export function replaceDirectory(stagedDir: string, destination: string): void {
  const backup = `${destination}.backup-${randomBytes(4).toString("hex")}`;
  fs.mkdirSync(path.dirname(destination), { recursive: true });
  const hadDestination = fs.existsSync(destination);
  if (hadDestination) fs.renameSync(destination, backup);
  try {
    fs.renameSync(stagedDir, destination);
  } catch (error) {
    if (hadDestination && fs.existsSync(backup)) fs.renameSync(backup, destination);
    throw error;
  }
  if (hadDestination) {
    try {
      fs.rmSync(backup, { recursive: true, force: true });
    } catch {
      // The new destination is live; a stale backup is safer than reporting a
      // failed replacement after the swap already succeeded.
    }
  }
}

// ── Clone-failure classification (#487) ─────────────────────────────────────

/**
 * Translate git's stderr into an actionable message. Without this, a user
 * who passes a nonexistent or private repo to `akm bundle add` sees:
 *
 *   "could not read Username for 'https://github.com': No such device or
 *    address"
 *
 * That is git falling through to its auth-prompt path — the actual cause
 * is "repo doesn't exist (or is private)". We classify the common patterns
 * and emit a message that names the cause and the fix.
 */
export function classifyCloneFailure(
  url: string,
  stderr: string | undefined | null,
  spawnError: NodeJS.ErrnoException | Error | undefined,
): string {
  const safeUrl = redactUrlUserinfo(url);
  const raw = (stderr ?? "").trim();
  const spawnMsg = spawnError?.message ?? "";

  // `git` binary not on PATH.
  if ((spawnError as NodeJS.ErrnoException | undefined)?.code === "ENOENT") {
    return `Failed to clone ${safeUrl}: 'git' is not installed or not on PATH. Install git, then re-run.`;
  }

  // Auth-prompt fall-through (the headline #487 case).
  if (/could not read Username|terminal prompts disabled|Authentication failed|fatal: Authentication/i.test(raw)) {
    return (
      `Failed to clone ${safeUrl}: repository not found or private. ` +
      `If the repository is public, double-check the URL and try again. ` +
      `If it is private, set GH_TOKEN (or configure a git credential helper) before re-running.`
    );
  }

  // 404-style messages from git http.
  if (/repository '.*' not found|HTTP 404|fatal: remote error|not found:|Not Found/i.test(raw)) {
    return (
      `Failed to clone ${safeUrl}: repository not found. ` +
      `Check the URL — for GitHub, the form is 'owner/repo' or 'github:owner/repo'.`
    );
  }

  // SSH connection issues.
  if (
    /Permission denied \(publickey\)|kex_exchange_identification|Connection refused|Connection timed out/i.test(raw)
  ) {
    return (
      `Failed to clone ${safeUrl}: network or SSH failure. ` +
      `Check connectivity, your SSH agent, and the remote host's availability.`
    );
  }

  // Branch / ref-specific failures.
  if (/Remote branch .* not found in upstream origin|couldn't find remote ref/i.test(raw)) {
    return (
      `Failed to clone ${safeUrl}: the requested branch/tag does not exist on the remote. ` +
      `Verify the ref name and re-run.`
    );
  }

  const detail = raw || spawnMsg || "unknown error";
  return `Failed to clone ${safeUrl}: ${redactUrlUserinfo(detail)}`;
}

function redactUrlUserinfo(text: string): string {
  return text.replace(/\b([A-Za-z][A-Za-z0-9+.-]*:\/\/)([^\s/@]+)@/g, "$1[REDACTED]@");
}
