// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { normalizeConfigFile, resetConfigCache } from "../../../core/config/config";
import { getConfigPath } from "../../../core/paths";
import { resolveSecretFromStore } from "../../../sources/snapshot-fetchers/secret-seam";
import type { MigrationStep, StepResult } from "../../steps";

/** config.json read through the same pipeline every load runs, written back in its current shape. */
function configFile(apply: boolean): StepResult {
  const configFile = normalizeConfigFile(getConfigPath(), { apply, resolveFromStore: resolveSecretFromStore });
  if (apply && configFile.applied) resetConfigCache();
  return { status: configFile.changed && !configFile.applied ? "ready" : "current", plan: { configFile } };
}

export const configFileStep: MigrationStep = {
  id: "configFile",
  inspect: () => configFile(false),
  apply: () => configFile(true),
};
