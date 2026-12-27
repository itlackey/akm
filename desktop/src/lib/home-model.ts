// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityCheck, ActivityOverview, ActivityPulse } from "./activity-types";
import { age, agentLabel, bytes, percent, plural } from "./format.ts";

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
/** A check that warns or fails, in Desktop's words. */
export interface CheckSaid {
  /** What is wrong, without a full stop. */
  title: string;
  /** What to know or do about it, in one or two sentences. */
  detail: string;
  /** Where it is put right, and the words of the link to it. */
  href?: string;
  action?: string;
  /** akm's own message, when `detail` stands in for it. */
  original?: string;
}
type Evidence = Record<string, unknown>;
const count = (value: unknown) => (typeof value === "number" ? value : 0);
const list = (value: unknown): Evidence[] => (Array.isArray(value) ? value : []);

const software = { href: "/settings/software", action: "Open Software" };
const bundles = { href: "/settings/bundles", action: "Open Bundles and index" };
const connections = { href: "/settings/connections", action: "Open Connections" };
const runs = { href: "/activity/runs", action: "See runs" };
const failedRuns = { href: "/activity/runs?result=failed", action: "See failed runs" };

/** What is wrong with one row of the connections check: a connection, an agent, or the work that has nowhere to run. */
function connectionProblem(row: Evidence): Omit<CheckSaid, "original"> | null {
  const name = String(row.name);
  const here = { ...connections, href: `${connections.href}?${new URLSearchParams({ name })}` };
  if (row.type === "connection") {
    if (row.reachable === false)
      return { title: `Connection ${name} does not answer`, detail: "Check its address, and that it runs.", ...here };
    if (row.key === "env-unset")
      return { title: `Connection ${name} has no key`, detail: "The variable that holds its key is not set.", ...here };
  }
  if (row.type === "harness" && row.installed === false)
    return {
      title: `${agentLabel(String(row.platform))} was not found on this computer`,
      detail: "Install it, or remove it in Connections.",
      ...connections,
    };
  return null;
}

const plugin = (name: string) => (_: Evidence, message: string) => ({
  ...(message.includes("newer than the running CLI")
    ? { title: `akm is older than the ${name} plugin`, detail: "Update akm to the version the plugin was made for." }
    : { title: `The ${name} plugin needs an update`, detail: "It was made for another version of akm." }),
  ...software,
});

/** The checks Desktop has its own words for. A check that is not here, or gives null, is shown as akm wrote it. */
const said: Record<string, (evidence: Evidence, message: string) => Omit<CheckSaid, "original"> | null> = {
  "state-db-migrations": () => ({
    title: "akm's records need an update",
    detail: "An older version of akm wrote them. Run akm migrate apply.",
  }),
  "active-runs": (e) => {
    const stopped = list(e.stuckActiveTasks);
    const first = stopped[0];
    if (!first) return null;
    const started = new Date(Date.now() - count(first.ageMs)).toISOString();
    return stopped.length === 1
      ? {
          title: "A task run ended with no result",
          detail: `${first.taskId} started ${age(started)} ago and is no longer running.`,
          ...runs,
        }
      : {
          title: `${stopped.length} task runs ended with no result`,
          detail: `${stopped.map((run) => run.taskId).join(", ")} are no longer running.`,
          ...runs,
        };
  },
  "connections-and-harnesses": (e) => {
    const found = list(e.rows).map(connectionProblem);
    const problems = found.filter((problem) => problem !== null);
    if (list(e.rows).some((row) => row.problem || row.error) || !problems[0]) return null;
    if (problems.length === 1) return problems[0];
    return {
      title: `${problems.length} connections or agents need attention`,
      detail: `${problems.map((problem) => problem.title).join(". ")}.`,
      ...connections,
    };
  },
  "semantic-search": (e) => {
    const missing = count(e.entryCount) - count(e.embeddingCount);
    if (e.status === "ready-js" && missing > 0)
      return {
        title: `${plural(missing, "asset")} missing from semantic search`,
        detail: "Refresh the index in Settings to add them.",
        ...bundles,
      };
    if (e.status === "blocked" || e.status === "unavailable")
      return {
        title: "Semantic search is not working",
        detail: "Search still finds assets by their words.",
        href: "/settings/config?section=embedding-settings",
        action: "Open Embeddings",
      };
    return e.status
      ? null
      : { title: "The search index could not be read", detail: "Refresh the index in Settings.", ...bundles };
  },
  "index-sources": (e) => {
    const names = list(e.sources).map((source) => source.bundle);
    return {
      title: `${plural(names.length, "bundle")} could not be read for the index`,
      detail: `${names.join(", ")}. Check the folder, then refresh the index in Settings.`,
      ...bundles,
    };
  },
  "index-state-generation": () => ({
    title: "The index does not match akm's usage records",
    detail: "Run akm index --full while nothing else uses akm.",
  }),
  "bundle-checkouts": (e) => {
    const names = new Set(list(e.findings).map((finding) => String(finding).split(":")[0]));
    return {
      title: `${plural(names.size, "bundle")} not in step with Git`,
      detail: `${[...names].join(", ")}. Commit in Files, or run akm sync to see what blocks it.`,
    };
  },
  "bundle-shared-path": (e) => {
    const pair = list(e.pairs)[0];
    if (!pair) return null;
    return {
      title: `Bundle ${pair.inner} is inside bundle ${pair.outer}`,
      detail: "They share files. Move one folder out of the other, or remove one of the bundles.",
      ...bundles,
    };
  },
  "workflow-files": (e) => {
    const files = list(e.files).length;
    const blocked = list(e.blockedRuns).length;
    return files
      ? {
          title: `${plural(files, "workflow file")} will not run in akm 0.11`,
          detail: "Turn each into a task or a command. The command akm migrate status says what it becomes.",
        }
      : {
          title: `${plural(blocked, "workflow run")} must end before akm 0.11`,
          detail: "They wait for a step and cannot go on after the update. Resume or abandon them.",
          ...runs,
        };
  },
  "task-fail-rate": (e) => {
    const worst = e.worstTaskFailRate as Evidence | null;
    const all = e.taskRuns as Evidence | undefined;
    return {
      title: "Many task runs fail",
      detail:
        count(e.taskFailRate) >= count(e.threshold)
          ? `${percent(count(e.taskFailRate))} of the last ${plural(count(all?.runs), "task run")} failed.`
          : `${worst?.taskId} fails ${percent(count(worst?.rate))} of the time.`,
      ...failedRuns,
    };
  },
  "improve-failures": (e) => ({
    title: `${plural(count(e.failedRuns), "improve run")} failed`,
    detail: "Open a run to see why.",
    ...failedRuns,
  }),
  "session-extraction": (e) =>
    e.unresolvedWriteFailures
      ? {
          title: `akm could not save all it learned from ${plural(count(e.unresolvedWriteFailures), "session")}`,
          detail: "The next improve run tries again.",
        }
      : {
          title: "akm could not learn from your recent sessions",
          detail: "Check the connection that improve uses.",
          ...connections,
        },
  "proposal-queue": () => ({
    title: "akm cannot save suggested changes",
    detail: "The folder they go to is not a bundle that allows changes.",
    ...bundles,
  }),
  "auto-accept-validation": (e) => ({
    title: `${plural(count(e.validationFailed), "change")} could not be accepted automatically`,
    detail: "Their text did not pass akm's checks, so they wait for you.",
    href: "/review",
    action: "Open Review",
  }),
  "cli-version": (e) => ({
    title: `akm ${e.latestVersion} is available`,
    detail: `This computer has ${e.installedVersion}.`,
    ...software,
  }),
  "scheduler-binary": (e, message) => ({
    title: "Scheduled tasks use another version of akm",
    detail: `They use ${e.scheduledVersion}, and this computer has ${e.cliVersion}.${message.includes("--rebind") ? " Run akm doctor scheduler sync --rebind to change that." : ""}`,
  }),
  "binary-config-skew": () => ({
    title: "akm is older than its settings",
    detail: "A newer akm wrote them. Update akm on this computer.",
    ...software,
  }),
  "type-directory-disagreement": (e) => ({
    title: `${plural(list(e.disagreements).length, "asset")} in the folder of another type`,
    detail: "Move each to the folder of its type, or change the type in its properties.",
  }),
  "memory-cleanup-archive": (e) => ({
    title: `Archived memories take ${bytes(count(e.bytes))}`,
    detail: "akm can remove old ones only when they are committed to Git.",
  }),
  "data-dir-usage": (e) => ({
    title: `akm's own data takes ${bytes(count(e.totalBytes))}`,
    detail: e.largestSubdir
      ? `${percent(count((e.largestSubdir as Evidence).percent) / 100)} of it is in the folder ${(e.largestSubdir as Evidence).name}.`
      : "",
  }),
  "plugin-version": plugin("Claude Code"),
  "codex-plugin-version": plugin("Codex"),
  "opencode-plugin-version": plugin("OpenCode"),
  "opencode-v2-plugin-version": plugin("OpenCode 2"),
};

/** What a check that warns or fails comes to, and what to do: the words Home and Health share. */
export function checkSaid(check: Pick<ActivityCheck, "name" | "message" | "evidence">): CheckSaid {
  const own = said[check.name]?.(check.evidence ?? {}, check.message);
  return own ? { ...own, original: check.message } : { title: checkLabel(check.name), detail: check.message };
}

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
