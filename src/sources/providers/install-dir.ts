// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import path from "node:path";
import { isWithin, toErrorMessage } from "../../core/common";
import { getRegistryCacheDir } from "../../core/paths";
import { warn } from "../../core/warn";
import { isDirectory } from "./provider-utils";

/**
 * The git checkout holding an install root: the nearest directory, from `localRoot` up, with a `.git` of its own.
 * Under akm's registry cache the search ends at the cache, which can sit inside a repository of the person's own (a
 * git-tracked home) that holds no install.
 */
function checkoutHolding(localRoot: string): string | undefined {
  if (!localRoot || !isDirectory(localRoot)) return undefined;
  const cache = getRegistryCacheDir();
  const bound = isWithin(localRoot, cache) ? cache : undefined;
  for (let dir = path.resolve(localRoot); !bound || isWithin(dir, bound); dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, ".git"))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
  return undefined;
}

/**
 * The checkout a bundle's install root `from` was in, when `bundle remove`, a re-add or an update moves the bundle off
 * it (to `to`, or nowhere): akm leaves it on disk and says so, naming it for the person to delete. A local install's
 * directory is the person's own, so it is never named.
 */
export function leaveCheckout(bundle: string, source: string, from: string, to?: string): string | undefined {
  if (source === "local") return undefined;
  const dir = checkoutHolding(from);
  if (!dir || (to !== undefined && isWithin(to, dir))) return undefined;
  warn(
    `Git bundle "${bundle}": the checkout at ${dir} was left on disk; delete it when you no longer need it, ` +
      "or re-add with --writable to use it again",
  );
  return dir;
}

/**
 * The directory akm deletes for an install root it stops using: the root itself, when it is a snapshot inside akm's
 * registry cache, which akm created. Undefined for anything else. akm never deletes a git checkout: it can hold work
 * no check sees (ignored files such as `env/` and `secrets/`, stashes, other branches). A read-only install keeps no
 * `.git`, so a checkout in the cache is one that was writable.
 */
export function deletableSnapshotDir(localRoot: string): string | undefined {
  if (!localRoot || !isDirectory(localRoot) || !isWithin(localRoot, getRegistryCacheDir())) return undefined;
  return checkoutHolding(localRoot) ? undefined : localRoot;
}

/**
 * Best-effort removal of a directory that is no longer referenced by config
 * or the lockfile. `context` labels the call site (e.g. "remove", "update")
 * in the warning so an operator can tell which command left the directory
 * behind. Failure does not throw — callers already committed the config/lock
 * change that made `target` orphaned — but it must not be silent either:
 * a swallowed `rmSync` error would leave no trace anywhere the
 * caller could inspect, so a confirmed deletion that then failed (permission
 * error, file in use, …) looked identical to a successful one.
 */
export function cleanupDirectoryBestEffort(target: string, context: string): void {
  try {
    // asset-io: install
    fs.rmSync(target, { recursive: true, force: true });
  } catch (err) {
    warn(
      `[akm ${context}] failed to remove directory ${target}: ${toErrorMessage(err)}. ` +
        "Remove it manually if it is no longer needed.",
    );
  }
}
