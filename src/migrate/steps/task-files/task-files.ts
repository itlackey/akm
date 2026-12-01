// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Filesystem boundary for the task-source migration: every task file under a
 * bundle's task directory, whatever version it declares, planned to task
 * source v4 and written back under one backup. The version-specific work is
 * the pure planner `src/migrate/steps/task-files/task-to-v4.ts`, which only this
 * migration runs — the runtime reads only task source v4; this module only
 * walks directories, snapshots bytes, and replaces files.
 */

import fs from "node:fs";
import path from "node:path";
import { parseTaskSourceV4 } from "../../../tasks/source/task-source-v4";
import { migrationError, replaceFilesWithBackups, type TaskFileRoot, walkRootFiles } from "../../files";
import {
  planTaskToV4File,
  type TaskToV4Changed,
  type TaskToV4FileInput,
  type TaskToV4MigrationPlan,
  taskToV4PlanFromOutcomes,
} from "./task-to-v4";

export interface AppliedTaskFilesPlan {
  readonly changed: readonly string[];
  /** Files that changed after they were planned: left as they now are. */
  readonly conflicts: readonly string[];
}

function isWritable(filePath: string): boolean {
  try {
    fs.accessSync(filePath, fs.constants.W_OK);
    return true;
  } catch {
    return false;
  }
}

function walkTasks(root: TaskFileRoot, tasksDir: string, out: TaskToV4FileInput[]): void {
  walkRootFiles(
    root,
    tasksDir,
    ".yml",
    (link) => {
      throw migrationError(`task migration does not follow symbolic link ${link}.`);
    },
    (candidate, directory) => {
      const stat = fs.lstatSync(candidate);
      const mode = stat.mode & 0o777;
      out.push({
        filePath: candidate,
        bytes: fs.readFileSync(candidate),
        mode,
        writable: root.writable,
        onDiskWritable: isWritable(candidate) && isWritable(directory) && (mode & 0o222) !== 0,
      });
    },
  );
}

/** Every `.yml` under each root's task directory, as planner input. Read-only. */
export function inspectTaskFiles(roots: readonly TaskFileRoot[]): TaskToV4FileInput[] {
  const files: TaskToV4FileInput[] = [];
  for (const root of [...roots].sort((a, b) => a.bundleId.localeCompare(b.bundleId))) {
    const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
    try {
      const stat = fs.lstatSync(tasksDir);
      if (stat.isSymbolicLink()) throw migrationError(`task migration does not follow symbolic link ${tasksDir}.`);
      if (!stat.isDirectory()) throw migrationError(`${tasksDir} must be a directory.`);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === "ENOENT") continue;
      throw cause;
    }
    walkTasks(root, tasksDir, files);
  }
  return files.sort((a, b) => a.filePath.localeCompare(b.filePath));
}

/** Plan a complete, stable file set; input order cannot change the result. */
export function planTaskFilesMigration(inputs: readonly TaskToV4FileInput[]): TaskToV4MigrationPlan {
  return taskToV4PlanFromOutcomes(inputs.map(planTaskToV4File));
}

/**
 * Write every `changed` file in its v4 shape. Each emitted document is
 * re-parsed by the runtime v4 parser first, so nothing the runtime cannot
 * read reaches disk; the replacement is {@link replaceFilesWithBackups}.
 * Blocked files are left alone.
 */
export function applyTaskFilesPlan(
  plan: TaskToV4MigrationPlan,
  options: { readonly backupRoot: string },
): AppliedTaskFilesPlan {
  const changes = plan.files.filter((file): file is TaskToV4Changed => file.status === "changed");
  for (const change of changes) {
    parseTaskSourceV4({
      yaml: change.after.toString("utf8"),
      filePath: change.filePath,
    });
  }
  const { replaced, conflicts } = replaceFilesWithBackups(changes, options.backupRoot);
  return { changed: replaced, conflicts };
}
