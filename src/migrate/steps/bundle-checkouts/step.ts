// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import {
  applyBundleCheckoutsMigration,
  type BundleCheckoutsMigrationStatus,
  inspectBundleCheckoutsMigration,
} from "./bundle-checkouts-migrate";

function result(status: BundleCheckoutsMigrationStatus): StepResult {
  const { bundleCheckouts } = status;
  return {
    status: status.status,
    blockers: status.blockers,
    plan: bundleCheckouts.changed > 0 ? { bundleCheckouts } : {},
  };
}

export const bundleCheckoutsStep: MigrationStep = {
  id: "bundleCheckouts",
  inspect: () => result(inspectBundleCheckoutsMigration()),
  apply: async () => result(await applyBundleCheckoutsMigration()),
};
