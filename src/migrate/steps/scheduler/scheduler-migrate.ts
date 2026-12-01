// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The `scheduler` step: move this installation's per-task rows in the OS scheduler (every shape
 * `parseScheduledInvocationArgv` reads, `--scheduler-context` rows included) to the one row that runs
 * `akm task dispatch` every minute. It applies `akm doctor scheduler sync --dispatch`'s plan (`buildSchedulerSyncPlan`)
 * as that sync does: when the config has no `scheduler.enabled`, the list `akm task dispatch` reads, it is first
 * written from what the rows ran; the rows are removed before the dispatch row is written, and a write after a failed
 * removal is held, because a task whose row and dispatch both start it in the same minute runs twice (only a steps
 * task takes a run lock, and only against a run still going). Afterwards the step reads the scheduler back: a missing
 * dispatch row is reported with what to run. The descriptors the removed `--scheduler-context` rows named move to the
 * backups directory. `akm doctor scheduler sync --no-dispatch` puts the per-task rows back. Like `akm task dispatch`,
 * the step does not check each task's target: that can need the search index, which `akm upgrade` builds after it
 * migrates, and a target that cannot start fails its run.
 */

import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { buildSchedulerSyncPlan, type SchedulerDeps } from "../../../commands/tasks/tasks";
import { loadConfig } from "../../../core/config/config";
import { getDataDir } from "../../../core/paths";
import { enabledRefsFromInstalled, schedulerEnabledRefs } from "../../../tasks/activation-config";
import { selectBackend } from "../../../tasks/backends";
import type { InstalledSchedulerBinding, SchedulerBackend } from "../../../tasks/backends/types";
import { applySchedulerOperations } from "../../../tasks/dispatch-mode";
import { isDispatchRow } from "../../../tasks/scheduler-binding";
import { withSchedulerLock } from "../../../tasks/scheduler-lock";
import { installedRowNativeId } from "../../../tasks/scheduler-sync";

export interface SchedulerMigrationSection {
  /** This installation's per-task rows: to move (before the step runs) or moved (after). */
  rows: string[];
  /** The refs `akm task dispatch` starts (`scheduler.enabled`). */
  enabled: string[];
  message: string;
  /** After a real apply: where the descriptors the removed `--scheduler-context` rows named were moved. */
  backupPath?: string;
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

type Move = Awaited<ReturnType<typeof buildSchedulerSyncPlan>> & {
  enabled: readonly string[];
  /** The rows listed before the move. */
  rows: readonly InstalledSchedulerBinding[];
};

/** The dispatch plan, or undefined when no row of this installation is left to move. */
async function planMove(deps: SchedulerDeps, dryRun: boolean): Promise<Move | undefined> {
  const rows = await taskRows(deps.backend ?? selectBackend());
  if (rows.length === 0) return undefined;
  const move = await buildSchedulerSyncPlan(deps, undefined, { dispatch: true, dryRun, checkTargets: false });
  if (move.plan.removed.length === 0) return undefined;
  // What dispatch starts: the list, or, on a config without one, what the sync writes from the rows.
  const config = loadConfig();
  return { ...move, rows, enabled: schedulerEnabledRefs(config) ?? enabledRefsFromInstalled(rows, config) };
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

const contextFiles = (rows: readonly InstalledSchedulerBinding[]) =>
  new Set(rows.flatMap((row) => (row.contextPath ? [path.resolve(row.contextPath)] : [])));

/** Move each descriptor a removed row named, and no row still names, into one backup directory. */
function backUpDescriptors(
  removed: readonly InstalledSchedulerBinding[],
  left: readonly InstalledSchedulerBinding[],
): string | undefined {
  const named = contextFiles(left);
  const files = [...contextFiles(removed)].filter((file) => !named.has(file) && fs.existsSync(file));
  if (files.length === 0) return undefined;
  const backupPath = path.join(getDataDir(), "backups", "scheduler-context", `${Date.now()}-${randomUUID()}`);
  fs.mkdirSync(backupPath, { recursive: true });
  for (const file of files) {
    const target = path.join(backupPath, path.basename(file));
    try {
      fs.renameSync(file, target);
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code !== "EXDEV") throw cause;
      fs.copyFileSync(file, target);
      fs.unlinkSync(file);
    }
  }
  return backupPath;
}

/** Read only: the rows `apply` would move, and the refs dispatch would start. */
export async function inspectSchedulerMigration(deps: SchedulerDeps = {}): Promise<SchedulerMigrationStatus> {
  return inspect(await planMove(deps, true));
}

/**
 * Remove the per-task rows, then install the dispatch row, as `akm doctor scheduler sync --dispatch` does, and read
 * the scheduler back. A failure throws, naming what was removed, whether the dispatch row is installed, and what to run.
 */
export async function applySchedulerMigration(deps: SchedulerDeps = {}): Promise<SchedulerMigrationStatus> {
  return withSchedulerLock(async () => {
    const preview = inspect(await planMove(deps, true));
    if (preview.status !== "ready") return preview;
    const move = await planMove(deps, false);
    if (move === undefined) return current;
    const { failures } = await applySchedulerOperations(move.sched, move.plan.operations, true);
    const after = await move.sched.list();
    const left = after.filter((row) => !isDispatchRow(row));
    const remaining = new Set(left.map(installedRowNativeId));
    const removed = move.rows.filter(
      (row) => move.plan.removed.includes(row.id) && !remaining.has(installedRowNativeId(row)),
    );
    const backupPath = backUpDescriptors(removed, left);
    const dispatchInstalled = after.some(isDispatchRow);
    if (failures.length > 0 || !dispatchInstalled) {
      const detail = failures.map((failure) => `${failure.path}: ${failure.reason}`).join("; ");
      throw new Error(
        `the move to the \`akm task dispatch\` row did not finish${detail ? ` (${detail})` : ""}. ` +
          `Removed: ${removed.map((row) => row.id).join(", ") || "none"}. The dispatch row is ` +
          `${dispatchInstalled ? "installed" : "NOT installed: the removed rows' tasks do not run until it is"}. ` +
          "Run `akm migrate apply` again, `akm doctor scheduler sync --dispatch` to write the dispatch row, or " +
          "`akm doctor scheduler sync --no-dispatch` to put the per-task rows back.",
      );
    }
    return {
      status: "current",
      scheduler: { ...section(move, "moved"), ...(backupPath !== undefined ? { backupPath } : {}) },
    };
  });
}
