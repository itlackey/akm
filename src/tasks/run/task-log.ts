// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Task-run log persistence: log path resolution, the flat per-run log file,
 * structured logs.db rows, and the shared redaction pass both sinks go
 * through before either is written.
 *
 * A DAG leaf with respect to the rest of src/tasks/run/**: nothing here
 * imports ./task-result, ./task-history, or ./attempt-lifecycle, so every
 * other run/** module can depend on this one without risking an import
 * cycle.
 */

import fs from "node:fs";
import path from "node:path";
import { loadConfig } from "../../core/config/config";
import { rethrowIfTestIsolationError } from "../../core/errors";
import { getRunLogDir, getTaskLogDir } from "../../core/paths";
import { redactCredentialPatterns, redactSensitiveText } from "../../core/redaction";
import { lastOutputLine } from "../../integrations/agent/spawn";
import {
  buildTaskRunId,
  insertTaskLogLines,
  openLogsDatabase,
  type TaskLogLevel,
  type TaskLogLineInput,
  type TaskLogStream,
} from "../../storage/logs-db";
import { collectTaskLogSensitiveValues } from "../log-redaction";
import type { PreparedTaskV3Execution } from "../prepare/prepared-execution";

function taskLogPath(logDir: string, taskId: string, startedAtIso: string): string {
  const tsSlug = startedAtIso.replace(/[:.]/g, "-");
  return path.join(logDir, taskId, `${tsSlug}.log`);
}

export function resolveTaskLogPath(logDir: string | undefined, taskId: string, startedAtIso: string): string {
  try {
    return taskLogPath(logDir ?? getTaskLogDir(), taskId, startedAtIso);
  } catch (error) {
    rethrowIfTestIsolationError(error);
    return "";
  }
}

/**
 * Delete per-run flat log files (`<logDir>/<taskId>/<timestamp>.log`) older
 * than `retentionDays` (#951). These files are a transitional human-readable
 * tail only — the durable record lives in logs.db, already purged by
 * {@link ../../storage/logs-db purgeOldTaskLogs} — so deleting an old file
 * here loses nothing that isn't already retained (and separately purged)
 * there.
 *
 * Bounded by construction: only ever reads/deletes inside `logDir` (defaults
 * to {@link getTaskLogDir}), in the task folders and the folders below them (a
 * task in a subfolder logs under `<folder>/<task>`), `.log` files only. A
 * missing/unreadable directory is a no-op, not an error — mirrors the
 * best-effort contract the rest of this module holds for log persistence.
 */
export function purgeOldTaskLogFiles(logDir: string | undefined, retentionDays = 90): number {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const dir = logDir ?? getTaskLogDir();
  const cutoffMs = Date.now() - retentionDays * 86_400_000;
  let deleted = 0;
  for (const entry of entriesOf(dir)) {
    if (entry.isDirectory()) deleted += purgeLogFilesUnder(path.join(dir, entry.name), cutoffMs);
  }
  return deleted;
}

function entriesOf(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    rethrowIfTestIsolationError(error);
    return [];
  }
}

function purgeLogFilesUnder(dir: string, cutoffMs: number): number {
  let deleted = 0;
  for (const entry of entriesOf(dir)) {
    const entryPath = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      deleted += purgeLogFilesUnder(entryPath, cutoffMs);
      continue;
    }
    if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
    try {
      if (fs.statSync(entryPath).mtimeMs < cutoffMs) {
        fs.unlinkSync(entryPath);
        deleted++;
      }
    } catch (error) {
      rethrowIfTestIsolationError(error);
      // Best-effort: a file that vanished or can't be stat'd/removed is skipped.
    }
  }
  return deleted;
}

/**
 * Delete the flat per-run `akm improve` and `akm index` log files
 * (`$CACHE/logs/{improve,index}/<ISO>.log`) older than `retentionDays`. Same
 * best-effort contract as {@link purgeOldTaskLogFiles}; `.log` files directly
 * inside each directory only.
 */
export function purgeOldRunLogFiles(retentionDays = 90): number {
  if (!Number.isFinite(retentionDays) || retentionDays <= 0) return 0;
  const cutoffMs = Date.now() - retentionDays * 86_400_000;
  let deleted = 0;
  for (const dir of [getRunLogDir("improve"), getRunLogDir("index")]) {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      rethrowIfTestIsolationError(error);
      continue;
    }
    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith(".log")) continue;
      const filePath = path.join(dir, entry.name);
      try {
        if (fs.statSync(filePath).mtimeMs < cutoffMs) {
          fs.unlinkSync(filePath);
          deleted++;
        }
      } catch (error) {
        rethrowIfTestIsolationError(error);
      }
    }
  }
  return deleted;
}

/**
 * Redact logs.db rows against the SAME contiguous text the file sink sees.
 *
 * The rows arrive already split on "\n" (see {@link appendStreamLines}), but the
 * redaction needles are whole env values — and a needle containing a newline
 * can never match inside a single line. Scrubbing row-by-row therefore left
 * multi-line secrets (PEM keys, multi-line service-account credentials) intact
 * in logs.db while the flat .log was correctly scrubbed, defeating all three
 * tiers including the explicit `redact:` opt-in.
 *
 * Consecutive rows sharing a stream and level are rejoined, scrubbed as one
 * string, and re-split, so a needle spanning lines matches. Collapsing a
 * multi-line secret into a single [REDACTED] row is the intended outcome.
 */
export function scrubDbLines(
  dbLines: readonly TaskLogLineInput[],
  scrub: (text: string) => string,
): TaskLogLineInput[] {
  const out: TaskLogLineInput[] = [];
  for (let i = 0; i < dbLines.length; ) {
    const { stream, level } = dbLines[i]!;
    let end = i;
    while (end < dbLines.length && dbLines[end]!.stream === stream && dbLines[end]!.level === level) end++;
    const joined = dbLines
      .slice(i, end)
      .map((entry) => entry.line)
      .join("\n");
    for (const line of scrub(joined).split("\n")) {
      if (line.length > 0) out.push({ stream, level, line });
    }
    i = end;
  }
  return out;
}

/**
 * Append captured pipe output to `into` as per-line logs.db rows (blank lines dropped). A loop, not a spread:
 * a step can print more lines than a call accepts as arguments.
 */
export function appendStreamLines(
  into: TaskLogLineInput[],
  text: string,
  stream: TaskLogStream,
  level: TaskLogLevel,
): void {
  for (const raw of text.split("\n")) {
    // Windows child output is CRLF-terminated: a trailing "\r" is not part of the line.
    const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
    if (line.length > 0) into.push({ stream, level, line });
  }
}

/** Why a captured process failed: a reason code and one line of text, as every task kind records them. */
export interface ProcessFailure {
  reason: "timeout" | "aborted" | "spawn_error" | "non_zero_exit";
  error: string;
}

/** The one place a captured process's failure becomes a reason and an error. `result` is a finished, failed run. */
export function processFailure(result: {
  exitCode: number | null;
  timedOut?: boolean;
  aborted?: boolean;
  spawnError?: Error | undefined;
  stderr: string;
  timeoutMs?: number | null | undefined;
}): ProcessFailure {
  if (result.spawnError) return { reason: "spawn_error", error: result.spawnError.message };
  if (result.timedOut) {
    return { reason: "timeout", error: result.timeoutMs ? `timed out after ${result.timeoutMs} ms` : "timed out" };
  }
  if (result.aborted) return { reason: "aborted", error: "aborted" };
  const line = lastOutputLine(result.stderr);
  return { reason: "non_zero_exit", error: `exit code ${result.exitCode}${line ? `: ${line}` : ""}` };
}

/**
 * Exact secret values to scrub from this run's persisted output (#755).
 *
 * Best-effort by construction: this runs on the persistence path of a run that
 * has already finished, so a config that will not load must degrade to
 * "pattern-based redaction only" rather than fail the run. It does NOT degrade
 * to "log it anyway with no redaction at all" — `redactCredentialPatterns`
 * still runs unconditionally in the caller.
 */
function taskLogSensitiveValues(
  redactNames: readonly string[] | undefined,
  environment?: Readonly<Record<string, string>>,
): string[] {
  const env = { ...process.env, ...environment };
  try {
    return collectTaskLogSensitiveValues({
      env,
      config: loadConfig(),
      declaredNames: redactNames,
    });
  } catch (error) {
    rethrowIfTestIsolationError(error);
    // No config — the name heuristic and the task's own `redact:` list still apply.
    try {
      return collectTaskLogSensitiveValues({ env, declaredNames: redactNames });
    } catch (fallbackError) {
      rethrowIfTestIsolationError(fallbackError);
      return [];
    }
  }
}

/** Scrub one piece of durable-result text against a prepared task's own secrets. */
export function scrubTaskOutput(task: PreparedTaskV3Execution, text: string): string {
  const patterned = redactCredentialPatterns(text);
  const sensitive = taskLogSensitiveValues(task.redact, task.environment);
  return sensitive.length > 0 ? redactSensitiveText(patterned, sensitive) : patterned;
}

/**
 * Persist a finished run's log: the flat text file (so `log_path` in
 * task_history keeps resolving for humans and older consumers) plus
 * structured rows in logs.db keyed by `buildTaskRunId(taskId, startedAt)`.
 *
 * Both sinks are pattern-redacted (`redactCredentialPatterns`) before being
 * written — task output is raw command/agent/LLM text that can echo a
 * credential-bearing URL (e.g. a Discord webhook) nothing upstream expects to
 * scrub.
 *
 * The DB write is best-effort, mirroring history recording: an unwritable
 * logs.db must never fail a task run.
 */
export function persistRunLog(input: {
  taskId: string;
  startedAtIso: string;
  finishedAtIso: string;
  logPath: string;
  fileText: string;
  dbLines: readonly TaskLogLineInput[];
  /** The task's `redact:` names, if any (#755). */
  redactNames?: readonly string[] | undefined;
  /** Prepared task-local env overrides ambient values of the same name. */
  environment?: Readonly<Record<string, string>> | undefined;
}): void {
  // Two arms, and both are needed. `redactCredentialPatterns` catches
  // credential SHAPES nobody listed; the exact-value pass catches configured
  // secrets whose value is shaped like nothing in particular (#755). The
  // command target had only the first, so a scheduled command that echoed an
  // ordinary-looking secret persisted it verbatim to both sinks. Applying the
  // exact pass here — the one sink all three target kinds funnel through —
  // covers every arm once rather than per-arm; prompt/workflow runs already
  // scrub upstream, and redaction is idempotent, so the overlap is free.
  const sensitive = taskLogSensitiveValues(input.redactNames, input.environment);
  const scrub = (text: string): string =>
    sensitive.length > 0
      ? redactSensitiveText(redactCredentialPatterns(text), sensitive)
      : redactCredentialPatterns(text);
  const fileText = scrub(input.fileText);
  const dbLines = scrubDbLines(input.dbLines, scrub);
  if (input.logPath) {
    try {
      // Written at the process umask. #756 pinned 0600/0700 here; that went out
      // with the rest of akm's permission enforcement (#791) — the operator owns
      // the mode of their own data directory, and akm neither sets nor reports
      // on it.
      fs.mkdirSync(path.dirname(input.logPath), { recursive: true });
      fs.writeFileSync(input.logPath, fileText);
    } catch (error) {
      rethrowIfTestIsolationError(error);
      // Transitional file logging is fully best-effort.
    }
  }
  try {
    const db = openLogsDatabase();
    try {
      insertTaskLogLines(db, {
        taskId: input.taskId,
        runId: buildTaskRunId(input.taskId, input.startedAtIso),
        ts: input.finishedAtIso,
        lines: dbLines,
      });
    } finally {
      db.close();
    }
  } catch (error) {
    rethrowIfTestIsolationError(error);
    // Structured logging is fully best-effort and must not alter CLI output.
  }
}
