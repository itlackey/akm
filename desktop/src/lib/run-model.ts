// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What Activity says about a run, for the list and for the run's own page: how it ended, and what failed in words.
 * Everything comes from akm's records. A run with no recorded end has no result; it never counts as completed.
 */

import { improveRunHref, taskRunHref, workflowRunHref } from "./activity-address.ts";
import type {
  ActivityImproveRun,
  ActivityTaskRun,
  ActivityWorkflowRun,
  ImproveRun,
  TaskRun,
  WorkflowTrace,
} from "./activity-types";
import { agentLabel, nameTitle, number, plural } from "./format.ts";

export type Outcome = "completed" | "failed" | "waiting" | "running" | "unknown";
export const OUTCOME_LABEL: Record<Outcome, string> = {
  completed: "Completed",
  failed: "Failed",
  waiting: "Waiting",
  running: "Running",
  unknown: "No result",
};
export type RunKind = "task" | "workflow" | "improve";
export const KIND_LABEL: Record<RunKind, string> = { task: "Task", workflow: "Workflow", improve: "Improve" };

/** A recorded status. A `blocked` run waits for someone to resume it; an `interrupted` one has no end recorded. */
export function statusOutcome(status: string): Outcome {
  if (status === "completed" || status === "failed") return status;
  if (status === "blocked") return "waiting";
  return status === "active" || status === "running" ? "running" : "unknown";
}
const improveOutcome = (ok: boolean | null | undefined): Outcome =>
  ok === true ? "completed" : ok === false ? "failed" : "unknown";

/** akm's reasons for a failure, as sentences without a full stop. */
const REASONS: Record<string, string> = {
  timeout: "It took longer than allowed",
  aborted: "It was stopped before it finished",
  interrupted: "It was stopped before it finished",
  non_zero_exit: "A program ended with an error",
  spawn_failed: "The agent or program could not start",
  spawn_error: "The agent or program could not start",
  agent_failed: "The agent ended with an error",
  dispatch_error: "The agent or model returned an error",
  task_dispatch_failed: "The agent or model returned an error",
  provider_error: "The model provider returned an error",
  llm_rate_limit: "The model provider's rate limit was reached",
  llm_content_filter: "The model provider refused the request",
  content_policy_reject: "The model provider refused the request",
  llm_invalid_json: "The model's answer could not be read",
  parse_error: "The answer could not be read",
  validation_error: "The answer did not have the form that was asked for",
  budget_exceeded: "It used all the tokens it was allowed",
  step_failed: "A step failed",
  task_load_failed: "The task file could not be read",
  previous_run_active: "The run before it was still going",
  child_workflow_failed: "A workflow it started failed",
  child_workflow_blocked: "A workflow it started is waiting",
};
/** A recorded reason in words. One Desktop does not know is given as akm wrote it. */
export const reasonWords = (reason: string | null | undefined): string =>
  reason ? (REASONS[reason] ?? reason.replaceAll("_", " ").replace(/^./, (letter) => letter.toUpperCase())) : "";
/** Reasons that lie with the model connection or the agent, which are set up in Connections. */
const CONNECTION =
  /^(spawn_failed|spawn_error|agent_failed|dispatch_error|task_dispatch_failed|provider_error|llm_rate_limit)$/;
const connections = { href: "/settings/connections", action: "Open Connections" };

/** What improve does in each of its parts, as akm names them in its records. */
const PARTS: Record<string, string> = {
  reflect: "Suggesting edits",
  distill: "Writing lessons",
  consolidate: "Merging memories",
  "memory-inference": "Deriving memories",
  "session-extraction": "Learning from sessions",
  validation: "Checking suggested changes",
  "triage.judgment": "Deciding on suggested changes",
};
/** The name of an asset in a run's record: "personal//memories/laptop-setup", or "memory:laptop-setup" in an old one. */
export const refName = (ref: string): string => nameTitle(ref.split(/[/:]/).at(-1) ?? "") || ref;

const firstLine = (text: string) => text.trim().split("\n", 1)[0];
const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`);
const improveName = (scope: ImproveRun["scope"]) => (scope.value ? `Improve ${scope.value}` : "Improve run");
const elapsed = (from: string, to: string | null | undefined) => {
  const ms = to ? Date.parse(to) - Date.parse(from) : Number.NaN;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
};

export interface RunRow {
  key: string;
  kind: RunKind;
  name: string;
  outcome: Outcome;
  startedAt: string;
  durationMs: number | null;
  /** The line under its name: why it failed, or what an improve run changed; "" when akm recorded neither. */
  more: string;
  href: string;
}

/** Why a task run failed when akm kept no message; "" when it kept nothing at all. */
function taskReason({ reason, exitCode, runId }: NonNullable<TaskRun["detail"]>): string {
  if (reason) return reasonWords(reason);
  if (runId) return "The workflow it ran failed";
  return exitCode == null ? "" : `It ended with exit code ${exitCode}`;
}

/** What sets one improve run apart from the next: its plan, where that is not the usual one, and what it changed. */
function improveDid({ strategy, changes }: ActivityImproveRun): string {
  const plan = strategy === "default" ? "" : strategy;
  const did = changes === null ? "" : changes ? `Changed ${plural(changes, "asset")}` : "Changed nothing";
  return [did, plan && `${nameTitle(plan)} plan`].filter(Boolean).join(", ");
}

function taskWhy(run: Pick<ActivityTaskRun, "status" | "detail">): string {
  if (run.status !== "failed" || !run.detail) return "";
  return run.detail.error ? firstLine(run.detail.error) : taskReason(run.detail);
}

/** Every run of a window as one list, newest first. */
export function runRows(runs: {
  tasks: ActivityTaskRun[];
  workflows: ActivityWorkflowRun[];
  improve: ActivityImproveRun[];
}): RunRow[] {
  const rows: RunRow[] = [
    ...runs.tasks.map((run) => ({
      kind: "task" as const,
      name: run.taskId,
      outcome: statusOutcome(run.status),
      startedAt: run.startedAt,
      durationMs: run.durationMs || elapsed(run.startedAt, run.finishedAt),
      more: taskWhy(run),
      href: taskRunHref(run.taskId, run.startedAt),
    })),
    ...runs.workflows.map((run) => ({
      kind: "workflow" as const,
      name: run.title || run.workflowRef,
      outcome: statusOutcome(run.status),
      startedAt: run.createdAt,
      durationMs: elapsed(run.createdAt, run.completedAt),
      more: run.status === "failed" ? reasonWords(run.failureReason) : "",
      href: workflowRunHref(run.id),
    })),
    ...runs.improve.map((run) => ({
      kind: "improve" as const,
      name: improveName(run.scope),
      outcome: improveOutcome(run.ok),
      startedAt: run.startedAt,
      durationMs: run.durationMs,
      more: run.error ? firstLine(run.error) : improveDid(run),
      href: improveRunHref(run.id),
    })),
  ].map((row) => ({ ...row, key: row.href }));
  return rows.sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt));
}

export interface UsageRow {
  /** What improve did, or for a workflow the agent or connection. */
  name: string;
  /** What else was recorded, a line each: the connection and the model, and the calls that reported no tokens. */
  more: string[];
  calls: number;
  failures: number;
  tokens: string;
}
export interface RunView {
  kind: RunKind;
  name: string;
  outcome: Outcome;
  startedAt: string;
  durationMs: number | null;
  /** Who or what started it; "" when it was not recorded. */
  by: string;
  /** What went wrong: a heading, then what to know. `said` is the text akm recorded, as it is. */
  failure: { title: string; text: string; said?: string; href?: string; action?: string } | null;
  usage: UsageRow[];
}

/** Tokens are what the provider reported: a call that reported none is not counted as zero, and the row says so. */
function tokens(total: number, reported: number | null, calls: number, made = "") {
  const some = reported !== null && reported > 0 && reported < calls;
  return {
    tokens: reported === 0 || (reported === null && !total) ? "No data" : number(total),
    more: [made, some ? `${reported} of ${plural(calls, "call")} reported tokens` : ""].filter(Boolean),
  };
}

type Said = NonNullable<RunView["failure"]>;
/** What a page says on top: why the run failed, or what is known of one that has no end. */
const notice = (outcome: Outcome, failed: Said, waiting: Said): Said | null =>
  outcome === "failed" ? failed : outcome === "waiting" ? waiting : outcome === "unknown" ? noResult : null;
/** A run whose process is gone: akm has no end for it, so nothing is said about how it went. */
const noResult: Said = {
  title: "It ended without a result",
  text: "Its process stopped before it could record one. It may have been stopped by hand, or the computer restarted.",
};

export function taskView(taskId: string, run: TaskRun): RunView {
  const outcome = statusOutcome(run.status);
  const { reason, error, exitCode } = run.detail ?? {};
  const index = run.steps?.findIndex((step) => step.status === "failed") ?? -1;
  const step = run.steps?.[index];
  const words = run.detail ? taskReason(run.detail) : "";
  const code = reason && exitCode != null ? ` It ended with exit code ${exitCode}.` : "";
  const limit = reason === "timeout" ? " The time limit is set in the task." : "";
  const failed = step
    ? {
        title: `Failed at step ${index + 1}, ${step.name}`,
        text: sentence(reasonWords(step.reason) || words || "No reason was recorded") + limit,
        ...(error ? { said: error } : {}),
      }
    : {
        title: words || "No reason was recorded",
        text: ((error ? `${sentence(error.trim())}${code}` : code) + limit).trim(),
      };
  return {
    kind: "task",
    name: taskId,
    outcome,
    startedAt: run.startedAt,
    durationMs: run.durationMs || null,
    by: run.trigger === "schedule" ? "Started by its schedule" : run.trigger === "manual" ? "Started by hand" : "",
    failure: notice(
      outcome,
      { ...failed, ...(CONNECTION.test(reason ?? "") ? connections : {}) },
      { title: "The workflow it ran is waiting", text: "It goes on when someone resumes that run." },
    ),
    usage: [],
  };
}

export function improveView(run: ImproveRun): RunView {
  const outcome = improveOutcome(run.ok);
  const { calls, failures } = run.usage.reduce(
    (sum, row) => ({ calls: sum.calls + row.calls, failures: sum.failures + row.failures }),
    { calls: 0, failures: 0 },
  );
  const callsFailed = failures ? `${failures} of ${plural(calls, "model call")} failed.` : "";
  const first = run.errors.shown[0];
  const failed = run.terminated
    ? {
        title: "It was stopped before it finished",
        text: sentence(run.terminated.errorMessage?.trim() || `The reason recorded is ${run.terminated.reason}`),
      }
    : {
        // One asset is named here; several are listed below this.
        title:
          run.errors.count === 1 && first?.ref
            ? `${refName(first.ref)} could not be improved`
            : run.errors.count
              ? `${plural(run.errors.count, "asset")} could not be improved`
              : callsFailed.slice(0, -1) || "No reason was recorded",
        text: [
          run.errors.count === 1 && first?.error.trim() ? sentence(first.error.trim()) : "",
          run.errors.count ? callsFailed : "",
        ]
          .filter(Boolean)
          .join(" "),
      };
  return {
    kind: "improve",
    name: improveName(run.scope),
    outcome,
    startedAt: run.startedAt,
    durationMs: run.durationMs,
    by: "",
    failure: notice(outcome, { ...failed, ...(failures ? connections : {}) }, noResult),
    usage: run.usage.map((row) => ({
      name: PARTS[row.process] ?? nameTitle(row.process),
      calls: row.calls,
      failures: row.failures,
      ...tokens(row.totalTokens, row.usageCalls, row.calls, [row.engine, row.model].filter(Boolean).join(", ")),
    })),
  };
}

export function workflowView(trace: WorkflowTrace): RunView {
  const { run } = trace;
  const outcome = statusOutcome(run.status);
  const steps = [...trace.steps].sort((a, b) => (a.sequenceIndex ?? 0) - (b.sequenceIndex ?? 0));
  const failedIn = (step: string | null) =>
    trace.units.filter((unit) => unit.status === "failed" && (step === null || unit.stepId === step));
  let index = steps.findIndex((step) => step.status === (outcome === "waiting" ? "blocked" : "failed"));
  if (index < 0) index = steps.findIndex((step) => failedIn(step.id).length > 0);
  const step = steps[index];
  const units = failedIn(step?.id ?? null);
  const unit = units[0];
  const parts = step ? trace.units.filter((one) => one.stepId === step.id).length : 0;
  const reason = unit?.failureReason ?? unit?.attempts.at(-1)?.failureReason;
  const tries = unit?.attempts.length ?? 0;
  const failure = {
    title: step
      ? `Failed at step ${index + 1}, ${step.title || step.id}`
      : unit
        ? `Failed at ${unit.unitId}`
        : "No failed step was recorded",
    text: unit
      ? [
          sentence(reasonWords(reason) || "No reason was recorded"),
          parts > 1 ? `${units.length} of the ${parts} parts of this step failed.` : "",
          units.length === 1 && tries > 1 ? `It was tried ${tries} times.` : "",
        ]
          .filter(Boolean)
          .join(" ")
      : step
        ? "No reason was recorded."
        : "akm records a run that was abandoned as failed too.",
    ...(unit?.diagnostic ? { said: unit.diagnostic } : {}),
    ...(CONNECTION.test(reason ?? "") ? connections : {}),
  };
  const usage = new Map<string, { calls: number; failures: number; tokens: number; reported: number }>();
  for (const one of trace.units) {
    // A unit with no attempts recorded (an older run) stands for its one attempt.
    const attempts = one.attempts.length ? one.attempts : [{ status: one.status, tokens: one.tokens }];
    const row = usage.get(one.engine ?? "") ?? { calls: 0, failures: 0, tokens: 0, reported: 0 };
    for (const attempt of attempts) {
      row.calls++;
      if (attempt.status === "failed") row.failures++;
      if (attempt.tokens != null) {
        row.tokens += attempt.tokens;
        row.reported++;
      }
    }
    usage.set(one.engine ?? "", row);
  }
  return {
    kind: "workflow",
    name: run.workflowTitle || run.workflowRef,
    outcome,
    startedAt: run.createdAt,
    durationMs: elapsed(run.createdAt, run.completedAt),
    by: run.agentHarness ? `Started by ${agentLabel(run.agentHarness)}` : "",
    failure: notice(outcome, failure, {
      title: step ? `Waiting at step ${index + 1}, ${step.title || step.id}` : "Waiting",
      text: "It goes on when someone resumes it and runs it again.",
      said: `akm workflow resume ${run.id} && akm run ${run.id}`,
    }),
    usage: [...usage]
      .filter(([engine, row]) => engine || row.reported)
      .sort((a, b) => b[1].tokens - a[1].tokens || a[0].localeCompare(b[0]))
      .map(([engine, row]) => ({
        name: engine || "Not recorded",
        calls: row.calls,
        failures: row.failures,
        ...tokens(row.tokens, row.reported, row.calls),
      })),
  };
}
