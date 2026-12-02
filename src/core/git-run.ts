// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SpawnSyncOptionsWithStringEncoding, SpawnSyncReturns } from "node:child_process";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { redactUrlCredentials } from "./redaction";
import { warn } from "./warn";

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

/** The commit the branch at `head` left `upstream` (such as `@{u}`) at, as git's reflog of the upstream records it. */
export function forkPoint(repoDir: string, upstream: string, head: string): string {
  return runGit(["-C", repoDir, "merge-base", "--fork-point", upstream, head]).stdout.trim();
}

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
  const fork = forkPoint(repoDir, "@{u}", head);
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
 * Run one step that writes the working tree onto `upstream`, once the ignored local files in its way are moved aside. A
 * step that fails is aborted only when akm started it: none was in progress before it (the caller checks), and its
 * target is `upstream`.
 */
function integrateBy(
  repoDir: string,
  upstream: string,
  step: { doing: string; done: string; args: string[] },
): Integration {
  const cleared = moveIgnoredFilesAside(repoDir, upstream);
  if ("blocked" in cleared) return { blocked: `${step.doing} ${cleared.blocked}; the branch was left where it was` };
  warnDisplaced(repoDir, cleared.displaced);
  const cause = whyFailed(repoDir, upstream, runGit(["-C", repoDir, ...step.args]));
  return cause ? { blocked: `${step.doing} ${cause}; the branch was left where it was` } : { integrated: step.done };
}

/** An ignored local file that was in the way of a step that writes the working tree. */
export interface DisplacedFile {
  /** Its path in the repository. */
  path: string;
  /** Where it was moved; absent when its bytes equalled the incoming file's, so it was deleted. */
  movedTo?: string;
}

/**
 * Clear the ignored local files that moving the working tree from HEAD to `target` would overwrite. One with the same
 * bytes as the incoming file is deleted: nothing is lost. Any other is moved to `$GIT_DIR/akm/displaced/<path>.<UTC
 * time>`, never beside itself: a renamed `.env` no longer matches its ignore rule, and the next sync would commit it.
 * `blocked` says why the files could not be listed or moved; files moved before a failure are named there.
 */
export function moveIgnoredFilesAside(
  repoDir: string,
  target: string,
): { displaced?: DisplacedFile[] } | { blocked: string } {
  const inTheWay = ignoredFilesInTheWay(repoDir, target);
  if ("blocked" in inTheWay) return inTheWay;
  if (inTheWay.files.length === 0) return {};
  const gitPath = runGit(["-C", repoDir, "rev-parse", "--git-path", "akm/displaced"]);
  if (gitPath.status !== 0) return { blocked: `could not find the git directory (${errorOf(gitPath)})` };
  const displacedDir = path.resolve(repoDir, gitPath.stdout.trim());
  const stamp = new Date().toISOString().replace(/[-:]/g, "");
  const displaced: DisplacedFile[] = [];
  for (const file of inTheWay.files) {
    try {
      displaced.push(moveAside(repoDir, target, file, path.join(displacedDir, `${file}.${stamp}`)));
    } catch (error) {
      // The error's code, not its message: the message repeats the paths this one already names.
      const why = (error as NodeJS.ErrnoException).code ?? String(error);
      const before = displaced.length > 0 ? `; already ${describeDisplaced(displaced)}` : "";
      return { blocked: `could not move the ignored local file ${file} out of the way (${why})${before}` };
    }
  }
  return { displaced };
}

/** The one warning for the ignored local files a step in `repoDir` moved aside or deleted. */
export function warnDisplaced(repoDir: string, displaced: DisplacedFile[] | undefined): void {
  if (displaced) warn(`warning: ${repoDir}: ignored local files were in the way: ${describeDisplaced(displaced)}`);
}

function describeDisplaced(displaced: DisplacedFile[]): string {
  return displaced
    .map((file) =>
      file.movedTo ? `moved ${file.path} to ${file.movedTo}` : `deleted ${file.path} (same bytes as the incoming file)`,
    )
    .join("; ");
}

/** Delete `file` when it holds exactly the bytes `target` has there; otherwise move it to `movedTo`. Throws on failure. */
function moveAside(repoDir: string, target: string, file: string, movedTo: string): DisplacedFile {
  const from = path.join(repoDir, file);
  const incoming = runGit(["-C", repoDir, "rev-parse", "--verify", "--quiet", `${target}:${file}`]).stdout.trim();
  const local = runGit(["-C", repoDir, "hash-object", "--no-filters", "--", file]);
  if (incoming && local.status === 0 && local.stdout.trim() === incoming) {
    // asset-io: install
    fs.rmSync(from);
    return { path: file };
  }
  // asset-io: install
  fs.mkdirSync(path.dirname(movedTo), { recursive: true });
  // asset-io: install
  fs.renameSync(from, movedTo);
  return { path: file, movedTo };
}

/**
 * The ignored local files that moving the working tree from HEAD to `target` would overwrite, or why they could not be
 * listed: the paths it changes that are on disk and ignored. check-ignore without `--no-index` leaves out tracked
 * paths, which every step updates safely.
 */
function ignoredFilesInTheWay(repoDir: string, target: string): { files: string[] } | { blocked: string } {
  const changed = runGit(["-C", repoDir, "diff", "--name-only", "-z", "HEAD", target]);
  if (changed.status !== 0) return { blocked: `could not check for ignored local files (${errorOf(changed)})` };
  const check = runGit(["-C", repoDir, "check-ignore", "-z", "--stdin"], { input: changed.stdout });
  // check-ignore exits 1 when nothing is ignored; any other failure must not pass for that.
  if (check.status !== 0 && check.status !== 1) {
    return { blocked: `could not check for ignored local files (${errorOf(check)})` };
  }
  return {
    files: check.stdout
      .split("\0")
      // asset-io: bundle-root ignored local file probe
      .filter((file) => file && fs.existsSync(path.join(repoDir, file))),
  };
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
  return run.stderr?.trim() || run.stdout?.trim() || (run.signal ? `killed by ${run.signal}` : "unknown error");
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
