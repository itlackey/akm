// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The check a start makes of a task, run on each file the version 5 step converts before it is written. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isFileOrFileSymlink } from "../../../core/adapter/directory/walker";
import { checkTaskV5 } from "../../../tasks/v5/check";
import type { TaskV5RefKind } from "../../../tasks/v5/source";
import { contained, type TaskFileRoot } from "../../files";

/** The task ref a file under a root's task directory has. */
export function taskRefOf(root: TaskFileRoot, filePath: string): string {
  const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
  return `tasks/${path
    .relative(tasksDir, filePath)
    .split(path.sep)
    .join("/")
    .replace(/\.yml$/, "")}`;
}

/** The root whose task directory holds `filePath`. */
export function rootOfTaskFile(roots: readonly TaskFileRoot[], filePath: string): TaskFileRoot | undefined {
  return roots.find((root) => {
    const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
    return contained(tasksDir, filePath) && filePath !== tasksDir;
  });
}

/** The folders of the assets other than tasks that a step runs (`TaskV5RefKind`): the check reads them file by file. */
const STEP_ASSET_FOLDERS: ReadonlySet<string> = new Set<TaskV5RefKind>(["commands", "scripts", "agents"]);

/**
 * A folder shaped like the root, for a check: its tasks folder and the folders of the assets a step runs hold a copy
 * of each file the check reads, except the tasks in `replaced`, which hold the bytes they are to be given. Any other
 * folder is a junction to the root's, there for a `cwd:`, so none of its files is copied; a junction needs no
 * privilege on Windows. The check reads the overlay through its bundle's adapter, which does not descend a link to a
 * folder, so the folders it reads files from are copied.
 */
/** Build the overlay; returns the real tasks directory its `tasks/` stands for. */
function overlayOf(root: TaskFileRoot, overlay: string, replaced: ReadonlyMap<string, Buffer>): string {
  const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
  const copy = (from: string, to: string): void => {
    fs.mkdirSync(to, { recursive: true });
    if (!fs.existsSync(from)) return;
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) copy(source, path.join(to, entry.name));
      else if (replaced.has(source)) fs.writeFileSync(path.join(to, entry.name), replaced.get(source) as Buffer);
      // A link that leads nowhere, or to a folder, holds no file the check reads.
      else if (isFileOrFileSymlink(source)) fs.copyFileSync(source, path.join(to, entry.name));
    }
  };
  if (root.layout !== "akm-task") {
    for (const entry of fs.readdirSync(root.root, { withFileTypes: true })) {
      if (!entry.isDirectory() || entry.name === "tasks" || entry.name.startsWith(".") || entry.name === "node_modules")
        continue;
      const source = path.join(root.root, entry.name);
      if (STEP_ASSET_FOLDERS.has(entry.name)) copy(source, path.join(overlay, entry.name));
      else fs.symlinkSync(source, path.join(overlay, entry.name), "junction");
    }
  }
  copy(tasksDir, path.join(overlay, "tasks"));
  for (const [file, bytes] of replaced) {
    const target = path.join(overlay, "tasks", path.relative(tasksDir, file));
    if (fs.existsSync(target)) continue;
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, bytes);
  }
  return tasksDir;
}

/**
 * The files whose conversion is not accepted, each with why: the same check a start makes of the task
 * (`checkTaskV5`), run on a copy of its bundle that holds every file converted in the same run, so a task that runs
 * another is checked against what that one will be. A file that fails is not converted, so the others are checked
 * again without it until each remaining one holds.
 */
export async function checkConvertedTaskFiles(
  roots: readonly TaskFileRoot[],
  converted: readonly { readonly filePath: string; readonly after: Buffer }[],
): Promise<Map<string, string>> {
  const failed = new Map<string, string>();
  for (;;) {
    const accepted = converted.filter((file) => !failed.has(file.filePath));
    const before = failed.size;
    for (const root of roots) {
      const mine = accepted.filter((file) => rootOfTaskFile([root], file.filePath) !== undefined);
      if (mine.length === 0) continue;
      const overlay = fs.mkdtempSync(path.join(os.tmpdir(), "akm-migrate-v5-"));
      try {
        const tasksDir = overlayOf(root, overlay, new Map(mine.map((file) => [file.filePath, file.after])));
        // The check names files in the overlay; report the paths they stand for.
        const real = (message: string): string =>
          message.split(path.join(overlay, "tasks")).join(tasksDir).split(overlay).join(root.root);
        for (const file of mine) {
          try {
            await checkTaskV5({
              ref: taskRefOf(root, file.filePath),
              // The overlay is shaped as an `akm` bundle whatever the root is: its `tasks/` folder holds the tasks.
              bundle: { name: root.bundleId, dir: overlay, adapterId: "akm" },
            });
          } catch (cause) {
            failed.set(file.filePath, real(cause instanceof Error ? cause.message : String(cause)));
          }
        }
      } finally {
        fs.rmSync(overlay, { recursive: true, force: true });
      }
    }
    if (failed.size === before) return failed;
  }
}
