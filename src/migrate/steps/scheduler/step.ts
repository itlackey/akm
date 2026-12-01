// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { MigrationStep, StepResult } from "../../steps";
import { applySchedulerMigration, inspectSchedulerMigration, type SchedulerMigrationStatus } from "./scheduler-migrate";

function result(status: SchedulerMigrationStatus): StepResult {
  return { status: status.status, blockers: status.blockers, plan: { scheduler: status.scheduler } };
}

export const schedulerStep: MigrationStep = {
  id: "scheduler",
  inspect: async () => result(await inspectSchedulerMigration()),
  apply: async () => result(await applySchedulerMigration()),
};
