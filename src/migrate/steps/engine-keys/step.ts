// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationContext, MigrationStep, StepResult } from "../../steps";
// engine-keys depends on config-file: the old engine names come from that step.
import type { EngineTargets } from "../config-file/retired-engines";
import {
  applyEngineKeysMigration,
  type EngineKeysMigrationStatus,
  inspectEngineKeysMigration,
} from "./engine-key-migrate";

function run(
  { failed, plan }: MigrationContext,
  migrate: (targets?: EngineTargets) => EngineKeysMigrationStatus,
): StepResult {
  // A config the config step could not read or write leaves the names unsettled, so the assets wait for a run that can.
  if (failed.has("configFile")) return { status: "current", plan: {} };
  const status = migrate(plan.configFile?.engineTargets);
  return { status: status.status, plan: { assetEngineKeys: status.assetEngineKeys } };
}

export const engineKeysStep: MigrationStep = {
  id: "assetEngineKeys",
  inspect: (context) => run(context, inspectEngineKeysMigration),
  apply: (context) => run(context, applyEngineKeysMigration),
};
