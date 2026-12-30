// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { protectedTypeOf } from "../core/assets/files";
import { isWithin, relativeToRoot, safeRealpath } from "../core/common";
import { type AkmConfig, loadConfig } from "../core/config/config";
import { NotFoundError, UsageError } from "../core/errors";
import { findSourceForPath, resolveSourceEntries } from "../indexer/search/search-source";
import { closeDatabase, openReadonlyExistingDatabase } from "../storage/repositories/index-connection";
import { getAssetRefsForFiles } from "../storage/repositories/index-entries-repository";
import { bundleWriteBlockers, fileActions, placeVerdict, type WriteBlockers } from "./file-actions";
import { newFileVerdict } from "./new-file";

export interface BundleFileLocation {
  bundle: string;
  path: string;
  parent: string;
}

const portable = (value: string) => value.split(path.sep).join("/");

/** Source roots and identities come from the same resolver as search, never from a ref's spelling. */
export function bundleFileLocation(filePath: string, config = loadConfig()): BundleFileLocation | null {
  const source = findSourceForPath(filePath, resolveSourceEntries(undefined, config));
  if (!source?.registryId || source.path === undefined || source.unresolved || !isWithin(filePath, source.path))
    return null;
  const relative = relativeToRoot(filePath, source.path) ?? path.relative(source.path, filePath);
  return {
    bundle: source.bundleId,
    path: portable(relative),
    parent: portable(path.dirname(relative)).replace(/^\.$/, ""),
  };
}

/** The root of an enabled bundle, as the resolver gives it. */
function rootOf(bundle: string, config: AkmConfig): string {
  if (!bundle) throw new UsageError("Choose a registered bundle.", "MISSING_REQUIRED_ARGUMENT");
  const source = resolveSourceEntries(undefined, config).find((entry) => entry.bundleId === bundle);
  if (source?.path === undefined || source.unresolved)
    throw new NotFoundError(`Bundle ${JSON.stringify(bundle)} is disabled or unavailable.`);
  return source.path;
}

/** `relative` as an absolute path inside `root`; a link that leads out of the bundle is refused. */
function insideRoot(root: string, relative: string): string {
  if (path.isAbsolute(relative) || relative.includes("\0")) throw new UsageError("Use a path relative to the bundle.");
  const target = path.resolve(root, relative);
  if (!isWithin(target, root)) throw new UsageError("The folder is outside this bundle.");
  return target;
}

type FoundEntry = Pick<fs.Dirent, "name" | "isDirectory" | "isFile" | "isSymbolicLink">;

/**
 * What akm says about the entries `found` of `folder`: what each is, the assets the index holds for it, and what akm
 * accepts doing to it. The one place a listing and {@link bundleFileEntry} take their answers from.
 */
function describeEntries(
  root: string,
  folder: string,
  found: readonly FoundEntry[],
  bundle: string,
  writeBlockers: WriteBlockers,
) {
  // Only a link needs its own real path: everything else is its folder's real path and its name. Rows are looked up
  // under this bundle's indexed root, whatever alias the folder was opened by.
  const indexedFolder = path.join(root, path.relative(safeRealpath(root), safeRealpath(folder)));
  const rows = found.map((entry) => {
    const absolute = path.join(folder, entry.name);
    const symlink = entry.isSymbolicLink();
    // Size (a file's) and modified time, from the file the entry resolves to; absent when it cannot be read.
    let stat: fs.Stats | undefined;
    try {
      stat = fs.statSync(absolute);
    } catch {
      stat = undefined;
    }
    const unavailable = !symlink
      ? undefined
      : !isWithin(absolute, root)
        ? "Link points outside this bundle."
        : stat === undefined
          ? "Link target is unavailable."
          : undefined;
    const known = symlink ? (unavailable === undefined ? stat : undefined) : entry;
    return {
      name: entry.name,
      path: portable(path.relative(root, absolute)),
      kind: known?.isDirectory() ? ("directory" as const) : known?.isFile() ? ("file" as const) : ("other" as const),
      ...(stat ? { modified: stat.mtime.toISOString(), ...(stat.isFile() ? { size: stat.size } : {}) } : {}),
      indexed: symlink
        ? path.join(root, path.relative(safeRealpath(root), safeRealpath(absolute)))
        : path.join(indexedFolder, entry.name),
      ...(symlink ? { symlink: true } : {}),
      ...(unavailable ? { unavailable } : {}),
    };
  });
  let indexAvailable = false;
  let refs = new Map<string, Array<{ ref: string; type: string }>>();
  try {
    const db = openReadonlyExistingDatabase();
    if (db) {
      try {
        refs = getAssetRefsForFiles(
          db,
          rows.filter((row) => row.kind === "file" && !row.unavailable).map((row) => row.indexed),
          bundle,
        );
        indexAvailable = true;
      } finally {
        closeDatabase(db);
      }
    }
  } catch {
    /* Files remain browsable when the derived index needs repair. */
  }
  const entries = rows.map(({ indexed, ...row }) => {
    const assets = refs.get(indexed) ?? [];
    const isProtected = row.kind === "file" && protectedTypeOf(portable(path.relative(root, indexed))) !== undefined;
    return {
      ...row,
      assets,
      protected: isProtected,
      actions: fileActions(
        {
          bundle,
          relative: row.path,
          kind: row.kind,
          absolute: row.unavailable ? undefined : path.join(folder, row.name),
          unavailable: row.unavailable,
          protected: isProtected,
          assets,
        },
        writeBlockers,
      ),
    };
  });
  return { indexAvailable, entries };
}

/**
 * One directory, not a recursive walk or an index refresh. Each entry says what akm accepts doing to it (`actions`) and
 * why not. A file's contents are not listed; the first bytes of a file that is neither protected nor managed are probed
 * to tell text from binary, and a protected file is never opened.
 */
export function listBundleFiles(bundle: string, relative = "", showHidden = false) {
  const config = loadConfig();
  const root = rootOf(bundle, config);
  const target = insideRoot(root, relative);
  let children: fs.Dirent[];
  try {
    children = fs.readdirSync(target, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT")
      throw new NotFoundError("The folder no longer exists.", "FILE_NOT_FOUND");
    throw new UsageError("This folder cannot be listed. Check its path and filesystem permissions.");
  }
  const current = portable(path.relative(root, target));
  const writeBlockers = bundleWriteBlockers(config, bundle);
  const { indexAvailable, entries } = describeEntries(
    root,
    target,
    children.filter((entry) => showHidden || !entry.name.startsWith(".")),
    bundle,
    writeBlockers,
  );
  return {
    bundle,
    path: current,
    parent: current ? portable(path.dirname(current)).replace(/^\.$/, "") : null,
    indexAvailable,
    // Whether a new file may be made in this folder, and the type its place gives it (null: none).
    newFile: newFileVerdict(current, writeBlockers),
    // Whether a folder may be made here, or a file or folder moved in: plain file operations, which need only a place akm
    // does not manage or protect and a bundle that is not read-only.
    place: placeVerdict(current, writeBlockers),
    entries: entries.sort(
      (a, b) =>
        Number(b.kind === "directory") - Number(a.kind === "directory") ||
        byName.compare(a.name, b.name) ||
        a.name.localeCompare(b.name),
    ),
  };
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: "base" });

/** The entry at one path of a bundle, as a listing of its folder gives it, without listing the folder. */
export function bundleFileEntry(bundle: string, relative: string) {
  const config = loadConfig();
  const root = rootOf(bundle, config);
  const folder = insideRoot(root, path.dirname(relative));
  const absolute = path.join(folder, path.basename(relative));
  const gone = () => new NotFoundError("The file no longer exists.", "FILE_NOT_FOUND");
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(absolute);
    // A name in another case opens the same file on some systems, but it is not the listed name the verdicts are for.
    if (!stat.isSymbolicLink() && path.basename(fs.realpathSync.native(absolute)) !== path.basename(absolute))
      throw gone();
  } catch {
    throw gone();
  }
  const found: FoundEntry = {
    name: path.basename(absolute),
    isDirectory: () => stat.isDirectory(),
    isFile: () => stat.isFile(),
    isSymbolicLink: () => stat.isSymbolicLink(),
  };
  return describeEntries(root, folder, [found], bundle, bundleWriteBlockers(config, bundle)).entries[0]!;
}
