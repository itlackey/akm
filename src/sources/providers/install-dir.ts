// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { isWithin } from "../../core/common";
import { runGit } from "../../core/git-run";
import { getRegistryCacheDir } from "../../core/paths";
import { assertCheckoutHasNoLocalWork } from "./git-install";
import { isDirectory } from "./provider-utils";

/**
 * The directory akm deletes for a read-only install root it stops using: the top level of the git checkout holding
 * the root, else the root itself, and only inside akm's registry cache, which akm created. Undefined when there is
 * nothing akm may delete. Refuses, changing nothing, while that checkout holds local work. A writable checkout is
 * never deleted, so it is never passed here.
 */
export function deletableInstallDir(localRoot: string): string | undefined {
  if (!localRoot || !isDirectory(localRoot)) return undefined;
  const top = runGit(["-C", localRoot, "rev-parse", "--show-toplevel"]);
  const dir = top.status === 0 ? top.stdout.trim() : localRoot;
  if (!isWithin(dir, getRegistryCacheDir())) return undefined;
  assertCheckoutHasNoLocalWork(dir, `Git bundle checkout at ${dir}`);
  return dir;
}
