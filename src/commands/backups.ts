// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { hasErrnoCode } from "../core/common";
import { UsageError } from "../core/errors";
import { DURATION_UNITS, parseDuration } from "../core/time";
import { sizeOfPath } from "./health/data-dir-usage";

export const DEFAULT_BACKUP_AGE = "30d";

export interface BackupFolderPrune {
  /** The folder under `backups/` (`tasks`, `asset-engine-keys`, ...). */
  folder: string;
  /** Entries removed, or that would be under `dryRun`. */
  count: number;
  bytes: number;
  /** Entries left in the folder, the newest among them. */
  kept: number;
}

export type BackupsPruneResult = {
  dryRun: boolean;
  olderThan: string;
  /** Entries modified before this moment were eligible. */
  cutoff: string;
  count: number;
  bytes: number;
  folders: BackupFolderPrune[];
};

/**
 * Remove the entries of each folder under `<dataDir>/backups/` last modified before `now - olderThanMs`, except the
 * newest entry of each folder. Backups are only ever written (`akm migrate apply` and `akm upgrade` copy a file in
 * before they rewrite it); nothing reads an old one back, so the newest stays as the latest rollback point.
 */
export function pruneBackups(options: {
  dataDir: string;
  olderThan?: string;
  dryRun?: boolean;
  now?: number;
}): BackupsPruneResult {
  const olderThan = options.olderThan ?? DEFAULT_BACKUP_AGE;
  const age = parseDuration(olderThan, DURATION_UNITS);
  if (age === null) {
    throw new UsageError(
      `Invalid --older-than "${olderThan}". Use a duration like 30d, 12h, or 3M.`,
      "INVALID_FLAG_VALUE",
    );
  }
  const dryRun = options.dryRun === true;
  const cutoff = (options.now ?? Date.now()) - age;
  const root = path.join(options.dataDir, "backups");
  const folders: BackupFolderPrune[] = [];
  let top: fs.Dirent[] = [];
  try {
    top = fs.readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory());
  } catch (error) {
    if (!hasErrnoCode(error, "ENOENT")) throw error;
  }
  for (const { name: folder } of top.sort((a, b) => a.name.localeCompare(b.name))) {
    const entries = fs
      .readdirSync(path.join(root, folder))
      .map((name) => ({ name, mtime: fs.lstatSync(path.join(root, folder, name)).mtimeMs }))
      .sort((a, b) => a.mtime - b.mtime || a.name.localeCompare(b.name));
    const old = entries.slice(0, -1).filter((entry) => entry.mtime < cutoff);
    let bytes = 0;
    for (const { name } of old) {
      const target = path.join(root, folder, name);
      bytes += sizeOfPath(target, { remaining: Number.POSITIVE_INFINITY }).bytes;
      if (!dryRun) fs.rmSync(target, { recursive: true, force: true });
    }
    if (old.length) folders.push({ folder, count: old.length, bytes, kept: entries.length - old.length });
  }
  return {
    dryRun,
    olderThan,
    cutoff: new Date(cutoff).toISOString(),
    count: folders.reduce((sum, f) => sum + f.count, 0),
    bytes: folders.reduce((sum, f) => sum + f.bytes, 0),
    folders,
  };
}
