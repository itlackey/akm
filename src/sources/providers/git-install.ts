// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { isWithin } from "../../core/common";
import { ConfigError, UsageError } from "../../core/errors";
import { comparableRemoteUrl, runGit } from "../../core/git-run";
import { getRegistryCacheDir } from "../../core/paths";
import {
  gitCredentialEnvironment,
  parseRegistryRef,
  resolveRegistryArtifact,
  validateGitRef,
  validateGitUrl,
} from "../../registry/resolve";
import type { ParsedGitRef } from "../../registry/types";
import { pullBundle } from "./git-pull";
import type { SourceLockData, SyncOptions } from "./install-types";
import { buildInstallCacheDir, detectStashRoot, isDirectory } from "./provider-utils";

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

function listShown(items: string[]): string {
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

export interface GitUpstreamState {
  hasRemote: boolean;
  upstream?: string;
  ahead: number;
  behind: number;
}

/** Fetch and classify the current branch against its upstream without changing the worktree. */
export function inspectGitUpstream(repoDir: string, credential?: string): GitUpstreamState {
  const remotes = runGit(["-C", repoDir, "remote"]);
  if (remotes.status !== 0) throw new UsageError(`Cannot inspect Git remotes at ${repoDir}: ${remotes.stderr.trim()}`);
  if (!remotes.stdout.trim()) return { hasRemote: false, ahead: 0, behind: 0 };

  const fetch = runGit(["-C", repoDir, "fetch", "--prune"], {
    timeout: 120_000,
    env: gitCredentialEnvironment(credential),
  });
  if (fetch.status !== 0) throw new UsageError(`Cannot refresh Git target at ${repoDir}: ${fetch.stderr.trim()}`);
  const upstream = runGit(["-C", repoDir, "rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"]);
  if (upstream.status !== 0 || !upstream.stdout.trim()) {
    throw new UsageError(`Git target at ${repoDir} has a remote but no upstream branch; configure one before writing.`);
  }
  const relation = gitRelation(repoDir, upstream.stdout.trim());
  return { hasRemote: true, upstream: upstream.stdout.trim(), ...relation };
}

/**
 * Verify the actually-cloned HEAD matches the revision resolved before the
 * clone ran. This is a presence/identity check only — full
 * content-digest verification across install/update is separate, larger
 * scope work. `expectedRevision` may be an annotated tag's OBJECT id (which
 * `git ls-remote` reports, distinct from the commit it points to), so the
 * comparison peels it (`^{commit}`) before comparing against HEAD; a plain
 * commit SHA peels to itself.
 */
export function verifyClonedRevision(cloneDir: string, url: string, expectedRevision: string | undefined): void {
  if (!expectedRevision) {
    // `resolveGitArtifact` (registry/resolve.ts) throws when it cannot resolve
    // a revision via `git ls-remote`, so a plain git install never reaches
    // this call with `undefined` — treat it as a bug, not a silently-skipped
    // check that would defeat the post-clone integrity verification.
    throw new UsageError(`No revision was resolved from ${url}; refusing to install without a verifiable checkout.`);
  }
  const head = runGit(["-C", cloneDir, "rev-parse", "HEAD"]);
  if (head.status !== 0 || !head.stdout.trim()) {
    throw new UsageError(`Failed to read cloned HEAD at ${cloneDir}: ${head.stderr.trim() || "rev-parse failed"}`);
  }
  const actual = head.stdout.trim();
  const peeled = runGit(["-C", cloneDir, "rev-parse", `${expectedRevision}^{commit}`]);
  const expectedCommit = peeled.status === 0 ? peeled.stdout.trim() : expectedRevision;
  if (actual !== expectedCommit) {
    throw new UsageError(
      `Cloned HEAD ${actual} at ${cloneDir} does not match the revision resolved from ${url} (${expectedRevision}); refusing to install a mismatched checkout.`,
    );
  }
}

function gitRelation(repoDir: string, target: string): { ahead: number; behind: number } {
  const result = runGit(["-C", repoDir, "rev-list", "--left-right", "--count", `HEAD...${target}`]);
  const match = result.stdout.trim().match(/^(\d+)\s+(\d+)$/);
  if (result.status !== 0 || !match) {
    throw new UsageError(`Cannot compare Git history at ${repoDir}: ${result.stderr.trim() || "unknown relation"}`);
  }
  return { ahead: Number(match[1]), behind: Number(match[2]) };
}

/**
 * Whether a requested ref is a full commit hash rather than a branch or tag.
 *
 * Only the unambiguous 40-hex (SHA-1) and 64-hex (SHA-256) forms count. An
 * abbreviated hash is indistinguishable from a legal branch name, so it stays
 * on the `--branch` path where git itself reports the mismatch.
 */
export function isCommitSha(ref: string): boolean {
  return /^[0-9a-f]{40}$/i.test(ref) || /^[0-9a-f]{64}$/i.test(ref);
}

/**
 * Move a fully materialized directory into place. POSIX cannot rename over a
 * non-empty directory, so the old one is renamed aside first and restored if
 * the second rename fails; the destination is missing for one syscall at most.
 */
function replaceDirectory(stagedDir: string, destination: string): void {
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

/**
 * Materialize a Git install ref (`akm bundle add github:owner/repo` or
 * `akm bundle add git:url`) through the clone and strip pipeline.
 */
export async function syncGitRef(ref: string, options?: SyncOptions): Promise<SourceLockData> {
  const parsed = parseRegistryRef(ref);
  if (parsed.source === "github") {
    const githubRef: ParsedGitRef = {
      source: "git",
      ref: parsed.ref,
      id: parsed.id,
      url: `https://github.com/${parsed.owner}/${parsed.repo}.git`,
      requestedRef: parsed.requestedRef,
    };
    const result = await doSyncGit(githubRef, options);
    return { ...result, source: "github" };
  }
  if (parsed.source !== "git") {
    throw new UsageError(`syncGitRef requires a git: or github: ref, got "${ref}"`);
  }
  return doSyncGit(parsed, options);
}

async function doSyncGit(parsed: ParsedGitRef, options?: SyncOptions): Promise<SourceLockData> {
  validateGitUrl(parsed.url);
  if (parsed.requestedRef) validateGitRef(parsed.requestedRef);
  const resolved = await resolveRegistryArtifact(parsed, { gitCredential: options?.credential });
  const syncedAt = new Date().toISOString();
  if (options?.writable && options.writableRoot) {
    return syncExistingWritableCheckout(
      parsed,
      resolved,
      options.writableRoot,
      syncedAt,
      options.writableRequiredRoots,
      options.credential,
    );
  }
  const cacheDir = buildInstallCacheDir(
    getRegistryCacheDir(),
    parsed.source,
    parsed.id,
    options?.writable ? "writable" : resolved.resolvedRevision,
  );
  const cloneDir = path.join(cacheDir, "clone");
  const extractedDir = path.join(cacheDir, "extracted");

  // Cache hit. Writable installs must remain real checkouts so every mutation
  // can be committed; an older extracted snapshot is not eligible.
  if (isDirectory(extractedDir) && (!options?.writable || isDirectory(path.join(extractedDir, ".git")))) {
    if (options?.writable) {
      return syncExistingWritableCheckout(
        parsed,
        resolved,
        detectStashRoot(extractedDir),
        syncedAt,
        options.writableRequiredRoots,
        options.credential,
      );
    }
    try {
      if (options?.force) {
        throw new Error("refresh read-only snapshot");
      }
      const stashRoot = detectStashRoot(extractedDir);
      if (stashRoot) {
        return {
          id: resolved.id,
          source: resolved.source,
          ref: resolved.ref,
          artifactUrl: resolved.artifactUrl,
          resolvedVersion: resolved.resolvedVersion,
          resolvedRevision: resolved.resolvedRevision,
          contentDir: stashRoot,
          cacheDir,
          extractedDir,
          writable: options?.writable,
          syncedAt,
        };
      }
    } catch {
      // Cache invalid, re-clone
    }
  }

  const cacheExisted = fs.existsSync(cacheDir);
  fs.mkdirSync(cacheDir, { recursive: true });
  fs.rmSync(cloneDir, { recursive: true, force: true });

  let stashRoot: string;
  try {
    // `git clone --branch` accepts only a branch or tag name, never a raw commit
    // hash — so pinning an install to a commit (`#<40-hex-sha>`, which
    // parseGithubShorthand/parseGitUrl accept and validateGitRef allows) made the
    // clone fail outright. A commit pin needs a full clone followed by a
    // checkout of that revision; `--depth 1` cannot fetch an arbitrary commit
    // either, so the read-only shallow optimization is skipped in that case.
    const pinnedCommit = parsed.requestedRef !== undefined && isCommitSha(parsed.requestedRef);
    const cloneArgs = ["clone"];
    if (!options?.writable && !pinnedCommit) cloneArgs.push("--depth", "1");
    if (parsed.requestedRef && !pinnedCommit) {
      cloneArgs.push("--branch", parsed.requestedRef);
    }
    cloneArgs.push(parsed.url, cloneDir);

    const cloneResult = runGit(cloneArgs, {
      timeout: 120_000,
      env: gitCredentialEnvironment(options?.credential),
    });
    if (cloneResult.status !== 0) {
      throw new Error(classifyCloneFailure(parsed.url, cloneResult.stderr, cloneResult.error));
    }

    if (pinnedCommit) {
      const checkout = runGit(["-C", cloneDir, "checkout", "--detach", parsed.requestedRef!], { timeout: 120_000 });
      if (checkout.status !== 0) {
        throw new Error(
          `Could not check out commit ${parsed.requestedRef} from ${parsed.url}: ${checkout.stderr.trim() || "unknown git error"}`,
        );
      }
    }

    // `resolved.resolvedRevision` was resolved via a SEPARATE
    // `git ls-remote` round-trip before this clone ran (resolveGitArtifact /
    // resolveGithubArtifact in registry/resolve.ts) and was never checked
    // against what actually got cloned. Verify it now, while `.git` still
    // exists (the read-only branch below strips it).
    verifyClonedRevision(cloneDir, parsed.url, resolved.resolvedRevision);

    if (options?.writable) {
      const branch = runGit(["-C", cloneDir, "branch", "--show-current"]);
      if (branch.status !== 0 || !branch.stdout.trim()) {
        throw new UsageError("Writable Git installs require a branch ref; tags and detached revisions are read-only.");
      }
      replaceDirectory(cloneDir, extractedDir);
    } else {
      // Read-only installs are immutable snapshots and do not retain Git metadata.
      fs.rmSync(path.join(cloneDir, ".git"), { recursive: true, force: true });
      replaceDirectory(cloneDir, extractedDir);
    }

    stashRoot = detectStashRoot(extractedDir);
  } catch (err) {
    fs.rmSync(cloneDir, { recursive: true, force: true });
    try {
      if (!cacheExisted) fs.rmSync(cacheDir, { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    throw err;
  }

  return {
    id: resolved.id,
    source: resolved.source,
    ref: resolved.ref,
    artifactUrl: resolved.artifactUrl,
    resolvedVersion: resolved.resolvedVersion,
    resolvedRevision: resolved.resolvedRevision,
    contentDir: stashRoot,
    cacheDir,
    extractedDir,
    writable: options?.writable,
    syncedAt,
  };
}

/**
 * Bring an existing writable install's checkout up to date in place ({@link pullBundle}), after checking it is the
 * checkout of the requested repository. The configured content roots must survive the update.
 */
export function syncExistingWritableCheckout(
  parsed: ParsedGitRef,
  resolved: Awaited<ReturnType<typeof resolveRegistryArtifact>>,
  contentRoot: string,
  syncedAt: string,
  requiredRoots: readonly string[] = [],
  credential?: string,
): SourceLockData {
  const root = path.resolve(contentRoot);
  const repoResult = runGit(["-C", root, "rev-parse", "--show-toplevel"]);
  if (repoResult.status !== 0 || !repoResult.stdout.trim()) {
    throw new UsageError(
      `Writable Git install at ${root} is not a checkout; refusing to replace it because it may contain local work.`,
    );
  }
  const repoDir = path.resolve(repoResult.stdout.trim());
  if (!isWithin(root, repoDir)) {
    throw new UsageError(`Writable Git content root ${root} resolves outside its checkout at ${repoDir}.`);
  }

  const origin = comparableRemoteUrl(repoDir, "origin");
  if (origin === undefined || origin !== comparableRemoteUrl(repoDir, parsed.url)) {
    throw new UsageError(
      `Writable Git install at ${root} points at a different origin; refusing to update or replace the checkout.`,
    );
  }

  const rootsToPreserve = [...new Set([root, ...requiredRoots.map((candidate) => path.resolve(candidate))])];
  for (const requiredRoot of rootsToPreserve) {
    if (!isWithin(requiredRoot, repoDir)) {
      throw new UsageError(`Configured Git root ${requiredRoot} resolves outside ${repoDir}.`);
    }
  }
  const pulled = pullBundle({
    name: parsed.id,
    repoDir,
    writable: true,
    ref: parsed.requestedRef,
    env: gitCredentialEnvironment(credential),
    contentRoots: rootsToPreserve,
  });
  const head = runGit(["-C", repoDir, "rev-parse", "HEAD"]);
  return {
    id: resolved.id,
    source: resolved.source,
    ref: resolved.ref,
    artifactUrl: resolved.artifactUrl,
    resolvedVersion: resolved.resolvedVersion,
    resolvedRevision: head.status === 0 ? head.stdout.trim() : resolved.resolvedRevision,
    contentDir: root,
    cacheDir: repoDir,
    extractedDir: repoDir,
    writable: true,
    syncedAt,
    pulled,
  };
}

export function cloneRepo(
  cloneUrl: string,
  ref: string | null,
  destDir: string,
  writable = false,
  credential?: string,
): void {
  // Stage the clone into a sibling temp dir so that a failed clone never
  // destroys a previously-valid destDir (e.g. when the remote is temporarily
  // unreachable and we have a valid cached copy).
  const tmpDir = `${destDir}.tmp-${randomBytes(4).toString("hex")}`;

  const args = ["clone"];
  if (!writable) args.push("--depth", "1");
  if (ref) args.push("--branch", ref);
  args.push(cloneUrl, tmpDir);

  const result = runGit(args, { timeout: 120_000, env: gitCredentialEnvironment(credential) });
  if (result.status !== 0) {
    // Clean up the (possibly partial) temp dir but leave destDir untouched.
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw new Error(classifyCloneFailure(cloneUrl, result.stderr, result.error));
  }

  try {
    if (!writable) {
      // Remove .git directory — we only need the working tree for read-only stashes
      const gitDir = path.join(tmpDir, ".git");
      if (fs.existsSync(gitDir)) fs.rmSync(gitDir, { recursive: true, force: true });
    }

    replaceDirectory(tmpDir, destDir);
  } catch (err) {
    // Post-clone steps failed — clean up the temp dir to avoid orphaned dirs.
    fs.rmSync(tmpDir, { recursive: true, force: true });
    throw err;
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
