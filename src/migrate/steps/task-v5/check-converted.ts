// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The check a start makes of a task, run on each file the version 5 step converts before it is written. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { checkTaskV5 } from "../../../tasks/v5/check";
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

/**
 * A folder shaped like the root, for a check: its other folders are the root's own, and its tasks folder holds each
 * task as a copy of the file, except the ones in `replaced`, which hold the bytes they are to be given.
 */
/** Build the overlay; returns the real tasks directory its `tasks/` stands for. */
function overlayOf(root: TaskFileRoot, overlay: string, replaced: ReadonlyMap<string, Buffer>): string {
  const tasksDir = root.layout === "akm-task" ? root.root : path.join(root.root, "tasks");
  for (const entry of fs.readdirSync(root.root)) {
    // Copied (links as links, so a dangling or looping one is copied as it is): the check reads the overlay through its
    // bundle's adapter, which does not follow a link out of it.
    if (root.layout !== "akm-task" && entry !== "tasks" && !entry.startsWith(".") && entry !== "node_modules") {
      fs.cpSync(path.join(root.root, entry), path.join(overlay, entry), { recursive: true, verbatimSymlinks: true });
    }
  }
  const copy = (from: string, to: string): void => {
    fs.mkdirSync(to, { recursive: true });
    if (!fs.existsSync(from)) return;
    for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
      const source = path.join(from, entry.name);
      if (entry.isDirectory()) copy(source, path.join(to, entry.name));
      else if (replaced.has(source)) fs.writeFileSync(path.join(to, entry.name), replaced.get(source) as Buffer);
      else {
        try {
          fs.copyFileSync(source, path.join(to, entry.name));
        } catch (error) {
          // A link that leads nowhere holds no task.
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
    }
  };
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
