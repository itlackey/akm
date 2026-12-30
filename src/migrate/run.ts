// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The whole migration as one plan: the steps of `MIGRATION_STEPS` (`steps.ts`), run in order. `akm migrate` runs it
 * in process and renders it; `dist/scripts/akm-migrate.js`, the entry an older release's `akm upgrade` spawns, prints
 * it as one JSON line; `akm upgrade` spawns the installed `akm migrate apply`.
 */

import type { WorkflowFilesOfBundle } from "../commands/health/workflow-files";
import type { ConfigFileNormalization } from "../core/config/config";
import { belowFloor } from "./floor";
import { MIGRATION_STEPS, type MigrationContext, type MigrationStatus } from "./steps";
import type { BundleCheckoutsMigrationStatus } from "./steps/bundle-checkouts/bundle-checkouts-migrate";
import type { BundlePolicyMigrationStatus } from "./steps/bundle-policy/bundle-policy-migrate";
import type { ContentRefsMigrationStatus } from "./steps/content-refs/content-ref-migrate";
import type { EngineKeysMigrationStatus } from "./steps/engine-keys/engine-key-migrate";
import type { IndexFilingStatus } from "./steps/index-filing/index-filing-migrate";
import type { IndexRootTypesStatus } from "./steps/index-root-types/index-root-types-migrate";
import type { ProposalRecordsMigrationStatus } from "./steps/proposal-records/proposal-records-migrate";
import type { SchedulerMigrationSection } from "./steps/scheduler/scheduler-migrate";
import type { TaskFilesV5MigrationStatus } from "./steps/task-v5/task-v5-migrate";

/**
 * One migration step whose own action (or, for `apply`, its read-only
 * fallback too) threw. Recorded instead of letting `runMigration` itself
 * throw, so one poisoned step never costs the operator every other step's
 * result.
 */
export interface FailedMigrationStep {
  readonly step: string;
  readonly error: string;
}

/** The plan's sections, each written by one step. */
export interface MigrationPlanSections {
  /** Absent only when the step itself failed (`failedSteps` names it) — see {@link FailedMigrationStep}. */
  configFile?: ConfigFileNormalization;
  stateMigrations?: { pending: string[] } | { applied: string[]; safetyCopyPath?: string };
  /** Assets whose retired `engine:` key becomes `connection:` or `harness:`. */
  assetEngineKeys?: EngineKeysMigrationStatus["assetEngineKeys"];
  /** Refs in writable bundles' files that still use the pre-#1432 spelling (`knowledge/WORK/x`, now `WORK/x`). */
  assetContentRefs?: ContentRefsMigrationStatus["assetContentRefs"];
  /** Writable bundles' stale `lint_skip` frontmatter and track-secrets marker, with the config skip that replaces the marker. */
  bundlePolicy?: BundlePolicyMigrationStatus["bundlePolicy"];
  /** Proposals in state.db written by an older akm (they name files, not refs), and their rewrite. */
  proposalRecords?: ProposalRecordsMigrationStatus["proposalRecords"];
  /** Present when legacy git checkouts are found: their move or clone to `$DATA/bundles/<name>`. */
  bundleCheckouts?: BundleCheckoutsMigrationStatus["bundleCheckouts"];
  /** Root files of akm bundles that an older akm indexed by the bundle's folder name, and the rebuild that re-files them. */
  indexRootTypes?: IndexRootTypesStatus["indexRootTypes"];
  /** Present when an older akm filed the index: the rebuild that files every asset as this akm does. */
  indexFiling?: IndexFilingStatus["indexFiling"];
  /** Present when task files were named for conversion to version 5: each file's outcome, and what to change by hand. */
  taskFilesV5?: TaskFilesV5MigrationStatus["files"];
  taskFilesV5BackupPath?: string;
  /** Present when workflow files remain in writable bundles: they are removed in 0.11 and convert only when named. */
  workflowFiles?: { bundles: WorkflowFilesOfBundle[]; message: string };
  /** Present when this installation has per-task rows in the OS scheduler: the rows that move to the dispatch row. */
  scheduler?: SchedulerMigrationSection;
}

export interface CombinedMigrationPlan extends MigrationPlanSections {
  schemaVersion: 1;
  status: MigrationStatus;
  blockers: string[];
  /**
   * Steps whose own action (and, for `apply`, its read-only fallback too)
   * threw — absent when every step ran cleanly. Any entry here also
   * forces `status: "blocked"` and adds a matching line to `blockers`, so
   * `akm migrate status|apply` never exits INTERNAL(70) for a step's own
   * anomaly; it reports the plan with the step named and exits GENERAL(1)
   * like any other blocked plan. The section for a failed step is absent
   * from this plan rather than fabricated.
   */
  failedSteps?: readonly FailedMigrationStep[];
}

/**
 * The order of the plan's sections in its JSON, which is not the order the steps run in: the plan has printed them so
 * since before the steps were a list, and its JSON stays byte for byte what it was. A section not named here follows
 * these, in the order its step runs.
 */
const SECTION_ORDER: readonly (keyof MigrationPlanSections)[] = [
  "configFile",
  "stateMigrations",
  "taskFilesV5",
  "taskFilesV5BackupPath",
  "workflowFiles",
  "assetEngineKeys",
  "assetContentRefs",
  "bundlePolicy",
  "proposalRecords",
];

function worstStatus(left: MigrationStatus, right: MigrationStatus): MigrationStatus {
  if (left === "blocked" || right === "blocked") return "blocked";
  if (left === "ready" || right === "ready") return "ready";
  return "current";
}

function migrationStepError(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/** One line per failed step, for folding into `blockers`. */
function failedStepBlockers(failedSteps: readonly FailedMigrationStep[]): string[] {
  return failedSteps.map((entry) => `migration step ${JSON.stringify(entry.step)} failed: ${entry.error}`);
}

/** `worstStatus`, but any recorded step failure always forces `"blocked"` too. */
function statusWithFailedSteps(status: MigrationStatus, failedSteps: readonly FailedMigrationStep[]): MigrationStatus {
  return failedSteps.length > 0 ? worstStatus(status, "blocked") : status;
}

/**
 * Run one migration step under its own catch: a step's own throw is
 * recorded in `failedSteps` instead of ending `runMigration` for every
 * OTHER step too. `apply` mode's mutation falling back to `probe` (the same
 * read-only inspector `status` already uses for this step) means
 * a step that fails to WRITE can usually still report what it would have
 * done; if even that throws, the section is simply absent and `failedSteps`
 * is the only record of it. A later step that genuinely needs an earlier
 * one that failed (e.g. reading config the rewrite above couldn't finish,
 * or the stash dir itself) throws too, on its own turn, and is caught here
 * exactly the same way — no separate dependency bookkeeping needed. One
 * helper covers sync and async actions alike, since every caller already
 * runs inside the async `runMigration`.
 */
// Exported (only) so tests/integration/migrate/run-migrate-poisoned-step.test.ts can pin
// the isolation guarantee directly, against synthetic steps, instead of only
// through `runMigration`'s own real steps.
export async function migrationStep<T>(
  failedSteps: FailedMigrationStep[],
  step: string,
  action: () => T | Promise<T>,
  probe?: () => T | Promise<T>,
): Promise<T | undefined> {
  try {
    return await action();
  } catch (cause) {
    failedSteps.push({ step, error: migrationStepError(cause) });
    if (!probe) return undefined;
    try {
      return await probe();
    } catch (probeCause) {
      failedSteps.push({ step: `${step} (read-only fallback)`, error: migrationStepError(probeCause) });
      return undefined;
    }
  }
}

/**
 * Run every step of {@link MIGRATION_STEPS} in order and return the combined plan. An install below the migration floor
 * (`floor.ts`) is blocked before any step runs, with the one remedy, and no file is changed. `apply: false` is read-only
 * (`status`); `apply: true` writes, each step under its own lock and backup. A step that throws is
 * recorded in `failedSteps` and the others still run; under `apply` it is then inspected, so the plan still says what
 * it would do. The worst status wins, and the blockers are the steps' own, in order, then one per failed step.
 */
export async function runMigration(options: {
  apply: boolean;
  /** Task files to convert to task source v5; no other file is converted. */
  taskFiles?: readonly string[];
}): Promise<CombinedMigrationPlan> {
  const refusal = belowFloor();
  if (refusal !== undefined) return { schemaVersion: 1, status: "blocked", blockers: [refusal] };
  const files = options.taskFiles ?? [];
  const failedSteps: FailedMigrationStep[] = [];
  const sections: MigrationPlanSections = {};
  const blockers: string[] = [];
  let status: MigrationStatus = "current";
  for (const step of MIGRATION_STEPS) {
    const context: MigrationContext = {
      files,
      plan: sections,
      failed: new Set(failedSteps.map((entry) => entry.step)),
    };
    const result = await migrationStep(
      failedSteps,
      step.id,
      () => (options.apply && step.apply ? step.apply(context) : step.inspect(context)),
      options.apply && step.apply ? () => step.inspect(context) : undefined,
    );
    if (result === undefined) continue;
    status = worstStatus(status, result.status);
    blockers.push(...(result.blockers ?? []));
    Object.assign(sections, result.plan);
  }
  const order = [...new Set([...SECTION_ORDER, ...(Object.keys(sections) as (keyof MigrationPlanSections)[])])];
  return {
    schemaVersion: 1,
    status: statusWithFailedSteps(status, failedSteps),
    blockers: [...blockers, ...failedStepBlockers(failedSteps)],
    ...(failedSteps.length > 0 ? { failedSteps } : {}),
    ...Object.fromEntries(order.flatMap((key) => (sections[key] === undefined ? [] : [[key, sections[key]]]))),
  };
}
