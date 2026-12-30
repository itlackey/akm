// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Read-only git queries: a bundle's branch, ahead/behind and last
 * commit, and the write-target stash's recent commits.
 *
 * Nothing here fetches, and nothing takes a lock: `GIT_OPTIONAL_LOCKS=0` keeps
 * `git status` from refreshing the index, and ahead/behind is measured against
 * `origin/<branch>` as akm's last fetch left it, the branch akm pulls and pushes. Calls are async so
 * a slow repository stalls only its own request, not the server.
 */

import fs from "node:fs";
import path from "node:path";
import { protectedTypeOf } from "../../core/assets/files";
import { execFileChild } from "../../core/children";
import { GIT_STATUS_ARGS, type GitChangedPaths, isGitBackedStash, parseGitStatus } from "../../core/git-path-safety";
import { gitEnvironment } from "../../core/git-run";
import type { GitTarget } from "./git-policy";
import { pathsSyncWouldCommit } from "./git-stash";

const GIT_TIMEOUT_MS = 10_000;
/** Paths listed per commit; `pathCount` still counts them all. */
const PATHS_PER_COMMIT = 50;
/** Files listed by {@link readUncommittedFiles}; `uncommitted` still counts them all. */
const UNCOMMITTED_LISTED = 500;

/**
 * A failed command keeps why: the first line of git's message, "timed out" or "git not found". `quiet` is a failure
 * git gave no message for, which is how it answers a question with "no" (`symbolic-ref -q` on a detached HEAD).
 */
type GitResult = { ok: true; out: string } | { ok: false; error: string; quiet: boolean };

function git(repoDir: string, args: string[]): Promise<GitResult> {
  return new Promise((resolve) => {
    execFileChild(
      "git",
      ["-C", repoDir, "-c", "core.quotepath=false", ...args],
      {
        timeout: GIT_TIMEOUT_MS,
        // Not capped, as `runGit` is not: a cap ends git on a large log or file and reports a failure.
        maxBuffer: Number.POSITIVE_INFINITY,
        env: gitEnvironment({ GIT_OPTIONAL_LOCKS: "0" }),
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ ok: true, out: stdout });
        if ((error as NodeJS.ErrnoException).code === "ENOENT")
          return resolve({ ok: false, error: "git not found", quiet: false });
        if (error.killed) return resolve({ ok: false, error: "timed out", quiet: false });
        const line = stderr
          .split("\n")
          .find((text) => text.trim() !== "")
          ?.trim();
        resolve({ ok: false, error: line ?? `git exited with ${error.code}`, quiet: !line });
      },
    );
  });
}

/** Why a failed `git log` is not just an empty history: it is when HEAD resolves, or git cannot even say. */
async function logFailure(repoDir: string, failed: { error: string }): Promise<string | null> {
  const head = await git(repoDir, ["rev-parse", "--verify", "-q", "HEAD"]);
  return head.ok ? failed.error : head.quiet ? null : head.error;
}

export interface GitCommitSummary {
  sha: string;
  time: string;
  subject: string;
}

export interface BundleGitStatus {
  /** Why git could not be read (its message, "timed out" or "git not found"); the other fields are then not to be trusted. */
  error: string | null;
  branch: string | null;
  /** `origin/<branch>`, the branch akm pulls from and pushes to; `null` when akm has not fetched it. */
  upstream: string | null;
  /** Commits not on the upstream; `null` without an upstream. */
  ahead: number | null;
  /** Commits only on the upstream (as of the last fetch); `null` without an upstream. */
  behind: number | null;
  /** Whether the repository has `origin`, the remote akm pulls from and pushes to. */
  origin: boolean;
  /** The files `akm sync` would commit now, from the function that selects them; `null` when git could not list the changes. */
  uncommitted: number | null;
  lastCommit: GitCommitSummary | null;
}

export async function readBundleGitStatus(repoDir: string): Promise<BundleGitStatus | null> {
  return (await readCheckout(repoDir))?.git ?? null;
}

/** {@link readBundleGitStatus}, with every changed path of the repository, from the same `git status`. */
export async function readCheckout(
  repoDir: string,
): Promise<{ git: BundleGitStatus; changed: GitChangedPaths | undefined } | null> {
  // A bundle inside a larger repository is not reported as git-backed.
  if (!isGitBackedStash(repoDir)) return null;
  const [status, last] = await Promise.all([
    git(repoDir, [...GIT_STATUS_ARGS]),
    git(repoDir, ["log", "-1", "--format=%H%x1f%cI%x1f%s"]),
  ]);
  const changed = status.ok ? parseGitStatus(status.out) : undefined;
  // A status that failed (one that timed out, say) may still be of a branch git can name; a detached HEAD has none.
  const named = changed ? undefined : await git(repoDir, ["symbolic-ref", "--short", "-q", "HEAD"]);
  const name = changed?.branch ?? (named?.ok ? named.out.trim() : "");
  let error: string | null = status.ok ? null : status.error;
  if (!last.ok) error ??= await logFailure(repoDir, last);
  // Not `@{u}`: akm fetches the branch HEAD is on into `origin/<branch>` and never sets an upstream.
  const remote = `refs/remotes/origin/${name}`;
  const counted = name ? await git(repoDir, ["rev-list", "--left-right", "--count", `HEAD...${remote}`]) : undefined;
  const counts = counted?.ok ? counted.out.trim().split(/\s+/).map(Number) : [];
  // Counting fails without that branch, and with it where HEAD has no commit yet.
  const [fetched, remotes] = counted?.ok
    ? []
    : await Promise.all([
        name ? git(repoDir, ["rev-parse", "--verify", "-q", remote]) : undefined,
        git(repoDir, ["remote"]),
      ]);
  const upstream = counted?.ok || fetched?.ok;
  const [sha, time, subject] = (last.ok ? last.out : "").trim().split("\x1f");
  return {
    git: {
      error,
      branch: name || null,
      upstream: upstream ? `origin/${name}` : null,
      ahead: counts[0] ?? null,
      behind: counts[1] ?? null,
      origin: upstream || (remotes?.ok === true && remotes.out.split("\n").includes("origin")),
      uncommitted: changed ? pathsSyncWouldCommit({ repoDir }, changed).paths.length : null,
      lastCommit: sha && time ? { sha, time, subject: subject ?? "" } : null,
    },
    changed,
  };
}

/** What committing a file now would record: a new one, a change to one, or its removal. A moved file is one of each. */
export interface UncommittedFile {
  path: string;
  change: "added" | "modified" | "deleted";
  /** An env or secret file. */
  protected?: true;
}

/**
 * The files `akm sync` of this target would commit now, of those {@link readCheckout} found `changed`, with how many
 * there are (`null`: git could not list them): env and secret files first, then the others, each by path.
 */
export function readUncommittedFiles(
  target: GitTarget,
  changed: GitChangedPaths | undefined,
): {
  uncommitted: number | null;
  uncommittedFiles: UncommittedFile[];
} {
  if (!changed) return { uncommitted: null, uncommittedFiles: [] };
  const { paths, added } = pathsSyncWouldCommit(target, changed);
  const inBundle = (file: string) =>
    path
      .relative(target.contentRoot ?? target.repoDir, path.join(target.repoDir, file))
      .split(path.sep)
      .join("/");
  const held = new Set(paths.filter((file) => protectedTypeOf(inBundle(file)) !== undefined));
  const listed = [...[...held].sort(), ...paths.filter((file) => !held.has(file)).sort()].slice(0, UNCOMMITTED_LISTED);
  return {
    uncommitted: paths.length,
    uncommittedFiles: listed.map((file) => ({
      path: file,
      change: changeOf(target.repoDir, file, added),
      ...(held.has(file) ? { protected: true as const } : {}),
    })),
  };
}

function changeOf(repoDir: string, file: string, added: ReadonlySet<string>): UncommittedFile["change"] {
  try {
    fs.lstatSync(path.join(repoDir, file));
  } catch {
    return "deleted"; // also when a parent folder became a file
  }
  return added.has(file) ? "added" : "modified";
}

export interface StashCommit extends GitCommitSummary {
  shortSha: string;
  author: string;
  paths: string[];
  pathCount: number;
}

/**
 * The `limit` most recent commits of the repository at `repoDir`, newest first; `null` when it is not a git root.
 * `error` says why git could not be read, and then `commits` is empty because nothing was read.
 */
export async function readRecentCommits(
  repoDir: string,
  limit: number,
  file?: string,
): Promise<{ commits: StashCommit[]; error: string | null } | null> {
  if (!isGitBackedStash(repoDir)) return null;
  const out = await git(repoDir, [
    "log",
    "-n",
    String(limit),
    "--name-only",
    "--format=%x1e%H%x1f%cI%x1f%an%x1f%s",
    ...(file ? ["--", file] : []),
  ]);
  if (!out.ok) return { commits: [], error: await logFailure(repoDir, out) };
  const commits: StashCommit[] = [];
  for (const record of out.out.split("\x1e")) {
    if (!record.trim()) continue;
    const [header = "", ...pathLines] = record.split("\n");
    const [sha = "", time = "", author = "", subject = ""] = header.split("\x1f");
    const paths = pathLines.map((line) => line.trim()).filter(Boolean);
    commits.push({
      sha,
      shortSha: sha.slice(0, 8),
      time,
      author,
      subject,
      paths: paths.slice(0, PATHS_PER_COMMIT),
      pathCount: paths.length,
    });
  }
  return { commits, error: null };
}

/** Caller supplies an indexed asset path inside this bundle and a commit ID it took from {@link readRecentCommits}. */
export async function readFileRevision(repoDir: string, file: string, sha: string) {
  const after = await git(repoDir, ["show", `${sha}:${file}`]);
  if (!after.ok) return null;
  const before = await git(repoDir, ["show", `${sha}^:${file}`]);
  const unified = await git(repoDir, ["show", "--no-ext-diff", "--no-textconv", "--format=", sha, "--", file]);
  return { before: before.ok ? before.out : null, after: after.out, unified: unified.ok ? unified.out : "" };
}
