// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type {
  ActivityCheck,
  ActivityOverview,
  ActivityPulse,
  ActivityTaskRun,
  ActivityWorkflowRun,
  ModelCount,
} from "./activity-types";
import { agentLabel, number, plural } from "./format.ts";
import { OUTCOME_LABEL, type Outcome, statusOutcome } from "./run-model.ts";

/** `check` is the first check behind the item, for the view to name by its label. */
export type AttentionItem = {
  tone: "fail" | "warn" | "work";
  text: string;
  href: string;
  action: string;
  check?: string;
};
/** Rank recorded faults before ordinary work. Missing pulse data never means an all-clear. */
export function attentionItems(data: ActivityOverview, pulse: ActivityPulse | null): AttentionItem[] {
  const items: AttentionItem[] = [];
  const checks = [...(data.health?.hardChecks ?? []), ...(data.health?.advisories ?? [])];
  for (const status of ["fail", "warn"] as const) {
    const matches = checks.filter((check) => check.status === status);
    if (matches.length)
      items.push({
        tone: status,
        text: plural(matches.length, status === "fail" ? "failed check" : "health warning"),
        check: matches[0].name,
        href: `/activity/overview?view=health&anchor=health-${encodeURIComponent(status)}`,
        action: "See checks",
      });
  }
  // The pulse failure total includes unknown improve outcomes; use recorded false values instead.
  const failedImprove = data.improveRuns.filter((run) => run.ok === false).length;
  const failedTasks = pulse?.attention?.failedRuns.tasks ?? 0;
  if (failedImprove || failedTasks)
    items.splice(checks.some((check) => check.status === "fail") ? 1 : 0, 0, {
      tone: "fail",
      text: [
        failedImprove && plural(failedImprove, "failed improve run"),
        failedTasks && `${plural(failedTasks, "failed task run")} this week`,
      ]
        .filter(Boolean)
        .join(" and "),
      href: "/activity/overview?view=runs",
      action: "See runs",
    });
  const pending = pulse?.attention?.pending;
  if (pending?.count)
    items.push({
      tone: "work",
      text: `${plural(pending.count, "suggested change")} waiting for review`,
      href: "/review",
      action: "Review",
    });
  if (pulse?.attention?.misses.queries)
    items.push({
      tone: "work",
      text: `${plural(pulse.attention.misses.queries, "search", "searches")} with no results on more than one day`,
      href: "/activity/overview?view=misses",
      action: "See searches",
    });
  if (pulse?.attention?.harm.reverted)
    items.push({
      tone: "work",
      text: `${plural(pulse.attention.harm.reverted, "change")} reverted this week`,
      href: "/activity/improve?anchor=harm",
      action: "See reverted changes",
    });
  if (pulse?.attention?.setup)
    items.push({
      tone: "work",
      text: "No model connection for improve runs",
      href: "/settings/config?section=add-connection",
      action: "Add connection",
    });
  return items;
}

export const tokens = (row: ModelCount) => (row.calls > 0 && !row.usageCalls ? "No data" : number(row.totalTokens));
/** Where a check lands: its status, or for `unknown` the reason akm reports. */
export function healthGroup(check: ActivityCheck): string {
  return check.status === "unknown" ? check.reason : check.status;
}
export const outcomeClasses = [
  { key: "judge", label: "Accepted by the judge" },
  { key: "you", label: "Accepted by you" },
  { key: "unknown", label: "Accepted, by whom not recorded" },
  { key: "rejected", label: "Rejected" },
  { key: "reverted", label: "Reverted" },
] as const;
export type TimelineRun = {
  at: string;
  outcome: Outcome;
  tone: "ok" | "fail" | "other";
  durationMs: number | null;
  said: string;
  /** A workflow run's id, for its trace. */
  runId?: string;
  /** An improve run's id, for its view. */
  improveId?: string;
  /** A task run's start, which with its task identifies the run. */
  taskAt?: string;
};
/** `recorded` is how many runs the window holds when akm says; a row can draw fewer (`runs`). */
export type TimelineRow = {
  name: string;
  kind: "task" | "workflow" | "improve" | "index";
  task?: string;
  runs: TimelineRun[];
  recorded: number | null;
};
/** A run's outcome, its mark on the timeline, and its word: a status akm has no end for is given after "no result". */
const ended = (outcome: Outcome, status = "") => ({
  outcome,
  tone: (outcome === "completed" ? "ok" : outcome === "failed" ? "fail" : "other") as TimelineRun["tone"],
  said: OUTCOME_LABEL[outcome].toLowerCase() + (outcome === "unknown" && status ? ` (${status})` : ""),
});
const trigger = (value: ActivityTaskRun["trigger"]) =>
  value === "schedule" ? ", started by the schedule" : value === "manual" ? ", started by hand" : "";
/**
 * The runs Desktop is given, as rows on one clock: a row per task, a row per workflow, then improve runs and index
 * builds. Only runs that started inside the metrics window are drawn. Nothing is derived: a gap is a time with no
 * recorded run.
 */
export function runTimelineRows(
  data: ActivityOverview,
  taskRuns: ActivityTaskRun[],
  workflowRuns: ActivityWorkflowRun[],
): TimelineRow[] {
  const window = data.metrics?.window;
  if (!window) return [];
  const since = Date.parse(window.since);
  const until = Date.parse(window.until);
  const inside = (at: string) => Date.parse(at) >= since && Date.parse(at) <= until;
  const rows: TimelineRow[] = [];
  const byTask = new Map<string, TimelineRun[]>();
  for (const run of taskRuns) {
    if (!inside(run.startedAt)) continue;
    const list = byTask.get(run.taskId) ?? [];
    const end = ended(statusOutcome(run.status), run.status);
    list.push({
      at: run.startedAt,
      ...end,
      durationMs: run.durationMs,
      said: `${end.said}${trigger(run.trigger)}`,
      taskAt: run.startedAt,
    });
    byTask.set(run.taskId, list);
  }
  for (const [task, runs] of [...byTask].sort((a, b) => a[0].localeCompare(b[0])))
    rows.push({ name: task, kind: "task", task, recorded: null, runs });
  const byWorkflow = new Map<string, TimelineRun[]>();
  for (const run of workflowRuns) {
    if (!inside(run.createdAt)) continue;
    const name = `Workflow ${run.title || run.workflowRef}`;
    const end = ended(statusOutcome(run.status), run.status);
    const until = run.completedAt ? Date.parse(run.completedAt) : Number.NaN;
    const list = byWorkflow.get(name) ?? [];
    list.push({
      at: run.createdAt,
      ...end,
      durationMs: Number.isFinite(until) ? Math.max(0, until - Date.parse(run.createdAt)) : null,
      said: `${end.said}${run.harness ? `, started by ${agentLabel(run.harness)}` : ""}`,
      runId: run.id,
    });
    byWorkflow.set(name, list);
  }
  for (const [name, runs] of [...byWorkflow].sort((a, b) => a[0].localeCompare(b[0])))
    rows.push({ name, kind: "workflow", recorded: null, runs });
  const improve = data.improveRuns.filter((run) => inside(run.startedAt));
  if (improve.length)
    rows.push({
      name: "Improve",
      kind: "improve",
      recorded: null,
      runs: improve.map((run) => ({
        at: run.startedAt,
        ...ended(run.ok === true ? "completed" : run.ok === false ? "failed" : "unknown"),
        durationMs: run.durationMs,
        improveId: run.id,
      })),
    });
  const index = data.metrics?.index;
  const builds = (index?.recent ?? []).filter((run) => inside(run.at));
  if (index && builds.length)
    rows.push({
      name: "Index builds",
      kind: "index",
      recorded: index.runs,
      runs: builds.map((run) => ({
        at: run.at,
        ...ended("completed"),
        durationMs: run.totalMs,
        said: `${run.mode} build`,
      })),
    });
  return rows;
}
