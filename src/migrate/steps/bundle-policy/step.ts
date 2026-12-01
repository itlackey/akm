// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import {
  applyBundlePolicyMigration,
  type BundlePolicyMigrationStatus,
  inspectBundlePolicyMigration,
} from "./bundle-policy-migrate";

function result(status: BundlePolicyMigrationStatus): StepResult {
  return { status: status.status, plan: { bundlePolicy: status.bundlePolicy } };
}

export const bundlePolicyStep: MigrationStep = {
  id: "bundlePolicy",
  inspect: () => result(inspectBundlePolicyMigration()),
  apply: () => result(applyBundlePolicyMigration()),
};
