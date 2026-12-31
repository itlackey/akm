// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Incremental dir-staleness engine.
 *
 * Decides, per stash directory, whether the directory's indexed rows are still
 * fresh relative to what is on disk — so an incremental `akm index` run can
 * skip unchanged directories instead of regenerating their metadata.
 *
 * Everything is decided from one stat of each walked file (`computeDirFingerprint`) and the `index_dir_state` row of
 * the directory's last scan (`getIndexDirState`): the fingerprint it had then, the stat of each file, and how many rows
 * it left. No row of the index and no file is read for it.
 *
 * `getCachedDirState` is the pre-drain gate (#900): a directory whose walked
 * fingerprint still matches its row is skipped before any file is read. In a
 * directory that did change, `unchangedFileRefs` names the files that did not,
 * which are not read either.
 *
 * Every akm on a machine shares the index (the `akm` on PATH, the copy each harness plugin bundles), and each skips a
 * directory whose row holds the hash it computes. So the hash holds only what published akms put in it (the bundle's
 * variant and the stat of each file the adapter lists), and what filed the rows is beside it in the row
 * (`directoryVariant`): this akm reads again a directory another variant filed, writes the same hash, and the other
 * akm goes on skipping it. A release that changes which files an adapter lists for a directory changes that
 * directory's hash, and each version then reads it after the other.
 */

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { compareCodePoints } from "../../core/common";
import type { Database } from "../../storage/database";
import { getStoredEntriesInDirectory } from "../../storage/repositories/index-entries-repository";
import type { IndexDirState } from "../../storage/repositories/index-entry-types";
import type { StashFile } from "./metadata";

/**
 * Reasons a directory is considered stale (or freshly unchanged). A subset of
 * the indexer's broader `DirScanReason` — only the kinds the staleness engine
 * itself produces.
 */
export type DirStaleReason = {
  kind:
    | "unchanged"
    | "unchanged-precheck"
    | "index-context-changed"
    | "no-previous-rows"
    | "cached-zero-row-state"
    | "mtime-changed"
    | "file-set-changed";
  detail?: string;
};

export interface DirFingerprint {
  /**
   * sha256 over the bundle's variant and each file's `(basename, size, mtimeNs, ctimeNs)`, sorted. The column it
   * persists to is still named `file_set_hash` for schema stability.
   */
  fileSetHash: string;
  /** Newest mtime in the directory. Diagnostic only — the digest above decides. */
  fileMtimeMaxMs: number;
  /** What the digest covers, by basename, for each file that could be read ({@link unchangedFileRefs}). */
  fileStats: Record<string, string>;
  /** Whether a file is a symbolic link, or could not be looked at. */
  symlinked: boolean;
}

/**
 * Pre-drain gate (#900). A directory whose walked-set fingerprint matches its
 * persisted row cannot recognize differently than last time, so it is skipped
 * before `drainDirDocuments` reads a single file. `undefined`: it has to be scanned.
 */
export function getCachedDirState(
  last: IndexDirState | undefined,
  fingerprint: DirFingerprint,
  indexVariant: string,
): DirStaleReason | undefined {
  if (last?.rowCount === undefined || last.fileSetHash !== fingerprint.fileSetHash) return undefined;
  if (last.indexVariant !== indexVariant) return undefined;
  return last.rowCount > 0 ? { kind: "unchanged-precheck" } : { kind: "cached-zero-row-state", detail: last.reason };
}

/** Why a directory is scanned, from what its last scan recorded and what is there now. */
export function dirChange(
  last: IndexDirState | undefined,
  fingerprint: DirFingerprint,
  indexVariant: string,
): DirStaleReason {
  if (!last?.rowCount) return { kind: "no-previous-rows", detail: last ? `cached=${last.reason}` : undefined };
  const before = last.fileStats;
  if (!before || last.indexVariant !== indexVariant) return { kind: "index-context-changed", detail: indexVariant };
  const now = Object.keys(fingerprint.fileStats);
  const had = Object.keys(before).length;
  if (had !== now.length) return { kind: "file-set-changed", detail: `${had} -> ${now.length} files` };
  const detail = now.find((name) => before[name] !== fingerprint.fileStats[name]);
  // A scan that is forced (a symbolic link, a moved bundle) may find nothing changed.
  if (detail === undefined) return { kind: "unchanged" };
  return { kind: Object.hasOwn(before, detail) ? "mtime-changed" : "file-set-changed", detail };
}

/**
 * The files of a changed directory that need no drain, each with the ref of its row: its stat is as it was at the last
 * drain under the same variant, which names the adapter, and that drain left one row of the bundle with a content hash.
 * A file with no row is drained again, for the adapter may have a warning to give about it.
 */
export function unchangedFileRefs(
  db: Database,
  dirPath: string,
  bundleId: string,
  last: IndexDirState | undefined,
  fingerprint: DirFingerprint,
  indexVariant: string,
): Map<string, string> {
  const unchanged = new Map<string, string>();
  if (!last?.fileStats || last.indexVariant !== indexVariant) return unchanged;
  const seen = new Set<string>();
  for (const { filePath, itemRef, contentHash } of getStoredEntriesInDirectory(db, dirPath, bundleId)) {
    const stat = fingerprint.fileStats[path.basename(filePath)];
    const same = stat !== undefined && stat === last.fileStats[path.basename(filePath)];
    if (seen.has(filePath)) unchanged.delete(filePath);
    else if (same && contentHash !== null) unchanged.set(filePath, itemRef);
    seen.add(filePath);
  }
  return unchanged;
}

/**
 * Raise when a release gives a file that did not change another row: another type or ref, other search text, more
 * fields. The next `akm index` then reads every directory again, once. It covers directories only: a store (a keyring,
 * a vault) has no directory, and is listed whole at every index.
 * 1 (0.10.261214): a note in a nested `skills` folder has its own ref, every file under `secrets/` is a secret, and
 * Markdown is read by a parser with the links in its text.
 */
export const INDEX_CONTENT_VERSION = 1;

/**
 * What filed one directory's rows: `bundleVariant` (the adapter and its version, which the directory's hash holds as
 * every akm computes it), `INDEX_CONTENT_VERSION`, and the stat of the file the adapter reads for every asset in the
 * directory (`describesDirectory`) when it is there, for it bears on each of their rows.
 */
export function directoryVariant(bundleVariant: string, dirPath: string, describesDirectory: string | undefined) {
  const indexVariant = `${bundleVariant}+index${INDEX_CONTENT_VERSION}`;
  if (describesDirectory === undefined) return indexVariant;
  try {
    // asset-io: state the directory scan's incremental state (principled exception 6)
    const stat = fs.statSync(path.join(dirPath, describesDirectory), { bigint: true });
    return `${indexVariant}+${describesDirectory}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`;
  } catch {
    // None there, or none the adapter could read either.
    return indexVariant;
  }
}

export function computeDirFingerprint(_dirPath: string, files: string[], bundleVariant = ""): DirFingerprint {
  // One stat per file (a second for a symbolic link, to look at its target), and
  // every field it returns that can witness a change is kept, per file, instead
  // of being collapsed into a single max.
  //
  // `Math.max` over mtimes discarded everything except the newest file, so an
  // edit to any other file landed below the max and was invisible; and mtime
  // alone is writable by ordinary tooling (`touch -r`, `rsync --times`,
  // `cp -p`, archive extraction), so a restored timestamp hid an edit outright.
  // Size catches any length-changing edit; ctime catches the rest, because
  // utimes(2) cannot hold the inode's change time back.
  //
  // This is still a heuristic: ctime also moves on metadata-only changes
  // (chmod/chown) and after copying a tree, which costs an unnecessary rescan.
  // That direction is safe — extra work, never stale content.
  const entries: string[] = [];
  const fileStats: Record<string, string> = {};
  let fileMtimeMaxMs = 0;
  let symlinked = false;
  for (const file of [...new Set(files)].sort(compareCodePoints)) {
    const name = path.basename(file);
    try {
      // `bigint: true` is the same syscall but reports nanoseconds. Millisecond
      // floats would let an edit made inside the same millisecond as the last
      // run's stat land on an identical digest.
      // asset-io: state the directory scan's incremental state (principled exception 6)
      const link = fs.lstatSync(file, { bigint: true });
      symlinked ||= link.isSymbolicLink();
      // asset-io: state the directory scan's incremental state (principled exception 6)
      const stat = link.isSymbolicLink() ? fs.statSync(file, { bigint: true }) : link;
      fileMtimeMaxMs = Math.max(fileMtimeMaxMs, Number(stat.mtimeMs));
      fileStats[name] = `${stat.size}\0${stat.mtimeNs}\0${stat.ctimeNs}`;
      entries.push(`${name}\0${fileStats[name]}`);
    } catch {
      // Unreadable or vanished: record it as such so the digest differs from
      // any run where the file could be read, forcing a rescan.
      symlinked = true;
      entries.push(`${name}\0unreadable`);
    }
  }
  const digest = createHash("sha256")
    .update([bundleVariant, ...entries].join("\n"), "utf8")
    .digest("hex");
  return { fileSetHash: digest, fileMtimeMaxMs, fileStats, symlinked };
}

export function inferZeroRowReason(
  stash: StashFile | null,
  priorReason: { kind: string; detail?: string } | undefined,
  warnings: string[],
  dirPath: string,
): string {
  const workflowNoise = warnings.some(
    (warning) => warning.startsWith("Skipped workflow ") && warning.includes(dirPath),
  );
  if (workflowNoise) return "workflow-noise";
  if (!stash || stash.entries.length === 0) return "empty-generated-set";
  return `zero-row:${priorReason?.kind ?? "unknown"}`;
}
