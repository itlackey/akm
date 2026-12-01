// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { resolveStashDir } from "../../../core/common";
import { bundleAtDir, isBundleEnabled, loadConfig } from "../../../core/config/config";
import { ConfigError } from "../../../core/errors";
import type { MigrationContext, MigrationStep } from "../../steps";
import { findDeadResidueEntries, removeDeadResidue } from "./dead-residue";

/**
 * The stash the residue sweep runs under. No configured bundle is an empty domain, not an error: migrate works
 * before `akm bundle create`. A stash a disabled bundle owns is left as written, as the task and asset steps leave it.
 */
function stashDirIfConfigured(): string | undefined {
  try {
    const stashDir = resolveStashDir();
    const config = loadConfig();
    const owner = bundleAtDir(config, stashDir);
    return owner !== undefined && !isBundleEnabled(config, owner) ? undefined : stashDir;
  } catch (error) {
    if (error instanceof ConfigError && error.code === "STASH_DIR_NOT_FOUND") return undefined;
    throw error;
  }
}

/** Resolves the stash, so a config that fails to load here is recorded as this step's failure. Adds nothing to the plan. */
export const stashDirStep: MigrationStep = {
  id: "stashDir",
  inspect: () => {
    stashDirIfConfigured();
    return { status: "current", plan: {} };
  },
};

/** The stash the step before resolved; none when it failed, so the sweep still runs on the other locations. */
function stashDir({ failed }: MigrationContext): string | undefined {
  return failed.has(stashDirStep.id) ? undefined : stashDirIfConfigured();
}

export const deadResidueStep: MigrationStep = {
  id: "deadResidue",
  inspect: (context) => ({
    status: "current",
    plan: { deadResidue: { pending: findDeadResidueEntries(stashDir(context)) } },
  }),
  apply: (context) => ({ status: "current", plan: { deadResidue: { removed: removeDeadResidue(stashDir(context)) } } }),
};
