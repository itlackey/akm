// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import {
  applyContentRefsMigration,
  type ContentRefsMigrationStatus,
  inspectContentRefsMigration,
} from "./content-ref-migrate";

function result(status: ContentRefsMigrationStatus): StepResult {
  return { status: status.status, plan: { assetContentRefs: status.assetContentRefs } };
}

export const contentRefsStep: MigrationStep = {
  id: "assetContentRefs",
  inspect: () => result(inspectContentRefsMigration()),
  apply: () => result(applyContentRefsMigration()),
};
