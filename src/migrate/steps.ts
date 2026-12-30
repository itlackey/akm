// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The migration as one ordered list of steps. `runMigration` (`run.ts`) runs them in this order; each step's code is
 * in its folder under `steps/`. A step finds on disk what is still in an older shape, and a second run finds nothing to
 * do.
 */

import type { MigrationPlanSections } from "./run";
import { bundleCheckoutsStep } from "./steps/bundle-checkouts/step";
import { bundlePolicyStep } from "./steps/bundle-policy/step";
import { configFileStep } from "./steps/config-file/step";
import { contentRefsStep } from "./steps/content-refs/step";
import { engineKeysStep } from "./steps/engine-keys/step";
import { indexFilingStep } from "./steps/index-filing/step";
import { indexRootTypesStep } from "./steps/index-root-types/step";
import { proposalRecordsStep } from "./steps/proposal-records/step";
import { schedulerStep } from "./steps/scheduler/step";
import { stateDbStep } from "./steps/state-db/step";
import { taskV5Step, workflowFilesStep } from "./steps/task-v5/step";

export type MigrationStatus = "current" | "ready" | "blocked";

export interface MigrationContext {
  /** Files named on the command line. */
  readonly files: readonly string[];
  /** The sections the earlier steps added to the plan. */
  readonly plan: Readonly<MigrationPlanSections>;
  /** The `failedSteps` names so far: the ids of the earlier steps that threw. */
  readonly failed: ReadonlySet<string>;
}

export interface StepResult {
  readonly status: MigrationStatus;
  readonly blockers?: readonly string[];
  /** The sections this step adds to the plan. A section that is undefined is left out. */
  readonly plan: MigrationPlanSections;
}

export interface MigrationStep {
  /** Stable name: the step's `failedSteps` entry. */
  readonly id: string;
  /** Read only: what `apply` would do. `status` runs it, and `apply` runs it when this step's `apply` throws. */
  inspect(context: MigrationContext): StepResult | Promise<StepResult>;
  /** Writes. Absent for a step that writes nothing, which `apply` runs as `inspect`. */
  apply?(context: MigrationContext): StepResult | Promise<StepResult>;
}

export const MIGRATION_STEPS: readonly MigrationStep[] = [
  // First: every later step reads the config this one settles.
  configFileStep,
  stateDbStep,
  taskV5Step,
  // After the config: the names an engine had before its conversion come from that step's section.
  engineKeysStep,
  // After the engine keys, so a file is read once in its final shape.
  contentRefsStep,
  bundlePolicyStep,
  // After the state migrations (the proposals table is as current as this akm reads) and the config (the bundles an
  // old record named).
  proposalRecordsStep,
  // After the config: it moves each git bundle's checkout to `$DATA/bundles/<name>` and may set its `root`.
  // FLOOR(0.11.0).
  bundleCheckoutsStep,
  // After the checkouts: it reads each bundle's root where the checkout now is. FLOOR(0.11.0).
  indexRootTypesStep,
  // After the root types: its rebuild re-files those too, so that step then finds nothing.
  indexFilingStep,
  // Report only, last: after the named conversions, so a workflow file removed since is not counted.
  workflowFilesStep,
  // Last: it reads the config and the task files the steps above settle, and moves the OS scheduler's per-task rows to
  // the one `akm task dispatch` row. FLOOR(0.11.0).
  schedulerStep,
];
