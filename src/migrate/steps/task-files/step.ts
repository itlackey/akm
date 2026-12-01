// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import { applyTaskFilesMigration, inspectTaskFilesMigration, type TaskFilesMigrationStatus } from "./task-migrate";

function result(status: TaskFilesMigrationStatus): StepResult {
  return {
    status: status.status,
    blockers: status.blockers,
    plan: { taskFiles: status.taskFiles, backupPath: status.backupPath, applied: status.applied },
  };
}

export const taskFilesStep: MigrationStep = {
  id: "taskFiles",
  inspect: () => result(inspectTaskFilesMigration()),
  apply: () => result(applyTaskFilesMigration()),
};
