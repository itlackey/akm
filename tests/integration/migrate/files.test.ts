// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The file helpers the steps share (`src/migrate/files.ts`): every original is backed up before any file is replaced,
 * a file that changed since it was planned is left as it is, a failed replace restores the files already replaced, and
 * a file keeps its mode. And the version 5 step's task-file walk, which refuses a symbolic link.
 */

import { afterEach, describe, expect, mock, spyOn, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { type FileReplacement, replaceFilesWithBackups, taskFileBackupPath } from "../../../src/migrate/files";
import { inspectTaskFiles } from "../../../src/migrate/steps/task-v5/task-v5-migrate";

const roots: string[] = [];

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function folder(files: Record<string, string>): { root: string; backup: string; file: (name: string) => string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akm-migrate-files-"));
  roots.push(root);
  fs.mkdirSync(path.join(root, "tasks"), { recursive: true });
  for (const [name, body] of Object.entries(files)) {
    const file = path.join(root, "tasks", name);
    fs.writeFileSync(file, body);
    // The mode a test asserts is set outright: a file's creation mode is masked by the umask of whoever runs the test.
    fs.chmodSync(file, 0o640);
  }
  return { root, backup: path.join(root, "backup"), file: (name) => path.join(root, "tasks", name) };
}

/** Each named file, planned to hold `after` in place of what it holds now. */
function plan(file: (name: string) => string, names: string[], after = "rewritten\n"): FileReplacement[] {
  return names.map((name) => {
    const filePath = file(name);
    return {
      filePath,
      before: fs.readFileSync(filePath),
      after: Buffer.from(after),
      mode: fs.statSync(filePath).mode & 0o777,
    };
  });
}

/** Run `fn` with the process umask set to `mask`, restoring it after. */
function withUmask<T>(mask: number, fn: () => T): T {
  const previous = process.umask(mask);
  try {
    return fn();
  } finally {
    process.umask(previous);
  }
}

describe("replaceFilesWithBackups: the mode a file had", () => {
  test("is kept by the rewrite, whatever the umask of the process that migrates it", () => {
    const f = folder({ "a.yml": "a\n", "b.yml": "b\n" });
    fs.chmodSync(f.file("b.yml"), 0o664);
    const changes = plan(f.file, ["a.yml", "b.yml"]);

    withUmask(0o077, () => replaceFilesWithBackups(changes, f.backup));

    expect(fs.statSync(f.file("a.yml")).mode & 0o777).toBe(0o640);
    expect(fs.statSync(f.file("b.yml")).mode & 0o777).toBe(0o664);
  });

  test("is the one a file had when it was created under a restrictive umask: the rewrite does not widen or change it", () => {
    const f = withUmask(0o077, () => {
      const made = folder({});
      fs.writeFileSync(path.join(made.root, "tasks", "private.yml"), "private\n");
      return made;
    });
    const before = fs.statSync(f.file("private.yml")).mode & 0o777;
    expect(before).toBe(0o600);

    replaceFilesWithBackups(plan(f.file, ["private.yml"]), f.backup);

    expect(fs.readFileSync(f.file("private.yml"), "utf8")).toBe("rewritten\n");
    expect(fs.statSync(f.file("private.yml")).mode & 0o777).toBe(before);
  });
});

describe("replaceFilesWithBackups: backups, conflicts and rollback", () => {
  test("every original is backed up under the backup root", () => {
    const f = folder({ "a.yml": "a\n", "b.yml": "b\n" });

    const result = replaceFilesWithBackups(plan(f.file, ["a.yml", "b.yml"]), f.backup);

    expect(result).toEqual({ replaced: [f.file("a.yml"), f.file("b.yml")], conflicts: [] });
    expect(fs.readFileSync(taskFileBackupPath(f.backup, f.file("a.yml")), "utf8")).toBe("a\n");
    expect(fs.readFileSync(taskFileBackupPath(f.backup, f.file("b.yml")), "utf8")).toBe("b\n");
    expect(fs.readFileSync(f.file("a.yml"), "utf8")).toBe("rewritten\n");
  });

  test("every original is backed up before any file is replaced", () => {
    const f = folder({ "a.yml": "a\n" });
    const changes = plan(f.file, ["a.yml"]);
    // A plain file where the backup root must be a directory: backing up fails
    // before the first replace, so the file is untouched.
    fs.writeFileSync(f.backup, "not a directory");

    expect(() => replaceFilesWithBackups(changes, f.backup)).toThrow();
    expect(fs.readFileSync(f.file("a.yml"), "utf8")).toBe("a\n");
  });

  test("a later file's failed replace restores the files already replaced", () => {
    // Root bypasses permission checks, so the failure is a per-segment
    // NAME_MAX overflow instead: the second file's own name fits, its backup
    // name (+17 bytes) fits, but the temporary name the atomic replace needs
    // (+46 bytes) does not, so only its replace fails, after the first
    // file's succeeded. Windows has a different path-length ceiling; skip.
    if (process.platform === "win32") return;
    const longName = `${"z".repeat(216)}.yml`;
    const f = folder({ "a.yml": "a\n", [longName]: "long\n" });

    expect(() => replaceFilesWithBackups(plan(f.file, ["a.yml", longName]), f.backup)).toThrow();

    expect(fs.readFileSync(f.file("a.yml"), "utf8")).toBe("a\n");
    expect(fs.statSync(f.file("a.yml")).mode & 0o777).toBe(0o640);
    expect(fs.readFileSync(f.file(longName), "utf8")).toBe("long\n");
    expect(fs.readFileSync(taskFileBackupPath(f.backup, f.file("a.yml")), "utf8")).toBe("a\n");
    expect(fs.readFileSync(taskFileBackupPath(f.backup, f.file(longName)), "utf8")).toBe("long\n");
  });

  test("a file edited after it was planned is left as the user wrote it, in neither the backup nor a replacement", () => {
    const f = folder({ "edited.yml": "edited\n", "fine.yml": "fine\n" });
    const changes = plan(f.file, ["edited.yml", "fine.yml"]);
    fs.writeFileSync(f.file("edited.yml"), "user concurrent edit\n");

    const result = replaceFilesWithBackups(changes, f.backup);

    expect(result).toEqual({ replaced: [f.file("fine.yml")], conflicts: [f.file("edited.yml")] });
    expect(fs.readFileSync(f.file("edited.yml"), "utf8")).toBe("user concurrent edit\n");
    expect(fs.existsSync(taskFileBackupPath(f.backup, f.file("edited.yml")))).toBe(false);
    // The backup of what was replaced is what was replaced.
    expect(fs.readFileSync(taskFileBackupPath(f.backup, f.file("fine.yml")), "utf8")).toBe("fine\n");
  });

  test("a file edited between its backup and its replacement is checked again and left alone", () => {
    const f = folder({ "late.yml": "late\n" });
    const changes = plan(f.file, ["late.yml"]);
    // The first read of the file is the check before its backup; the user writes right after it.
    const read = fs.readFileSync.bind(fs);
    let reads = 0;
    spyOn(fs, "readFileSync").mockImplementation(((target: fs.PathOrFileDescriptor, ...rest: unknown[]) => {
      const bytes = (read as (...args: unknown[]) => unknown)(target, ...rest);
      if (target === f.file("late.yml")) {
        reads += 1;
        if (reads === 1) fs.writeFileSync(f.file("late.yml"), "edited late\n");
      }
      return bytes;
    }) as typeof fs.readFileSync);

    const result = replaceFilesWithBackups(changes, f.backup);
    mock.restore();

    expect(result).toEqual({ replaced: [], conflicts: [f.file("late.yml")] });
    expect(fs.readFileSync(f.file("late.yml"), "utf8")).toBe("edited late\n");
    expect(fs.existsSync(taskFileBackupPath(f.backup, f.file("late.yml")))).toBe(false);
  });

  test("a rollback does not overwrite a file that changed after it was replaced, and says which", () => {
    const f = folder({ "a.yml": "a\n", "b.yml": "b\n" });
    const changes = plan(f.file, ["a.yml", "b.yml"]);
    // The second file's replace fails; the user edited the first file's new version just before.
    const rename = fs.renameSync.bind(fs);
    spyOn(fs, "renameSync").mockImplementation(((from: fs.PathLike, to: fs.PathLike) => {
      if (String(to) !== f.file("b.yml")) return rename(from, to);
      fs.writeFileSync(f.file("a.yml"), "user edit\n");
      throw new Error("disk full");
    }) as typeof fs.renameSync);

    let failure: unknown;
    try {
      replaceFilesWithBackups(changes, f.backup);
    } catch (error) {
      failure = error;
    }
    mock.restore();

    const message = String((failure as Error).message);
    expect(message).toContain("disk full");
    expect(message).toContain(
      `not restored from the backup, because it changed after it was replaced: ${f.file("a.yml")}`,
    );
    expect(fs.readFileSync(f.file("a.yml"), "utf8")).toBe("user edit\n");
    expect(fs.readFileSync(f.file("b.yml"), "utf8")).toBe("b\n");
  });
});

describe("inspectTaskFiles", () => {
  test("symlinked task sources are refused", () => {
    const f = folder({ "a.yml": "version: 4\nrun: ls\n" });
    fs.symlinkSync(f.file("a.yml"), f.file("linked.yml"));
    expect(() =>
      inspectTaskFiles([
        { bundleId: "fixture", root: f.root, bundleRoot: f.root, writable: true, layout: "akm-stash" },
      ]),
    ).toThrow(/does not follow symbolic link/);
  });

  test("an akm-task layout inspects its top-level yml files", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "akm-migrate-files-flat-"));
    roots.push(root);
    fs.writeFileSync(path.join(root, "flat.yml"), "version: 4\nrun: ls\n");
    const inputs = inspectTaskFiles([{ bundleId: "flat", root, bundleRoot: root, writable: true, layout: "akm-task" }]);
    expect(inputs.map((input) => path.basename(input.filePath))).toEqual(["flat.yml"]);
  });
});
