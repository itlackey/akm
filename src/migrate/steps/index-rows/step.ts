// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import {
  applyIndexRowsMigration,
  type IndexRowsMigrationStatus,
  inspectIndexRowsMigration,
} from "./index-rows-migrate";

function result(status: IndexRowsMigrationStatus): StepResult {
  return { status: status.status, plan: { indexRows: status.indexRows } };
}

/** The index's rows written before it was keyed by ref: a plain update that changes no column and not the layout. */
export const indexRowsStep: MigrationStep = {
  id: "indexRows",
  inspect: () => result(inspectIndexRowsMigration()),
  apply: () => result(applyIndexRowsMigration()),
};
