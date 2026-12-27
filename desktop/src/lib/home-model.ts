// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityOverview, ActivityPulse } from "./activity-types";
import { bytes, plural } from "./format.ts";

export const healthCheckAnchor = (name: string) => `health-check-${encodeURIComponent(name)}`;
/** What each `akm doctor` check looks at, in words; a check this Desktop does not know keeps its id, spaced out. */
export const checkLabels: Record<string, string> = {
  "state-db-readable": "State database readable",
  "state-db-schema": "State database schema",
  "state-db-round-trip": "State database write and read",
  "state-db-integrity": "State database integrity",
  "state-db-migrations": "State database migrations",
  "task-history-read": "Task history",
  "active-runs": "Active task runs",
  "connections-and-harnesses": "Connections and agents",
  "semantic-search": "Semantic search",
  "task-fail-rate": "Task failure rate",
  "session-extraction": "Learning from sessions",
  "proposal-queue": "Suggested changes",
  "auto-accept-validation": "Automatic accept",
  "cli-version": "akm version",
  "scheduler-binary": "akm used by the scheduler",
  "index-state-generation": "Index and records match",
  "binary-config-skew": "Config newer than this akm",
  "egress-endpoints": "Remote endpoints",
  "type-directory-disagreement": "Asset types and folders",
  "memory-cleanup-archive": "Memory cleanup archive",
  "data-dir-usage": "Data folder size",
  "plugin-version": "Claude Code plugin",
  "codex-plugin-version": "Codex plugin",
  "opencode-plugin-version": "OpenCode plugin",
  "opencode-v2-plugin-version": "OpenCode 2 plugin",
};
export const checkLabel = (name: string) =>
  checkLabels[name] ?? name.replaceAll("-", " ").replace(/^./, (letter) => letter.toUpperCase());
export interface HomeConcern {
  key: string;
  tone: "fail" | "warn";
  title: string;
  description: string;
  href: string;
  action: string;
  /** Where `href` leads, for the link's name: the visible words alone do not say. */
  destination: string;
}

/** Presentation only. Keep recorded failure, unknown outcome and ordinary review work separate. */
export function homeConcerns(data: ActivityOverview | null): HomeConcern[] {
  if (!data) return [];
  const checks = [...(data.health?.hardChecks ?? []), ...(data.health?.advisories ?? [])];
  const checkItems = (status: "fail" | "warn") =>
    checks
      .filter((check) => check.status === status)
      .map((check) => ({
        key: check.name,
        tone: status,
        title: checkLabel(check.name),
        description: check.message,
        action: "See check",
        destination: "health details",
        href: `/activity/overview?${new URLSearchParams({ view: "health", anchor: healthCheckAnchor(check.name) })}`,
      }));
  const runs: HomeConcern[] = [];
  // metrics uses the requested seven-day window; pulse.failedTasks is only a three-row preview.
  const failedTasks = data.metrics?.tasks.failed;
  if (failedTasks)
    runs.push({
      key: "task-runs",
      tone: "fail",
      title: `${plural(failedTasks, "task run")} failed`,
      description: "In the last 7 days.",
      action: "See runs",
      destination: "run history",
      href: "/activity/overview?view=runs&window=7d&anchor=automation",
    });
  const failedImprove = data.improveRuns.filter((run) => run.ok === false).length;
  if (failedImprove)
    runs.push({
      key: "improve-runs",
      tone: "fail",
      title: `${plural(failedImprove, "improve run")} failed`,
      description: `Of the latest ${data.improveRuns.length}.`,
      action: "See runs",
      destination: "run history",
      href: "/activity/overview?view=runs&anchor=run-history",
    });
  return [...checkItems("fail"), ...runs, ...checkItems("warn")];
}

export function taskOutcomes(data: ActivityOverview | null, pulse: ActivityPulse | null) {
  // The core pulse falls back to empty arrays when the state store is unavailable.
  // Require the overview's explicit availability before treating zeros as measured.
  if (!data?.metrics || data.taskFailures === null || data.errors?.state || !pulse?.attention) return null;
  const completed = pulse.tiles.runs.tasks.ok,
    total = pulse.tiles.runs.tasks.total,
    failed = pulse.attention.failedRuns.tasks;
  if (![completed, total, failed].every((n) => Number.isSafeInteger(n) && n >= 0) || completed + failed > total)
    return null;
  return { completed, failed, other: total - completed - failed, total };
}

export function homeCoverage(data: ActivityOverview | null, pulse: ActivityPulse | null) {
  const unavailable = new Set<string>();
  if (!data?.health) unavailable.add("Health checks");
  if (!data?.metrics) unavailable.add("Activity");
  if (!data || data.taskFailures === null || data.errors?.state) unavailable.add("Runs");
  if (!pulse || (data && !taskOutcomes(data, pulse))) unavailable.add("Task runs this week");
  for (const key of Object.keys(data?.errors ?? {})) {
    if (!["health", "metrics", "state"].includes(key)) unavailable.add(key);
  }
  return [...unavailable];
}

export type BackupsPrune = import("./client").PostResult<"/backups/prune">;
/** What a prune removed, or would, in words: "12 backups, 1.9 GB (tasks 8, asset-engine-keys 4)". */
export function pruneSummary(result: BackupsPrune): string {
  const folders = result.folders.map((f) => `${f.folder} ${f.count}`).join(", ");
  return `${plural(result.count, "backup")}, ${bytes(result.bytes)}${folders ? ` (${folders})` : ""}`;
}
