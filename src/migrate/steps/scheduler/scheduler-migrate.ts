// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `scheduler` step: move this installation's per-task rows in the OS scheduler (every shape
 * `parseScheduledInvocationArgv` reads, `--scheduler-context` rows included) to the one row that runs
 * `akm task dispatch` every minute. It is `akm doctor scheduler sync --dispatch`'s plan (`buildSchedulerSyncPlan`),
 * which first writes what the rows ran as `scheduler.enabled` when the config has no such list, the list
 * `akm task dispatch` reads. Unlike that sync, the dispatch row is written before the old rows are removed, so a
 * failure leaves the old rows firing; the next apply removes what is left. `akm doctor scheduler sync --no-dispatch`
 * puts the per-task rows back.
 */

import { buildSchedulerSyncPlan, type SchedulerDeps } from "../../../commands/tasks/tasks";
import { loadConfig } from "../../../core/config/config";
import { enabledRefsFromInstalled, schedulerEnabledRefs } from "../../../tasks/activation-config";
import { selectBackend } from "../../../tasks/backends";
import type { InstalledSchedulerBinding, SchedulerBackend } from "../../../tasks/backends/types";
import { applySchedulerOperations } from "../../../tasks/dispatch-mode";
import { isDispatchRow } from "../../../tasks/scheduler-binding";
import { withSchedulerLock } from "../../../tasks/scheduler-lock";

export interface SchedulerMigrationSection {
  /** This installation's per-task rows: to move (before the step runs) or moved (after). */
  rows: string[];
  /** The refs `akm task dispatch` starts (`scheduler.enabled`). */
  enabled: string[];
  message: string;
  warnings?: string[];
}

export interface SchedulerMigrationStatus {
  status: "current" | "ready" | "blocked";
  blockers?: string[];
  /** Absent when this installation has no per-task row. */
  scheduler?: SchedulerMigrationSection;
}

const current: SchedulerMigrationStatus = { status: "current" };

/** The akm rows in the OS scheduler other than the dispatch row. A host with no scheduler holds none. */
async function taskRows(sched: SchedulerBackend): Promise<InstalledSchedulerBinding[]> {
  try {
    return (await sched.list()).filter((row) => !isDispatchRow(row));
  } catch (cause) {
    // No `crontab` binary: no row can exist (the same reading as the `scheduler-binary` health check).
    if (cause instanceof Error && /not found on PATH/.test(cause.message)) return [];
    throw cause;
  }
}

type Move = Awaited<ReturnType<typeof buildSchedulerSyncPlan>> & { enabled: readonly string[] };

/** The dispatch plan, or undefined when no row of this installation is left to move. */
async function planMove(deps: SchedulerDeps, dryRun: boolean): Promise<Move | undefined> {
  const rows = await taskRows(deps.backend ?? selectBackend());
  if (rows.length === 0) return undefined;
  const move = await buildSchedulerSyncPlan(deps, undefined, { dispatch: true, dryRun });
  if (move.plan.removed.length === 0) return undefined;
  // What dispatch starts: the list, or, on a config without one, what the sync writes from the rows.
  const config = loadConfig();
  return { ...move, enabled: schedulerEnabledRefs(config) ?? enabledRefsFromInstalled(rows, config) };
}

function section(move: Move, verb: "to move" | "moved"): SchedulerMigrationSection {
  const rows = [...move.plan.removed];
  return {
    rows,
    enabled: [...move.enabled],
    message: `scheduler: ${rows.length} per-task row(s) ${verb} to the \`akm task dispatch\` row`,
    ...(move.warnings.length > 0 ? { warnings: move.warnings } : {}),
  };
}

function inspect(move: Move | undefined): SchedulerMigrationStatus {
  if (move === undefined) return current;
  const failures = move.plan.failures.map(
    (failure) => `scheduler: ${failure.ref ?? failure.path}: ${failure.reason} The per-task rows are left in place.`,
  );
  return failures.length > 0
    ? { status: "blocked", blockers: failures, scheduler: section(move, "to move") }
    : { status: "ready", scheduler: section(move, "to move") };
}

/** Read only: the rows `apply` would move, and the refs dispatch would start. */
export async function inspectSchedulerMigration(deps: SchedulerDeps = {}): Promise<SchedulerMigrationStatus> {
  return inspect(await planMove(deps, true));
}

/** Install the dispatch row, then remove the per-task rows. A failure throws, and a row not yet removed stays. */
export async function applySchedulerMigration(deps: SchedulerDeps = {}): Promise<SchedulerMigrationStatus> {
  return withSchedulerLock(async () => {
    const preview = inspect(await planMove(deps, true));
    if (preview.status !== "ready") return preview;
    const move = await planMove(deps, false);
    if (move === undefined) return current;
    const writes = move.plan.operations.filter((operation) => operation.kind !== "remove");
    const removals = move.plan.operations.filter((operation) => operation.kind === "remove");
    for (const [operations, what] of [
      [writes, "writing the dispatch row"],
      [removals, "removing the per-task rows"],
    ] as const) {
      const { failures } = await applySchedulerOperations(move.sched, operations, false);
      if (failures.length > 0) {
        throw new Error(
          `${what} failed: ${failures.map((failure) => `${failure.path}: ${failure.reason}`).join("; ")}`,
        );
      }
    }
    return { status: "current", scheduler: section(move, "moved") };
  });
}
