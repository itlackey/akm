// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityCheck, ActivityOverview } from "./activity-types";
import { age, agentLabel, bytes, percent, plural, shortDate } from "./format.ts";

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
          detail: `Turn ${files === 1 ? "it into a task or a command" : "them into tasks or commands"}. Run akm migrate status to see how.`,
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

/** One line under "Needs attention": a failure or a warning, and the one place to go for it. */
export interface HomeConcern extends CheckSaid {
  key: string;
  tone: "fail" | "warn";
  href: string;
  action: string;
}

/** Everything that failed, then every warning. A fact is said once: the runs that failed, not also the check about them. */
export function homeConcerns(data: ActivityOverview | null): HomeConcern[] {
  if (!data) return [];
  const runs: HomeConcern[] = [];
  const counted = new Set<string>();
  // metrics covers the requested seven days.
  const tasks = data.metrics?.tasks;
  if (tasks?.failed) {
    const names = (data.taskFailures ?? []).map((task) => task.taskId);
    counted.add("task-fail-rate");
    runs.push({
      key: "task-runs",
      tone: "fail",
      title: `${tasks.failed.toLocaleString()} of ${plural(tasks.runs, "task run")} failed in the last 7 days`,
      detail: [...names.slice(0, 3), ...(names.length > 3 ? [`${names.length - 3} more`] : [])].join(", "),
      ...failedRuns,
    });
  }
  const failed = data.improveRuns.filter((run) => run.ok === false);
  if (failed.length) {
    counted.add("improve-failures");
    runs.push({
      key: "improve-runs",
      tone: "fail",
      title: `${failed.length} of the latest ${plural(data.improveRuns.length, "improve run")} failed`,
      detail: `The last failure was ${shortDate(failed[0]!.startedAt)}.`,
      ...failedRuns,
    });
  }
  const checks = [...(data.health?.hardChecks ?? []), ...(data.health?.advisories ?? [])];
  const checkItems = (status: "fail" | "warn") =>
    checks
      .filter((check) => check.status === status && !counted.has(check.name))
      .map(
        (check): HomeConcern => ({
          key: check.name,
          tone: status,
          action: "See check",
          href: `/activity/health?${new URLSearchParams({ check: check.name })}`,
          ...checkSaid(check),
        }),
      );
  return [...checkItems("fail"), ...runs, ...checkItems("warn")];
}

/** What of Home could not be read, in words. While anything is here, Home does not say that all is well. */
export function homeCoverage(data: ActivityOverview | null): string[] {
  const missing = new Set<string>();
  if (!data?.health) missing.add("health checks");
  if (!data?.metrics || data.taskFailures === null || data.errors?.state) missing.add("runs");
  for (const key of Object.keys(data?.errors ?? {}))
    if (!["health", "metrics", "state"].includes(key)) missing.add(key);
  return [...missing];
}

export type BackupsPrune = import("./client").PostResult<"/backups/prune">;
/** What a prune removed, or would, in words: "12 backups, 1.9 GB (tasks 8, asset-engine-keys 4)". */
export function pruneSummary(result: BackupsPrune): string {
  const folders = result.folders.map((f) => `${f.folder} ${f.count}`).join(", ");
  return `${plural(result.count, "backup")}, ${bytes(result.bytes)}${folders ? ` (${folders})` : ""}`;
}
