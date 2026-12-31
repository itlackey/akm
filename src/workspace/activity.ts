// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Observability read models: the overview, the week's pulse, health, retrieval and impact trends, task history. */

import fs from "node:fs";
import os from "node:os";
import { countDesktopUse } from "../cli/desktop-usage";
import { reportUsageIfDue } from "../cli/usage-report";
import { parseHealthSince } from "../commands/health";
import type { AkmHealthResult } from "../commands/health/types";
import { buildTasks } from "../commands/metrics/collect";
import { akmMetrics, metricsWindow, readSearchRows, readUsageRows } from "../commands/metrics/metrics";
import { NotFoundError, UsageError } from "../core/errors";
import { openDatabase } from "../storage/database";
import { buildTaskRunId, getLogsDbPath, queryTaskLogs } from "../storage/logs-db";
import {
  getImproveRunById,
  type ImproveRunMetrics,
  type ImproveRunRow,
  listImproveRunOutcomes,
  listRecentImproveRuns,
} from "../storage/repositories/improve-runs-repository";
import {
  decodeTaskHistoryMetadata,
  queryTaskHistory,
  type TaskHistoryRow,
} from "../storage/repositories/task-history-repository";
import { WorkflowRunsRepository } from "../storage/repositories/workflow-runs-repository";
import { applyReadonlyPragmas } from "../storage/sqlite-pragmas";
import { classifyAttempt, hereNow } from "../tasks/run/attempt-liveness";
import { pkgVersion } from "../version";
import { listWorkflowRunSummaries, readWorkflowStatus } from "../workflows/runtime/runs";
import { InvalidCommandResponse, runCli } from "./cli-child";
import { pChart, rollingSearch, weekRange } from "./derive";
import { filledActivity, retrievalSeries } from "./metrics";
import { isUserEvent } from "./misses";
import { clampLimit, hasStateDb, section, stateDbUnavailable, withReadonlyStateDb } from "./readers";
import { weekDays } from "./stats";

export { hostVersion } from "./host-version";
export { improveImpact } from "./impact";
export { overviewPulse as pulse } from "./pulse";

const IMPROVE_RUNS_SHOWN = 10;
/** The checks take seconds. One that hangs, on a dead network mount for instance, must not hold every later report. */
const HEALTH_TIMEOUT_MS = 120_000;

/** The fields every health report has. */
const HEALTH_FIELDS: Record<Exclude<keyof AkmHealthResult, "runs" | "windows" | "deltas" | "report">, true> = {
  schemaVersion: true,
  ok: true,
  status: true,
  since: true,
  hardChecks: true,
  advisories: true,
  metrics: true,
  improve: true,
};
const isHealthReport = (report: object): report is AkmHealthResult =>
  Object.keys(HEALTH_FIELDS).every((field) => field in report);

/**
 * What `akm doctor --read-only` finds, without the scheduler report it adds for a person, run by the bundled CLI in
 * a process of its own: the checks start programs, walk akm's folders and read all of state.db, and the host answers
 * its other requests meanwhile. Where akm has not recorded anything yet there is nothing to check, which is no
 * failure to show a person; the command itself still fails there, for a script that expects a state.db.
 */
export async function health({
  probe = false,
  windowCompare,
  signal,
}: {
  probe?: boolean;
  windowCompare?: string;
  signal?: AbortSignal | undefined;
} = {}): Promise<AkmHealthResult> {
  const report: object = await runCli(
    [
      "doctor",
      "--read-only",
      "--no-scheduler",
      "--group-by=run",
      "--detail=full",
      ...(probe ? [] : ["--no-probe"]),
      ...(windowCompare ? [`--window-compare=${windowCompare}`] : []),
    ],
    { report: true, signal, timeout: HEALTH_TIMEOUT_MS },
  );
  if (!isHealthReport(report)) throw new InvalidCommandResponse();
  if (hasStateDb()) return report;
  const hardChecks = report.hardChecks.map((check) => ({
    ...check,
    status: "unknown" as const,
    reason: "idle" as const,
    message: "akm has not recorded anything yet.",
  }));
  return { ...report, ok: true, status: "pass", hardChecks };
}

export function meta() {
  return {
    version: pkgVersion,
    hostname: os.hostname(),
    runtime: process.versions.bun ? "bun" : "node",
  };
}

/** The Desktop daily usage report: sent at most once a UTC day however often it is tried, never throws, `true` when sent. */
export function reportUsage(): Promise<boolean> {
  return reportUsageIfDue({ surface: "desktop" });
}

/** Count one use of a Desktop page (`page library/search`) or API route (`GET search`), by the name Desktop gave it. */
export function recordUse(name: string, failed = false): void {
  countDesktopUse(name, failed);
}

const IMPROVE_ERRORS_SHOWN = 20;

/** One persisted improve run, projected to what the overview shows. Tolerant: a row from an older release just has fewer fields. */
function summarizeImproveRun(row: ReturnType<typeof listRecentImproveRuns>[number] | ImproveRunRow) {
  let result: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.result_json);
    if (parsed && typeof parsed === "object") result = parsed as Record<string, unknown>;
  } catch {
    // An unparseable result still has a row worth listing.
  }
  const byProcess: Record<string, { calls: number; failures: number }> = {};
  const usage = result.usageReport as { byProcessEngineModel?: unknown } | undefined;
  for (const entry of Array.isArray(usage?.byProcessEngineModel) ? usage.byProcessEngineModel : []) {
    const { process, calls, failures } = entry as { process?: string; calls?: number; failures?: number };
    if (!process) continue;
    const bucket = byProcess[process] ?? { calls: 0, failures: 0 };
    bucket.calls += calls ?? 0;
    bucket.failures += failures ?? 0;
    byProcess[process] = bucket;
  }
  // The run's own persisted usage report, as recorded (never recomputed from events, which carry no run id).
  const usageRows = Array.isArray(usage?.byProcessEngineModel) ? usage.byProcessEngineModel : [];
  const usageByTarget = usageRows.flatMap((entry) => {
    const e = entry as Record<string, unknown>;
    if (typeof e.process !== "string") return [];
    const n = (key: string) => (typeof e[key] === "number" ? (e[key] as number) : 0);
    return [
      {
        process: e.process,
        engine: typeof e.engine === "string" ? e.engine : null,
        model: typeof e.model === "string" ? e.model : null,
        calls: n("calls"),
        failures: n("failures"),
        promptTokens: n("promptTokens"),
        completionTokens: n("completionTokens"),
        totalTokens: n("totalTokens"),
        usageCalls: typeof e.usageCalls === "number" ? e.usageCalls : null,
      },
    ];
  });
  const noCalls = (usage as { noCalls?: unknown } | undefined)?.noCalls;
  const failedActions = (Array.isArray(result.actions) ? result.actions : []).flatMap((action) => {
    const a = action as { ref?: unknown; mode?: unknown; result?: { ok?: unknown; error?: unknown } };
    return a.result?.ok === false && typeof a.result.error === "string" && typeof a.ref === "string"
      ? [{ ref: a.ref, mode: String(a.mode ?? ""), error: a.result.error }]
      : [];
  });
  const terminated = result.terminated as { reason?: unknown; at?: unknown; errorMessage?: unknown } | undefined;
  const started = Date.parse(row.started_at);
  const completed = Date.parse(row.completed_at ?? "");
  return {
    id: row.id,
    startedAt: row.started_at,
    completedAt: row.completed_at,
    ok: row.ok === 1,
    durationMs:
      Number.isFinite(started) && Number.isFinite(completed) && completed >= started ? completed - started : null,
    strategy: row.strategy,
    scope: { mode: row.scope_mode, ...(row.scope_value ? { value: row.scope_value } : {}) },
    modelCalls: {
      total: Object.values(byProcess).reduce((sum, bucket) => sum + bucket.calls, 0),
      failures: Object.values(byProcess).reduce((sum, bucket) => sum + bucket.failures, 0),
      byProcess,
    },
    usage: usageByTarget,
    noCalls: Array.isArray(noCalls) ? noCalls : [],
    terminated:
      terminated && typeof terminated.reason === "string"
        ? {
            reason: terminated.reason,
            at: typeof terminated.at === "string" ? terminated.at : null,
            errorMessage: typeof terminated.errorMessage === "string" ? terminated.errorMessage : null,
          }
        : null,
    errors: { count: failedActions.length, shown: failedActions.slice(0, IMPROVE_ERRORS_SHOWN) },
    preRunSync: result.preRunSync ?? null,
    sync: result.sync ?? null,
    triage: result.triage ?? null,
  };
}

function failingTasks(rows: TaskHistoryRow[]) {
  return buildTasks(rows.length, rows)
    .byTask.filter((task) => task.failed > 0)
    .sort(
      (a, b) =>
        b.failed / b.runs - a.failed / a.runs ||
        b.failed - a.failed ||
        b.runs - a.runs ||
        a.taskId.localeCompare(b.taskId),
    )
    .slice(0, 20);
}

export async function overview(input: { probe?: boolean; metricsSince?: string } = {}) {
  const errors: Record<string, string> = {};
  const report = await section(errors, "health", () => health({ probe: input.probe === true, windowCompare: "24h" }));
  const metrics = await section(errors, "metrics", () => akmMetrics({ since: input.metricsSince || "30d" }));
  const stateReads = await section(errors, "state", () =>
    withReadonlyStateDb(
      (db) => ({
        improveRuns: listRecentImproveRuns(db, IMPROVE_RUNS_SHOWN).map(summarizeImproveRun),
        // Rank the complete window in the order of the bars (failed runs over runs), not the metrics top-20 by volume.
        taskFailures: metrics ? failingTasks(queryTaskHistory(db, metrics.window)) : null,
      }),
      null,
    ),
  );
  if (stateReads === null && !errors.state) errors.state = "The state database is behind on migrations.";
  return {
    health: report,
    metrics: metrics
      ? {
          ...metrics,
          usage: { ...metrics.usage, daily: filledActivity(metrics.usage.daily, metrics.window) },
        }
      : null,
    improveRuns: stateReads?.improveRuns ?? [],
    taskFailures: stateReads?.taskFailures ?? null,
    ...(Object.keys(errors).length > 0 ? { errors } : {}),
  };
}

/** `acceptedCount` of an improve run's stored metrics: the actions that wrote a change. */
function changesOf(metrics: string | null): number | null {
  try {
    const count = (JSON.parse(metrics ?? "null") as Partial<ImproveRunMetrics> | null)?.acceptedCount;
    return typeof count === "number" ? count : null;
  } catch {
    return null;
  }
}

/**
 * The improve runs that started in the window, newest first, as a list shows them: when, how long, the outcome, and for
 * a run that did not succeed why it stopped or the first error it recorded. `changes` is how many assets it wrote a
 * change for, or `null` when that was not recorded. `improveRun` has one run in full.
 */
export function improveRuns(input: { since?: string } = {}) {
  const window = windowOf(input.since, "30d");
  const result = withReadonlyStateDb(
    (db) => ({
      available: true as const,
      window,
      runs: listImproveRunOutcomes(db, window.since).map((row) => {
        const run = summarizeImproveRun(row);
        const { id, startedAt, completedAt, ok, durationMs, strategy, scope, terminated } = run;
        const error = terminated?.errorMessage ?? run.errors.shown[0]?.error ?? null;
        return {
          id,
          startedAt,
          completedAt,
          ok,
          durationMs,
          strategy,
          scope,
          terminated: terminated !== null,
          error,
          changes: changesOf(row.metrics_json),
        };
      }),
    }),
    null,
  );
  return result ?? { ...stateDbUnavailable(), window, runs: [] };
}

/** One improve run by id, however old (the overview lists only the latest 10). Same shape as an `improveRuns` entry. */
export function improveRun(input: { id: string }) {
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  if (!id) throw new UsageError("An improve run id is required.", "MISSING_REQUIRED_ARGUMENT");
  const read = withReadonlyStateDb((db) => {
    const row = getImproveRunById(db, id);
    return row ? summarizeImproveRun(row) : undefined;
  }, null);
  if (!read) throw new NotFoundError(`No improve run found with id "${id}".`, "IMPROVE_RUN_NOT_FOUND");
  return read;
}

/** A run's status, with an attempt whose process is gone as `interrupted`: the rule `akm task history` uses. */
function runStatus(rows: TaskHistoryRow[]): (row: TaskHistoryRow) => string {
  const here = rows.some((row) => row.status === "active") ? hereNow() : undefined;
  return (row) =>
    here && row.status === "active" && classifyAttempt(row, here) === "interrupted" ? "interrupted" : row.status;
}

/** A task's runs that started from `since` to `until`, both included, so a run's own start as both reads that one run. */
export function taskHistory(input: { taskId?: string; since?: string; until?: string; limit?: number }) {
  const taskId = (input.taskId ?? "").trim();
  if (!taskId) throw new UsageError("A taskId is required.", "MISSING_REQUIRED_ARGUMENT");
  const now = new Date().toISOString();
  const window = {
    since: parseHealthSince(input.since || "30d"),
    until: input.until ? parseHealthSince(input.until) : now,
  };
  if (Date.parse(window.since) >= Date.parse(now) || window.since > window.until)
    throw new UsageError("since must be earlier than until and than now.", "INVALID_FLAG_VALUE");
  const limit = clampLimit(input.limit);
  return withReadonlyStateDb(
    (db) => {
      const rows = queryTaskHistory(db, { ...window, taskId });
      const status = runStatus(rows);
      const runs = rows.slice(0, limit).map((row) => {
        let metadata: ReturnType<typeof decodeTaskHistoryMetadata> | null = null;
        try {
          metadata = decodeTaskHistoryMetadata(row.metadata_json);
        } catch {
          /* Unknown historical detail stays unknown. */
        }
        return {
          status: status(row),
          startedAt: row.started_at,
          durationMs: metadata?.durationMs ?? null,
          trigger: metadata?.trigger ?? null,
          targetKind: row.target_kind ?? null,
          targetRef: row.target_ref ?? null,
          engine: metadata?.engine ?? null,
          bundle: metadata?.bundle ?? null,
          detail: metadata?.detail ?? null,
          // A steps task (Experimental): each step without its stored result, which can be large.
          steps: metadata?.steps?.map(({ result: _result, ...step }) => step) ?? null,
        };
      });
      return { available: true, totalCount: rows.length, count: runs.length, runs };
    },
    { available: false, totalCount: 0, count: 0, runs: [] },
  );
}

/** Most log lines one run's output returns; a longer log says it was cut. */
const LOG_LINES_MAX = 500;

/**
 * One task run's recorded output, as `logs.db` holds it (`taskId` and `startedAt` as `taskHistory` lists them), oldest
 * line first. Read-only: a missing `logs.db` is `available: false`, and nothing is created or migrated.
 */
export function taskRunLog(input: { taskId?: string; startedAt?: string }) {
  const taskId = (input.taskId ?? "").trim();
  const startedAt = (input.startedAt ?? "").trim();
  if (!taskId || !startedAt)
    throw new UsageError("A taskId and the run's startedAt are required.", "MISSING_REQUIRED_ARGUMENT");
  const dbPath = getLogsDbPath();
  // asset-io: state
  if (!fs.existsSync(dbPath)) return { available: false as const, reason: "absent" as const };
  const db = openDatabase(dbPath, { readonly: true, create: false });
  try {
    applyReadonlyPragmas(db);
    const rows = queryTaskLogs(db, { runId: buildTaskRunId(taskId, startedAt), limit: LOG_LINES_MAX + 1 });
    return {
      available: true as const,
      truncated: rows.length > LOG_LINES_MAX,
      lines: rows.slice(0, LOG_LINES_MAX).map(({ stream, level, line }) => ({ stream, level, line })),
    };
  } finally {
    db.close();
  }
}

/** The per-day search series over a longer window than the Overview's, for the Improve impact trend. */
export function retrievalTrend(input: { since?: string } = {}) {
  const window = metricsWindow(input.since || "90d");
  const rows = withReadonlyStateDb((db) => readSearchRows(db, window), null);
  if (!rows) return stateDbUnavailable();
  const series = retrievalSeries(rows, window);
  // The same days by ISO week, for a p-chart of the share that found nothing.
  const first = series.daily[0]?.date;
  const weeks = first ? weekRange(first, window.until.slice(0, 10)) : [];
  const byDate = new Map(series.daily.map((d) => [d.date, d]));
  const perWeek = weeks.map((week) => {
    const days = weekDays(week).map((date) => byDate.get(date));
    return {
      week,
      x: days.reduce((sum, d) => sum + (d?.zeroResults ?? 0), 0),
      n: days.reduce((sum, d) => sum + (d?.measured ?? 0), 0),
      // A day akm has no row for (before the first recorded day) or marks partial makes the week partial.
      partial: days.some((d) => d === undefined || d.partial === true),
    };
  });
  const chart = pChart(perWeek);
  return {
    available: true as const,
    daily: series.daily.map(({ measured: _measured, ...day }) => day),
    weekly: chart.points,
    rolling: rollingSearch(series.daily, window.until),
    centre: chart.centre,
    enoughHistory: chart.enough,
  };
}

/** Most runs or events one window read returns; a longer window says it was cut. */
const WINDOW_ROWS_MAX = 20000;

/** A window ending now, from a `since` such as `30d` (the metrics window). */
function windowOf(since: string | undefined, fallback: string) {
  return metricsWindow(since || fallback);
}

/**
 * Every scheduled-task run that started in the window, for all tasks, newest first: what started it (`schedule`,
 * `manual`, or `null` when not recorded), its outcome, how long it took, and the recorded failure. `taskHistory` has one
 * task's runs with their engine and steps.
 */
export function taskRuns(input: { since?: string } = {}) {
  const window = windowOf(input.since, "30d");
  const result = withReadonlyStateDb((db) => {
    // Newest first, so the cut drops the oldest runs.
    const rows = queryTaskHistory(db, { ...window, limit: WINDOW_ROWS_MAX + 1 });
    const status = runStatus(rows);
    const runs = rows.slice(0, WINDOW_ROWS_MAX).map((row) => {
      let metadata: ReturnType<typeof decodeTaskHistoryMetadata> | null = null;
      try {
        metadata = decodeTaskHistoryMetadata(row.metadata_json);
      } catch {
        /* Unknown historical detail stays unknown. */
      }
      return {
        taskId: row.task_id,
        status: status(row),
        startedAt: row.started_at,
        finishedAt: row.completed_at ?? row.failed_at ?? null,
        durationMs: metadata?.durationMs ?? null,
        trigger: metadata?.trigger ?? null,
        targetKind: row.target_kind ?? null,
        targetRef: row.target_ref ?? null,
        detail: metadata?.detail ?? null,
      };
    });
    return { available: true as const, window, truncated: rows.length > runs.length, runs };
  }, null);
  return result ?? { ...stateDbUnavailable(), window, truncated: false, runs: [] };
}

/**
 * The workflow runs created in the window, or still active, newest first: what `akm workflow list` lists, with the
 * agent harness and session that started each when it was recorded. Child runs are part of their parent's trace. Read
 * on the read-only state connection: a not yet migrated state.db is `available: false`, and nothing is created or
 * migrated.
 */
export function workflowRuns(input: { since?: string } = {}) {
  const window = windowOf(input.since, "30d");
  const since = Date.parse(window.since);
  const result = withReadonlyStateDb((db) => {
    const repo = new WorkflowRunsRepository(db);
    return {
      available: true as const,
      window,
      runs: listWorkflowRunSummaries(repo)
        .filter((run) => run.status === "active" || Date.parse(run.createdAt) >= since)
        .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
        .map((run) => ({
          id: run.id,
          workflowRef: run.workflowRef,
          title: run.workflowTitle,
          status: run.status,
          createdAt: run.createdAt,
          updatedAt: run.updatedAt,
          completedAt: run.completedAt ?? null,
          failureReason: run.status === "failed" ? failureReasonOf(repo, run.id) : null,
          harness: run.agentHarness ?? null,
          session: run.agentSessionId ?? null,
        })),
    };
  }, null);
  return result ?? { ...stateDbUnavailable(), window, runs: [] };
}

/** Why a run failed: the reason recorded for the first unit that failed in its failed step; null when there is none. */
function failureReasonOf(repo: WorkflowRunsRepository, runId: string): string | null {
  const step = repo.getStepsForRun(runId).find((one) => one.status === "failed")?.step_id;
  const failed = repo.getUnitsForRun(runId).filter((unit) => unit.status === "failed");
  return (failed.find((unit) => unit.step_id === step) ?? failed[0])?.failure_reason ?? null;
}

/**
 * One workflow run as `akm workflow status --units` reads it, for a trace: the run (without its params), its steps in
 * order, every unit with each of its attempts (start, finish, status, tokens, failure), and its child runs. A step has
 * no start time of its own; its units' times give its span. Read on the read-only state connection; a not yet
 * migrated state.db has no run to show.
 */
export function workflowRun(input: { id: string }) {
  const id = typeof input?.id === "string" ? input.id.trim() : "";
  if (!id) throw new UsageError("A workflow run id is required.", "MISSING_REQUIRED_ARGUMENT");
  const read = withReadonlyStateDb((db) => {
    const repo = new WorkflowRunsRepository(db);
    const detail = readWorkflowStatus(repo, id, { includeUnits: true });
    const units = detail.units ?? [];
    const attempts = units.map((unit) =>
      repo.getUnitAttempts(detail.run.id, unit.unitId).map((attempt) => ({
        attempt: attempt.attempt,
        phase: attempt.phase,
        status: attempt.status,
        startedAt: attempt.started_at,
        finishedAt: attempt.finished_at,
        tokens: attempt.tokens,
        failureReason: attempt.failure_reason,
      })),
    );
    return { detail, units, attempts };
  }, null);
  if (!read)
    throw new NotFoundError(`Workflow run "${id}" cannot be read: state.db needs a migration.`, "WORKFLOW_NOT_FOUND");
  const { detail, units, attempts } = read;
  const { params: _params, ...run } = detail.run;
  return {
    run,
    steps: detail.workflow.steps.map((step) => ({
      id: step.id,
      title: step.title,
      status: step.status,
      sequenceIndex: step.sequenceIndex ?? null,
      completedAt: step.completedAt ?? null,
    })),
    units: units.map((unit, i) => ({
      unitId: unit.unitId,
      nodeId: unit.nodeId,
      stepId: unit.stepId,
      phase: unit.phase,
      status: unit.status,
      runtimeKind: unit.runtimeKind,
      engine: unit.engine,
      tokens: unit.tokens,
      startedAt: unit.startedAt,
      finishedAt: unit.finishedAt,
      failureReason: unit.failureReason,
      diagnostic: unit.diagnostic,
      sessionId: unit.sessionId,
      attempts: attempts[i] ?? [],
    })),
    children: detail.children ?? [],
  };
}

/**
 * Every search, show, feedback and curate row recorded in the window, oldest first, from every source: what akm
 * metrics' full detail lists. A row carries `agent` when the harness that made it was recorded.
 */
export function events(input: { since?: string; until?: string } = {}) {
  const window = windowOf(input.since, "24h");
  if (input.until) {
    const until = Date.parse(input.until);
    if (!Number.isFinite(until) || until <= Date.parse(window.since))
      throw new UsageError("until must be a time later than since.", "INVALID_FLAG_VALUE");
    if (until < Date.parse(window.until)) window.until = new Date(until).toISOString();
  }
  return withReadonlyStateDb(
    (db) => {
      // One row past the cap says "truncated"; the cut keeps the newest rows, listed oldest first.
      const rows = readUsageRows(db, window, { allSources: true, newest: WINDOW_ROWS_MAX + 1 });
      const kept = rows.length > WINDOW_ROWS_MAX ? rows.slice(1) : rows;
      return {
        available: true,
        window,
        truncated: rows.length > WINDOW_ROWS_MAX,
        events: kept.map((row) => ({ ...row, byPerson: isUserEvent(row) })),
      };
    },
    { available: false, window, truncated: false, events: [] },
  );
}
