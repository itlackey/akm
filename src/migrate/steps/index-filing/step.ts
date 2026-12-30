// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import { applyIndexFiling, type IndexFilingStatus, inspectIndexFiling } from "./index-filing-migrate";

function result(status: IndexFilingStatus): StepResult {
  return {
    status: status.status,
    plan: status.indexFiling.changed > 0 ? { indexFiling: status.indexFiling } : {},
  };
}

export const indexFilingStep: MigrationStep = {
  id: "indexFiling",
  inspect: () => result(inspectIndexFiling()),
  apply: async () => result(await applyIndexFiling()),
};
