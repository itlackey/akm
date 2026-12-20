// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * File helpers more than one step uses: walking a bundle root's files without leaving it, and replacing or creating
 * files under a backup, durably, never over a file that changed since it was planned.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ConfigError } from "../core/errors";

export interface TaskFileRoot {
  readonly bundleId: string;
  readonly root: string;
  readonly bundleRoot?: string;
  readonly writable: boolean;
  readonly layout?: "akm-stash" | "akm-task";
}

export function migrationError(detail: string): ConfigError {
  return new ConfigError(`Task migration failed: ${detail}`, "INVALID_CONFIG_FILE");
}

export function contained(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === "" || (!relative.startsWith("..") && !path.isAbsolute(relative));
}

function realDirectory(filePath: string): string {
  const stat = fs.lstatSync(filePath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw migrationError(`${filePath} must be a real directory.`);
  return fs.realpathSync(filePath);
}

/**
 * Visit every file ending in `extension` under `directory`, depth first in name
 * order, never leaving the root's own bundle. A symbolic link is not followed:
 * `onLink` says what it means (a task migration refuses one, an asset migration
 * reads one that leads to a file and never rewrites it).
 */
export function walkRootFiles(
  root: TaskFileRoot,
  directory: string,
  extension: string,
  onLink: (link: string) => void,
  visit: (file: string, parent: string) => void,
): void {
  const physicalRoot = realDirectory(root.root);
  const physicalBundleRoot = realDirectory(root.bundleRoot ?? root.root);
  if (!contained(physicalBundleRoot, physicalRoot)) {
    throw migrationError(`${root.root} resolves outside bundle ${root.bundleId}.`);
  }

  const walk = (current: string): void => {
    const physicalDirectory = fs.realpathSync(current);
    if (!contained(physicalRoot, physicalDirectory)) {
      throw migrationError(`${current} resolves outside bundle ${root.bundleId}.`);
    }
    for (const entry of fs.readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const candidate = path.join(current, entry.name);
      if (entry.isSymbolicLink()) {
        onLink(candidate);
        continue;
      }
      if (entry.isDirectory()) {
        walk(candidate);
        continue;
      }
      if (entry.isFile() && entry.name.endsWith(extension)) visit(candidate, current);
    }
  };
  walk(directory);
}

export function taskFileBackupPath(backupRoot: string, filePath: string): string {
  const digest = crypto.createHash("sha256").update(path.resolve(filePath)).digest("hex").slice(0, 16);
  return path.join(backupRoot, "files", `${digest}-${path.basename(filePath)}`);
}

/** Directory fsync where the platform supports it; the file fsync and rename below hold either way. */
export function fsyncDirectory(directory: string): void {
  if (process.platform === "win32") return;
  try {
    const fd = fs.openSync(directory, "r");
    try {
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "ENOTSUP" && code !== "EISDIR" && code !== "EPERM") throw cause;
  }
}

function writeDurable(filePath: string, bytes: Buffer, mode: number, exclusive = false): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const fd = fs.openSync(filePath, exclusive ? "wx" : "w", mode);
  try {
    fs.writeFileSync(fd, bytes);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.chmodSync(filePath, mode);
  fsyncDirectory(path.dirname(filePath));
}

function replaceAtomically(filePath: string, bytes: Buffer, mode: number): void {
  const temporary = path.join(path.dirname(filePath), `.${path.basename(filePath)}.migrate-${crypto.randomUUID()}`);
  try {
    writeDurable(temporary, bytes, mode, true);
    fs.renameSync(temporary, filePath);
    fsyncDirectory(path.dirname(filePath));
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

/** A file to replace: its path, its bytes before and after, and its mode. */
export interface FileReplacement {
  readonly filePath: string;
  readonly before: Buffer;
  readonly after: Buffer;
  readonly mode: number;
}

/** Whether the file on disk holds exactly `bytes` now; a file that cannot be read holds nothing. */
function holds(filePath: string, bytes: Buffer): boolean {
  try {
    return fs.readFileSync(filePath).equals(bytes);
  } catch {
    return false;
  }
}

/**
 * Replace each file with its new bytes. A file whose bytes are no longer the
 * ones it was planned from (an editor or a bundle sync wrote it since) is a
 * conflict: it is neither backed up nor replaced, and the paths are returned.
 * The bytes are checked before the backup and again immediately before the
 * file is replaced, so a backup is always what was replaced. Every original is
 * backed up under `backupRoot` before any file is touched, and a failed replace
 * restores the files already replaced from those backups, except one that has
 * changed since it was replaced, which is left as it is and named.
 */
export function replaceFilesWithBackups(
  changes: readonly FileReplacement[],
  backupRoot: string,
): { readonly replaced: readonly string[]; readonly conflicts: readonly string[] } {
  const conflicts: string[] = [];
  const backedUp: FileReplacement[] = [];
  for (const change of changes) {
    if (!holds(change.filePath, change.before)) {
      conflicts.push(change.filePath);
      continue;
    }
    writeDurable(taskFileBackupPath(backupRoot, change.filePath), change.before, change.mode, true);
    backedUp.push(change);
  }
  const replaced: FileReplacement[] = [];
  try {
    for (const change of backedUp) {
      if (!holds(change.filePath, change.before)) {
        fs.rmSync(taskFileBackupPath(backupRoot, change.filePath), { force: true });
        conflicts.push(change.filePath);
        continue;
      }
      replaceAtomically(change.filePath, change.after, change.mode);
      replaced.push(change);
    }
  } catch (cause) {
    const unrestored: string[] = [];
    for (const change of [...replaced].reverse()) {
      if (holds(change.filePath, change.after)) {
        replaceAtomically(
          change.filePath,
          fs.readFileSync(taskFileBackupPath(backupRoot, change.filePath)),
          change.mode,
        );
      } else {
        unrestored.push(change.filePath);
      }
    }
    if (unrestored.length === 0) throw cause;
    throw new Error(
      `${cause instanceof Error ? cause.message : String(cause)}; not restored from the backup, because it changed after it was replaced: ${unrestored.join(", ")}`,
      { cause },
    );
  }
  return { replaced: replaced.map((change) => change.filePath), conflicts };
}

/**
 * Create each file with its bytes, under its own name and never over a file: one that exists by the time it is
 * written is a conflict, left as it is, and named.
 */
export function createFiles(
  files: readonly { readonly filePath: string; readonly after: Buffer; readonly mode: number }[],
): {
  readonly created: readonly string[];
  readonly conflicts: readonly string[];
} {
  const created: string[] = [];
  const conflicts: string[] = [];
  for (const file of files) {
    try {
      writeDurable(file.filePath, file.after, file.mode, true);
      created.push(file.filePath);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
      conflicts.push(file.filePath);
    }
  }
  return { created, conflicts };
}

/** Publish the new file before removing the old one, with the original durably backed up. */
export function moveFileWithBackup(
  file: FileReplacement & { readonly targetPath: string },
  backupRoot: string,
): "moved" | "source-changed" | "target-conflict" {
  const { filePath, targetPath, before, after, mode } = file;
  const matches = (file: string, bytes: Buffer): boolean => {
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() === true && fs.realpathSync(file) === file && holds(file, bytes);
  };
  if (!matches(filePath, before)) return "source-changed";
  const backup = taskFileBackupPath(backupRoot, filePath);
  writeDurable(backup, before, mode, true);

  const directory = path.dirname(targetPath);
  const temporary = path.join(directory, `.${path.basename(targetPath)}.migrate-${crypto.randomUUID()}`);
  try {
    writeDurable(temporary, after, mode, true);
    fs.linkSync(temporary, targetPath);
    fsyncDirectory(directory);
  } catch (cause) {
    if ((cause as NodeJS.ErrnoException).code !== "EEXIST") throw cause;
    fs.rmSync(backup);
    return "target-conflict";
  } finally {
    fs.rmSync(temporary, { force: true });
  }

  if (!matches(targetPath, after)) return "target-conflict";
  if (!matches(filePath, before)) return "source-changed";
  fs.unlinkSync(filePath);
  fsyncDirectory(path.dirname(filePath));
  return "moved";
}
