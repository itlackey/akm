// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describeRemainingWorkflowFiles } from "../../../commands/health/workflow-files";
import type { MigrationStep, StepResult } from "../../steps";
import {
  applyTaskFilesV5Migration,
  inspectTaskFilesV5Migration,
  remainingWorkflowFiles,
  type TaskFilesV5MigrationStatus,
} from "./task-v5-migrate";

function result(status: TaskFilesV5MigrationStatus): StepResult {
  return {
    status: status.status,
    blockers: status.blockers,
    plan: { taskFilesV5: status.files, taskFilesV5BackupPath: status.backupPath },
  };
}

/** Only the files named on the command line; with none named, nothing. */
export const taskV5Step: MigrationStep = {
  id: "taskFilesV5",
  inspect: async ({ files }) =>
    files.length === 0 ? { status: "current", plan: {} } : result(await inspectTaskFilesV5Migration(files)),
  apply: async ({ files }) =>
    files.length === 0 ? { status: "current", plan: {} } : result(await applyTaskFilesV5Migration(files)),
};

/**
 * The workflow files left in writable bundles. Not a migration: apply converts a workflow only when it is named, so what
 * remains is reported, never changed.
 */
export const workflowFilesStep: MigrationStep = {
  id: "workflowFiles",
  inspect: () => {
    const bundles = remainingWorkflowFiles();
    return {
      status: "current",
      plan: bundles.length > 0 ? { workflowFiles: { bundles, message: describeRemainingWorkflowFiles(bundles) } } : {},
    };
  },
};
