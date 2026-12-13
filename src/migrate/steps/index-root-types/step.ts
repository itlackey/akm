// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import { applyIndexRootTypes, type IndexRootTypesStatus, inspectIndexRootTypes } from "./index-root-types-migrate";

function result(status: IndexRootTypesStatus): StepResult {
  return {
    status: status.status,
    plan: status.indexRootTypes.changed > 0 ? { indexRootTypes: status.indexRootTypes } : {},
  };
}

export const indexRootTypesStep: MigrationStep = {
  id: "indexRootTypes",
  inspect: () => result(inspectIndexRootTypes()),
  apply: async () => result(await applyIndexRootTypes()),
};
