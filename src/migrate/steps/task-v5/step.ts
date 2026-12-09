// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describeRemainingWorkflowFiles } from "../../../commands/health/workflow-files";
import type { MigrationContext, MigrationStep, StepResult } from "../../steps";
// task-v5 depends on engine-keys: a retired `engine:` key is resolved as that step will rewrite it.
import { engineKeyResolver } from "../engine-keys/engine-key-migrate";
import type { ResolveEngineKey } from "../engine-keys/engine-key-planner";
import {
  applyTaskFilesV5Migration,
  inspectTaskFilesV5Migration,
  remainingWorkflowFiles,
  type TaskFilesV5MigrationStatus,
} from "./task-v5-migrate";

async function run(
  { files, plan, failed }: MigrationContext,
  migrate: (named: readonly string[], resolveEngine?: ResolveEngineKey) => Promise<TaskFilesV5MigrationStatus>,
): Promise<StepResult> {
  // As for the engine-key step: a config the config step could not settle leaves the engine names unknown, so a file
  // with `engine:` waits for a run that knows them.
  const status = await migrate(
    files,
    failed.has("configFile") ? undefined : engineKeyResolver(plan.configFile?.engineTargets),
  );
  return {
    status: status.status,
    blockers: status.blockers,
    plan: status.files.length > 0 ? { taskFilesV5: status.files, taskFilesV5BackupPath: status.backupPath } : {},
  };
}

/** Every version 4 task file, and the files named on the command line. */
export const taskV5Step: MigrationStep = {
  id: "taskFilesV5",
  inspect: (context) => run(context, inspectTaskFilesV5Migration),
  apply: (context) => run(context, applyTaskFilesV5Migration),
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
