// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { assets, bundles, NotFoundError, UsageError } from "akm-cli/workspace";

/** What akm accepts doing to a file or folder: allowed, or the sentence why not. */
export type Verdict = { allowed: true } | { allowed: false; reason: string };
export type Action = "read" | "edit" | "move" | "copy" | "retire" | "delete";
export interface ListedEntry {
  name: string;
  path: string;
  kind: "directory" | "file" | "other";
  assets: Array<{ ref: string; type: string }>;
  /** An env file or a secret. */
  protected: boolean;
  /** Why akm cannot open it: a link that leads nowhere, or out of the bundle. */
  unavailable?: string;
  actions: Record<Action, Verdict>;
}
export interface Folder {
  entries: ListedEntry[];
  place: Verdict;
}

/** The folder of a bundle as akm lists it, hidden entries included: akm says what may be done to each. */
export async function listFolder(bundle: string, folder: string): Promise<Folder> {
  return (await assets.bundleFiles({ bundle, path: folder, hidden: true })) as unknown as Folder;
}

export const parentOf = (inside: string) => (inside.includes("/") ? inside.slice(0, inside.lastIndexOf("/")) : "");

/** What akm says of the entry at a path inside a bundle. No answer about a path is not permission to touch it. */
export function entryAt(bundle: string, inside: string): ListedEntry {
  try {
    return assets.bundleFile({ bundle, path: inside }) as ListedEntry;
  } catch (error) {
    if (!(error instanceof NotFoundError)) throw error;
    throw new UsageError(
      "The file could not be opened. It may have been moved, or you may not have permission to read it.",
    );
  }
}

/** The root of an enabled bundle, as a real path. */
export function bundleRoot(bundle: string) {
  const root = bundles.folder({ bundle });
  if (!root) throw new UsageError("This file is not in a bundle that akm uses.");
  return { root, physicalRoot: fs.realpathSync(root) };
}

/** A path inside a bundle, resolved through its parent folder's real path so no link can lead out of the bundle. */
export function underRoot(physicalRoot: string, inside: string): string {
  if (path.isAbsolute(inside) || inside.includes("\0"))
    throw new UsageError("Give the path from the bundle's own folder.");
  const wanted = path.resolve(physicalRoot, inside);
  let parent: string;
  try {
    parent = fs.realpathSync(path.dirname(wanted));
  } catch {
    throw new UsageError(
      "The folder could not be opened. It may have been moved, or you may not have permission to read it.",
    );
  }
  const relative = path.relative(physicalRoot, parent);
  if (relative.startsWith("..") || path.isAbsolute(relative)) throw new UsageError("This path is outside its bundle.");
  return path.join(parent, path.basename(wanted));
}

/** One path segment: a name never carries a folder, so a rename cannot leave its folder. */
export function segment(name: unknown, what: string): string {
  if (
    typeof name !== "string" ||
    !name ||
    name !== path.basename(name) ||
    name === "." ||
    name === ".." ||
    name.includes("\0")
  )
    throw new UsageError(`Enter ${what} without a folder in it.`);
  return name;
}
