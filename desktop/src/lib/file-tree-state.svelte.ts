// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { SvelteMap } from "svelte/reactivity";
import { Answer } from "./answers.svelte";
import { ApiError, api } from "./client";
import { ancestorPaths, directoryKey, type FileListing } from "./library-files-model";

/** akm's answer for a folder that is not there. */
export const isGone = (cause: unknown) => cause instanceof ApiError && cause.code === "FILE_NOT_FOUND";

/**
 * The folders of the tree that have been read and which are open. Files and the folder picker each hold one; a folder
 * is read from akm one directory at a time, and what was read of it stays until the next answer is there.
 */
export class FileTreeState {
  #folders = new SvelteMap<string, Answer<FileListing>>();
  expanded = $state.raw<ReadonlySet<string>>(new Set());
  showHidden = $state(false);
  /** What the tree shows of each folder. One that is gone has no files, whatever was read of it before. */
  readonly listings: ReadonlyMap<string, FileListing> = $derived(
    new Map(
      [...this.#folders].flatMap(([key, { current, error }]) => (current && !isGone(error) ? [[key, current]] : [])),
    ),
  );

  /** The folders whose first answer is still on its way. */
  readonly waiting: ReadonlySet<string> = $derived(
    new Set([...this.#folders].flatMap(([key, folder]) => (folder.loading && !folder.current ? [key] : []))),
  );

  /** The listing of one folder: what was read of it before at once, and read again behind that. */
  read(bundle: string, path: string): Answer<FileListing> {
    const folder = this.folder(bundle, path);
    void folder.revisit();
    return folder;
  }
  folder(bundle: string, path: string): Answer<FileListing> {
    const key = directoryKey(bundle, path);
    let folder = this.#folders.get(key);
    if (!folder) {
      folder = new Answer((signal) =>
        api("/bundles/files", { bundle, path, ...(this.showHidden ? { hidden: "1" } : {}) }, signal),
      );
      this.#folders.set(key, folder);
    }
    return folder;
  }
  /** A folder with the folders it is in, which are read only when they have not been. */
  way(bundle: string, path: string): Answer<FileListing>[] {
    const above = ancestorPaths(path).slice(0, -1);
    return [
      this.read(bundle, path),
      ...above.map((one) => {
        const folder = this.folder(bundle, one);
        return folder.current ? folder : this.read(bundle, one);
      }),
    ];
  }

  expand(...keys: string[]) {
    if (keys.some((key) => !this.expanded.has(key))) this.expanded = new Set([...this.expanded, ...keys]);
  }
  async toggle(key: string, bundle: string, path: string) {
    if (this.expanded.has(key)) {
      const next = new Set(this.expanded);
      next.delete(key);
      this.expanded = next;
      return;
    }
    this.expand(key);
    await this.read(bundle, path).shown();
  }

  /** The files may have changed: the open folders are read again. `except` was read just now. */
  async refresh(except?: Answer<FileListing>) {
    const open = [...this.#folders].filter(
      ([key, folder]) => folder !== except && this.expanded.has(key) && !isGone(folder.error),
    );
    await Promise.all(open.map(([, folder]) => folder.revisit()));
  }
}
