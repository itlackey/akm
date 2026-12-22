// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm bundle rename <old> <new>` (D6) — the one command allowed to change a
 * bundle's key. A bundle id is a mass identity prefix: every durable ref this
 * tool minted (`entries.item_ref`/`bundle_id`, `proposals.ref`, a pending
 * proposal's `proposedTarget.source`, a workflow task_history row's
 * `target_ref`, a `workflow_runs.workflow_ref`, a `usage_events.entry_ref`, an
 * `events.ref`, an `asset_salience`/`asset_outcome` `asset_ref`, an
 * `improve_ledger.ref`, `scheduler.enabled[].ref`) carries it, and a hand-edited
 * `bundles` key strands all of it (see `src/indexer/bundle-identity-guard.ts`
 * §11.5). This module is the rekey transaction that guard's docstring points
 * to.
 *
 * Rewritten: the config `bundles` key, `defaultBundle`/`defaultWriteTarget`
 * when they name the old id, every `scheduler.enabled[].ref` with the old
 * `//` prefix, the lockfile entry id, and the index/state rows above. State
 * rows follow a bundle by its name (§0.2 P8), so the proposals, improve runs
 * and improve ledger rows filed under the old id are re-filed under the new
 * one (`src/storage/bundle-id-columns.ts` lists the columns). A git bundle's
 * checkout at `$DATA/bundles/<old>` moves to `$DATA/bundles/<new>`, and the
 * index is rebuilt so its rows name the files where they now are.
 *
 * Reported, never rewritten: refs inside bundle CONTENT (xrefs,
 * `supersededBy`, task `uses:`) — rewriting a bundle's own files is
 * `akm mv`/editing territory, not a config-identity rename. `--dry-run`
 * (and every real run) lists the indexed files that still spell the old
 * `<old>//` prefix so the operator can follow up.
 */

import fs from "node:fs";
import { bundleRefToString, parseBundleRef } from "../../core/asset/asset-ref";
import { findAsset } from "../../core/assets/read";
import { validateExplicitBundleName } from "../../core/bundle-id";
import { resolveStashDir } from "../../core/common";
import type { AkmConfig, BundleConfigEntry } from "../../core/config/config";
import { loadConfig, mutateConfig } from "../../core/config/config";
import { NotFoundError, UsageError } from "../../core/errors";
import { getDbPath } from "../../core/paths";
import { buildIndex } from "../../indexer/index-build";
import { readLockfile, renameLockEntry } from "../../integrations/lockfile";
import { moveBundleCheckout } from "../../sources/providers/git-checkout";
import { renameStateBundleId } from "../../storage/bundle-id-columns";
import { renameEventRefs } from "../../storage/repositories/events-repository";
import { renameImproveLedgerRefs } from "../../storage/repositories/improve-ledger-repository";
import {
  closeDatabase,
  openIndexDatabase,
  openReadonlyExistingDatabase,
} from "../../storage/repositories/index-connection";
import { getRefsAndFilesByBundle, renameEntriesBundleId } from "../../storage/repositories/index-entries-repository";
import { renameAssetOutcomeRefs } from "../../storage/repositories/outcome-repository";
import {
  countProposalsForBundleRename,
  renameProposalsBundleRef,
} from "../../storage/repositories/proposals-repository";
import { renameAssetSalienceRefs } from "../../storage/repositories/salience-repository";
import {
  countTaskHistoryTargetRefs,
  renameTaskHistoryTargetRefs,
} from "../../storage/repositories/task-history-repository";
import { renameUsageEventRefs } from "../../storage/repositories/usage-events-repository";
import {
  countWorkflowRunRefsForRename,
  renameWorkflowRunRefs,
} from "../../storage/repositories/workflow-runs-repository";
import { getStateDbPath, withStateDb } from "../../storage/state-db";
import { selectBackend } from "../../tasks/backends";
import type { InstalledSchedulerBinding, SchedulerBackend } from "../../tasks/backends/types";
import { installedRowScope, type SchedulerBundleScope } from "../../tasks/scheduler-sync";
import { bundleScope, listInstalledRows, resolveTaskReadBundle, type TasksSyncResult } from "../tasks/tasks";

export interface BundleRenamePlan {
  oldId: string;
  newId: string;
  config: {
    defaultBundleChanges: boolean;
    defaultWriteTargetChanges: boolean;
    /** `scheduler.enabled` refs that carry the old `<old>//` prefix. */
    schedulerRefs: string[];
  };
  lock: { present: boolean };
  index: { entries: number };
  state: { proposalRefs: number; proposalTargets: number; taskHistoryRefs: number; workflowRunRefs: number };
  /**
   * Active and blocked workflow runs of the renamed bundle. Their `workflow_ref` is
   * rewritten, but each run's frozen plan keeps the old qualified refs, so the
   * operator finishes or abandons them.
   */
  activeWorkflowRuns: Array<{ id: string; workflowRef: string; status: string }>;
  /** Indexed files under the bundle whose content still spells `<old>//` — reported, not rewritten. */
  contentRefs: string[];
  /**
   * Installed native scheduler rows (cron line, launchd plist, scheduled
   * task) whose invocation still names the old bundle — best-effort, empty
   * when the active backend cannot list its rows. A real
   * run's post-rename `akm task sync` replaces these; `--dry-run` lists them
   * so the plan shows what that sync will touch.
   */
  nativeSchedulerRows: string[];
}

export interface BundleRenameResult extends BundleRenamePlan {
  /** `false` for `--dry-run`: nothing below was written. */
  applied: boolean;
  /**
   * Outcome of re-syncing native scheduler rows under the new bundle id,
   * run immediately after the state rewrite below. Absent on `--dry-run`
   * (nothing was renamed yet to sync against). `ok` is `false` both when
   * the sync call itself threw (`error` carries the message, no `result`)
   * and when it returned with one or more `result.failures` — a binding
   * that failed to prepare has already lost its old native row (see
   * `removeStaleNativeSchedulerRows`) and is not scheduled until
   * `akm task sync` is re-run. Reported here, never thrown either way —
   * config, index, and state are already renamed by the time this runs.
   */
  taskSync?: { ok: boolean; result: TasksSyncResult } | { ok: false; error: string };
}

/** Throws if `newId` cannot become `oldId`'s new key. Re-run under the config lock at apply time. */
function validateRename(config: AkmConfig, oldId: string, newId: string): void {
  if (!config.bundles?.[oldId]) {
    throw new NotFoundError(`No configured bundle named "${oldId}".`, "SOURCE_NOT_FOUND");
  }
  if (oldId === newId) {
    throw new UsageError(`"${oldId}" and "${newId}" are the same bundle name.`, "INVALID_FLAG_VALUE");
  }
  const withoutOld = { ...(config.bundles ?? {}) };
  delete withoutOld[oldId];
  validateExplicitBundleName(withoutOld, newId);
}

function bundleOfRef(ref: string): string | undefined {
  try {
    return parseBundleRef(ref).bundle;
  } catch {
    return undefined;
  }
}

function schedulerRefsToRewrite(config: AkmConfig, oldId: string): string[] {
  return (config.scheduler?.enabled ?? []).filter((ref) => bundleOfRef(ref) === oldId);
}

function renameBundleInConfig(config: AkmConfig, oldId: string, newId: string): AkmConfig {
  validateRename(config, oldId, newId);
  const bundles: Record<string, BundleConfigEntry> = {};
  for (const [key, entry] of Object.entries(config.bundles ?? {})) {
    bundles[key === oldId ? newId : key] = entry;
  }
  const enabled = config.scheduler?.enabled;
  const scheduler =
    enabled === undefined
      ? config.scheduler
      : {
          ...config.scheduler,
          enabled: enabled.map((ref) =>
            bundleOfRef(ref) === oldId ? bundleRefToString({ ...parseBundleRef(ref), bundle: newId }) : ref,
          ),
        };
  return {
    ...config,
    bundles,
    ...(config.defaultBundle === oldId ? { defaultBundle: newId } : {}),
    ...(config.defaultWriteTarget === oldId ? { defaultWriteTarget: newId } : {}),
    ...(scheduler ? { scheduler } : {}),
  };
}

/** The indexed assets (the rows already read into `rows`) whose content still spells `<oldId>//`, as the files that hold them, best-effort. */
function filesStillMentioning(rows: Array<{ ref: string; filePath: string }>, oldId: string): string[] {
  const needle = `${oldId}//`;
  const hits: string[] = [];
  for (const row of rows) {
    try {
      const asset = findAsset(row.ref);
      if (asset?.entry.content().includes(needle)) {
        // asset-io: display the indexed files that still mention the old id are listed
        hits.push(asset.entry.file ?? row.filePath);
      }
    } catch {
      // Best-effort: a since-removed or unreadable asset is skipped, not fatal —
      // this scan is a report, not a correctness requirement.
    }
  }
  return hits;
}

/** True when an installed binding's invocation names `bundleId` — either as a `task run` entry's `--bundle <id>` argument, or as a `workflow run <id>//…` ref. */
function invocationNamesBundle(invocation: readonly string[] | undefined, bundleId: string): boolean {
  if (!invocation) return false;
  for (let i = 0; i < invocation.length; i++) {
    const token = invocation[i];
    if (token === bundleId && invocation[i - 1] === "--bundle") return true;
    if (token?.startsWith(`${bundleId}//`)) return true;
  }
  return false;
}

/**
 * The installed rows that belong to `bundleName`, by the attribution a sync uses: the rows of the primary bundle must
 * carry this installation's working stash, and those of any other bundle are told by name. Empty when the bundle cannot
 * be resolved.
 */
async function installedRowsOfBundle(
  sched: SchedulerBackend,
  bundleName: string,
): Promise<InstalledSchedulerBinding[]> {
  let scope: SchedulerBundleScope;
  try {
    scope = bundleScope(bundleName, resolveTaskReadBundle(undefined, bundleName).source.path);
  } catch {
    return [];
  }
  return (await listInstalledRows(sched)).filter((row) => installedRowScope(row, [scope]) !== undefined);
}

/**
 * This installation's installed native scheduler rows whose invocation names `oldId`, best-effort (a backend whose
 * listing throws reports none). A row another installation wrote is not this one's to replace or remove.
 */
async function nativeSchedulerRowsNamingBundle(
  sched: SchedulerBackend,
  oldId: string,
): Promise<InstalledSchedulerBinding[]> {
  try {
    return (await installedRowsOfBundle(sched, oldId)).filter((entry) =>
      invocationNamesBundle(entry.invocation, oldId),
    );
  } catch {
    return [];
  }
}

/**
 * Build the rename plan — every count and ref this rename would touch — by
 * reading, never writing. Shared by `--dry-run` and a real run so the two
 * can never disagree about what was reported vs. what happened.
 */
async function buildPlan(
  config: AkmConfig,
  oldId: string,
  newId: string,
  staleRows: readonly InstalledSchedulerBinding[],
): Promise<BundleRenamePlan> {
  const schedulerRefs = schedulerRefsToRewrite(config, oldId);
  const lockPresent = readLockfile().some((entry) => entry.id === oldId);
  const nativeSchedulerRows = staleRows.map((entry) => entry.invocation?.join(" ") ?? entry.id);

  let indexEntries = 0;
  let contentRefs: string[] = [];
  const readIndexDb = openReadonlyExistingDatabase(getDbPath());
  if (readIndexDb) {
    try {
      const rows = getRefsAndFilesByBundle(readIndexDb, oldId);
      indexEntries = rows.length;
      contentRefs = filesStillMentioning(rows, oldId);
    } finally {
      closeDatabase(readIndexDb);
    }
  }

  let proposalRefs = 0;
  let proposalTargets = 0;
  let taskHistoryRefs = 0;
  let workflowRunRefs = 0;
  let activeWorkflowRuns: BundleRenamePlan["activeWorkflowRuns"] = [];
  // asset-io: state
  if (fs.existsSync(getStateDbPath())) {
    withStateDb((db) => {
      const counts = countProposalsForBundleRename(db, oldId);
      proposalRefs = counts.refs;
      proposalTargets = counts.targets;
      taskHistoryRefs = countTaskHistoryTargetRefs(db, oldId);
      const runs = countWorkflowRunRefsForRename(db, oldId);
      workflowRunRefs = runs.refs;
      activeWorkflowRuns = runs.active;
    });
  }

  return {
    oldId,
    newId,
    config: {
      defaultBundleChanges: config.defaultBundle === oldId,
      defaultWriteTargetChanges: config.defaultWriteTarget === oldId,
      schedulerRefs,
    },
    lock: { present: lockPresent },
    index: { entries: indexEntries },
    state: { proposalRefs, proposalTargets, taskHistoryRefs, workflowRunRefs },
    activeWorkflowRuns,
    contentRefs,
    nativeSchedulerRows,
  };
}

function taskSyncErrorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

/**
 * Remove this installation's installed native rows still naming `oldId`, best-effort,
 * before the sync below installs the new-named ones. Without this, a plain
 * `akmTasksSync(deps, newId)` alone cannot clean the old rows up: a task
 * binding's native id depends only on the task id, so the OLD row and the
 * new one it should become collide on that id, and `installedRowScope`
 * (scheduler-sync.ts) attributes a row by the bundle NAME it was installed
 * under — the physical-path check only confirms a name match, it never
 * substitutes for one — so the sync reports the old row as another bundle's
 * and leaves the new binding out instead of replacing it. A workflow binding's native id
 * depends on its fully-qualified ref instead, so old and new never collide
 * at all and the old row would otherwise be left installed forever. Both
 * fail the same way this function fixes: uninstall the exact native rows
 * `nativeSchedulerRowsNamingBundle` already found, by their native id, so
 * the sync that follows starts from a clean slate.
 */
async function removeStaleNativeSchedulerRows(
  sched: SchedulerBackend,
  staleRows: readonly InstalledSchedulerBinding[],
): Promise<void> {
  for (const entry of staleRows) {
    try {
      await sched.uninstall(entry.nativeId ?? entry.id);
    } catch {
      // Best-effort: a row this process can't remove is left for the
      // operator's own `akm task sync` to reconcile, same as every other
      // per-item failure the sync itself reports rather than throws.
    }
  }
}

/**
 * Rename a configured bundle's key everywhere akm itself persists it. With
 * `dryRun: true`, only {@link buildPlan} runs — nothing is written, matching
 * a `applied: false` result the caller renders as the plan. `deps.backend`
 * lets a caller (tests) inject a fake scheduler backend instead of the real
 * OS one `selectBackend()` would otherwise pick. `deps.syncTasks` is how the
 * caller provides the post-rename task sync. The `akm bundle rename`
 * handler supplies `akmTasksSync`.
 */
export async function renameBundle(
  oldId: string,
  newId: string,
  options: { dryRun?: boolean } = {},
  deps: {
    backend?: SchedulerBackend;
    syncTasks: (newId: string, sched: SchedulerBackend) => Promise<TasksSyncResult>;
  },
): Promise<BundleRenameResult> {
  const config = loadConfig();
  validateRename(config, oldId, newId);
  const sched = deps.backend ?? selectBackend();
  const staleRows = await nativeSchedulerRowsNamingBundle(sched, oldId);
  const plan = await buildPlan(config, oldId, newId, staleRows);
  if (options.dryRun) return { ...plan, applied: false };

  // A git bundle's checkout is named for the bundle: move it first, so a refused move leaves everything as it was.
  const moved = config.bundles?.[oldId]?.git !== undefined && moveBundleCheckout(oldId, newId);

  // Config: the bundles key, defaultBundle/defaultWriteTarget, and every
  // scheduler.enabled[].ref with the old `//` prefix — all under one write
  // (validated again inside the config lock).
  mutateConfig((current) => renameBundleInConfig(current, oldId, newId));

  // Lockfile: the resolved-install entry id (no-op for a bundle with none,
  // e.g. a plain filesystem bundle).
  await renameLockEntry(oldId, newId);

  // Index: bundle_id/item_ref on every entry row (see index-entries-repository's
  // renameEntriesBundleId docstring for why no FTS/vector rebuild is needed).
  const readIndexDb = openReadonlyExistingDatabase(getDbPath());
  if (readIndexDb) {
    closeDatabase(readIndexDb);
    const writeIndexDb = openIndexDatabase(getDbPath());
    try {
      renameEntriesBundleId(writeIndexDb, oldId, newId);
    } finally {
      closeDatabase(writeIndexDb);
    }
  }

  // State: the bundle_id of every proposal, improve run and ledger row (they follow the bundle's
  // name), proposals.ref, a pending proposal's proposedTarget.source,
  // workflow task_history.target_ref, workflow_runs.workflow_ref, and the
  // learned history keyed by item ref: usage_events.entry_ref (search ranking
  // counts feedback by it), events.ref and improve_ledger.ref (improve reads
  // feedback and its own attempts by them), and asset_salience/asset_outcome.asset_ref.
  // asset-io: state
  if (fs.existsSync(getStateDbPath())) {
    withStateDb((db) => {
      renameStateBundleId(db, oldId, newId);
      renameProposalsBundleRef(db, oldId, newId);
      renameTaskHistoryTargetRefs(db, oldId, newId);
      renameWorkflowRunRefs(db, oldId, newId);
      renameUsageEventRefs(db, oldId, newId);
      renameEventRefs(db, oldId, newId);
      renameImproveLedgerRefs(db, oldId, newId);
      renameAssetSalienceRefs(db, oldId, newId);
      renameAssetOutcomeRefs(db, oldId, newId);
    });
  }

  // The moved checkout's index rows still name the files at the old directory.
  if (moved) await buildIndex({ stashDir: resolveStashDir() });

  // Scheduler: remove native rows still naming `<old>//` (see
  // removeStaleNativeSchedulerRows for why a plain sync alone can't do
  // this), then re-sync so a scheduled run's invocation stops naming the
  // old bundle the moment the rename applies, instead of waiting on the
  // operator to run `akm task sync` by hand. Reported, never thrown:
  // config/index/state above are already renamed by this point, so a sync
  // problem must not make the rename itself look like it failed. `ok` is
  // false both when the sync call throws and when it comes back with
  // `result.failures` — a binding that failed to prepare has already lost
  // its old native row above and is not scheduled until a retry.
  let taskSync: BundleRenameResult["taskSync"];
  try {
    await removeStaleNativeSchedulerRows(sched, staleRows);
    const result = await deps.syncTasks(newId, sched);
    taskSync = { ok: result.failures.length === 0, result };
  } catch (cause) {
    taskSync = { ok: false, error: taskSyncErrorMessage(cause) };
  }

  return { ...plan, applied: true, taskSync };
}
