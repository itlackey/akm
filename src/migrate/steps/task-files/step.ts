// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// FLOOR(0.9.16): task files at version 2 or 3, and version 4's `schedule[].enabled`, which 0.9.16's reader refuses.
// Delete src/migrate/steps/task-files/, tests/migrate/task-files/, tests/integration/migrate/task-files.test.ts and
// tests/fixtures/execution-contracts/tasks/v3-to-v4/ when the floor reaches 0.9.16.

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
