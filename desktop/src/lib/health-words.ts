// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What `akm doctor`'s checks look at and what they found, in Desktop's words, as Home, Health and Connections say it. */

import { runsHref, type Window } from "./activity-address.ts";
import type { ActivityCheck } from "./activity-types";
import { missingConnection } from "./connections-model.ts";
import { age, agentLabel, bytes, percent, plural } from "./format.ts";
import { filesHref, parentPath } from "./library-files-model.ts";
import { learningSettings } from "./settings-presenter.ts";

export const healthCheckAnchor = (name: string) => `health-check-${encodeURIComponent(name)}`;
/** What each check looks at, in words; a check this Desktop does not know keeps its id, spaced out. */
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
/** One thing that is wrong, in Desktop's words. */
export interface CheckSaid {
  /** What is wrong, without a full stop. */
  title: string;
  /** What to know or do about it, in one or two sentences. */
  detail: string;
  /** Where it is put right, and the words of the link to it. */
  href?: string;
  action?: string;
}
type Evidence = Record<string, unknown>;
const count = (value: unknown) => (typeof value === "number" ? value : 0);
const list = (value: unknown): Evidence[] => (Array.isArray(value) ? value : []);

const software = { href: "/settings/software", action: "Open Software" };
const bundles = { href: "/settings/bundles", action: "Open Bundles" };
const connections = { href: "/settings/connections", action: "Open Connections" };
const configuration = { href: "/settings/config", action: "Open Configuration" };
export const failedRuns = { href: runsHref({ result: "failed" }), action: "See failed runs" };
const DAY = 86_400_000;
/** The shortest period of the list of runs that holds one this old. */
const periodOf = (ms: number): Window => (ms < 7 * DAY ? "7d" : ms < 30 * DAY ? "30d" : "90d");

/** Work that has no place to run, as the connections check names it. */
const WORK: Record<string, string> = {
  improve: "Improve",
  judges: "Checking suggested changes",
  agents: "Work for agents",
  extract: "Learning from sessions",
  enrich: "Describing new memories",
  embedding: "Semantic search",
};
const ago = (at: string) => (age(at) === "just now" ? "just now" : `${age(at)} ago`);
/**
 * What the connections check found: one problem for each connection, agent and fault in the settings. A row that a run
 * of all checks asked over the network has `checkedAt`, the time of that run.
 */
function connectionProblems(rows: Evidence[]): CheckSaid[] {
  const settings = new Map<string, string[]>();
  const found = rows.flatMap((row): CheckSaid[] => {
    const name = String(row.name);
    if (row.type === "connection") {
      const here = { ...connections, href: `${connections.href}?${new URLSearchParams({ name })}` };
      const noKey = row.key === "env-unset";
      if (row.reachable === false)
        return [
          {
            title: `Connection ${name} does not answer`,
            detail: [
              "Check its address, and that it runs.",
              noKey ? "The variable that holds its key is not set either." : "",
              row.checkedAt ? `Checked ${ago(String(row.checkedAt))}.` : "",
            ]
              .filter(Boolean)
              .join(" "),
            ...here,
          },
        ];
      return noKey
        ? [{ title: `Connection ${name} has no key`, detail: "The variable that holds its key is not set.", ...here }]
        : [];
    }
    if (row.type === "harness") {
      const agent = agentLabel(String(row.platform));
      if (row.installed === false)
        return [
          {
            title: `${agent} was not found on this computer`,
            detail: "Install it, or remove it in Configuration.",
            ...configuration,
          },
        ];
      return row.error
        ? [
            {
              title: `${agent} does not start`,
              detail: "akm asked for its version and got an error.",
              ...configuration,
            },
          ]
        : [];
    }
    // Work whose settings lead nowhere: said once for each fault, whatever work shares it.
    if (row.problem) {
      const fault = String(row.problem);
      const work = WORK[String(row.process)] ?? String(row.process);
      settings.set(fault, [...(settings.get(fault) ?? []), work]);
    }
    return [];
  });
  for (const [fault, work] of settings) {
    const gone = missingConnection(fault);
    const [first, ...others] = work;
    const shared = new Intl.ListFormat("en-GB").format(
      others.map((name, at) => (at ? name.charAt(0).toLowerCase() + name.slice(1) : name)),
    );
    found.push(
      /none is named "default"/.test(fault)
        ? {
            title: "No default connection or agent",
            detail: "Name one of them “default”. akm uses it for work that names none.",
            ...connections,
          }
        : gone
          ? {
              title: `${first} uses the connection ${gone}, which does not exist`,
              detail: others.length
                ? `${shared} ${others.length === 1 ? "uses" : "use"} it too. They fail until you choose another.`
                : "It fails until you choose another.",
              href: learningSettings,
              action: "Choose another",
            }
          : {
              title: `${work.join(", ")} cannot run`,
              detail: "Its settings name nothing akm can use.",
              ...configuration,
              href: learningSettings,
            },
    );
  }
  return found;
}

const plugin = (name: string) => (_: Evidence, message: string) => ({
  ...(message.includes("newer than the running CLI")
    ? { title: `akm is older than the ${name} plugin`, detail: "Update akm to the version the plugin was made for." }
    : { title: `The ${name} plugin needs an update`, detail: "It was made for another version of akm." }),
  ...software,
});

/** The checks Desktop has its own words for. A check that is not here, or gives null, is shown as akm wrote it. */
const said: Record<string, (evidence: Evidence, message: string) => CheckSaid | CheckSaid[] | null> = {
  "state-db-migrations": () => ({
    title: "akm's records need an update",
    detail: "An older version of akm wrote them. Run akm migrate apply.",
  }),
  "active-runs": (e) => {
    const stopped = list(e.stuckActiveTasks);
    if (!stopped.length) return null;
    const oldest = Math.max(...stopped.map((run) => count(run.ageMs)));
    const names = [...new Set(stopped.map((run) => String(run.taskId)))];
    const one = stopped.length === 1;
    return {
      title: one ? "A task run ended with no result" : `${stopped.length} task runs ended with no result`,
      detail: one
        ? `${names[0]} started ${ago(new Date(Date.now() - oldest).toISOString())} and is no longer running.`
        : `${names.join(", ")} ${names.length === 1 ? "is" : "are"} no longer running.`,
      href: runsHref({ window: periodOf(oldest), kind: "task", result: "unknown" }),
      action: one ? "See the run" : "See these runs",
    };
  },
  "connections-and-harnesses": (e) => connectionProblems(list(e.rows)),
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
        href: "/settings/config?section=search-settings",
        action: "Open Semantic search",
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
    const found = list(e.findings).map(
      (finding) => /^(.*?): (.*)$/s.exec(String(finding)) ?? ["", "", String(finding)],
    );
    return [...new Set(found.map(([, name]) => name!))].map((name) => {
      const lines = found.filter(([, of]) => of === name).map(([, , line]) => line!);
      const waits = lines.flatMap((line) => {
        const [, count, what] = /^(\d+) (commit|file)\(s\) not /.exec(line) ?? [];
        return what ? [`${plural(Number(count), what)} to ${what === "commit" ? "push" : "commit"}`] : [];
      });
      if (waits.length === lines.length)
        return {
          title: `${name} has ${waits.join(" and ")}`,
          detail: "This work is only on this computer.",
          href: filesHref({ bundle: name, path: "" }),
          action: "Open Files",
        };
      return {
        title: `Bundle ${name} is not in step with Git`,
        detail: `${lines.join("; ")}.`,
        href: `/settings/bundles?manage=${encodeURIComponent(name)}`,
        action: "Open the bundle",
      };
    });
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
    const [first] = list(e.bundles);
    const inside = String((first?.files as string[] | undefined)?.[0] ?? "")
      .slice(String(first?.bundle ?? "").length + 1)
      .replaceAll("\\", "/");
    const blocked = list(e.blockedRuns).length;
    return files
      ? {
          title: `${plural(files, "workflow file")} will not run in akm 0.11`,
          detail: `Turn ${files === 1 ? "it into a task or a command" : "them into tasks or commands"} before you update akm.`,
          // In Files, for the index leaves out a workflow it cannot read.
          href: filesHref({
            bundle: String(first?.id ?? ""),
            path: files === 1 ? parentPath(inside) : "workflows",
            ...(files === 1 ? { file: inside, open: true } : {}),
          }),
          action: files === 1 ? "See the workflow" : "See the workflows",
        }
      : {
          title: `${plural(blocked, "workflow run")} must end before akm 0.11`,
          detail: "They wait for a step and cannot go on after the update. Resume or abandon them.",
          href: runsHref({ window: "90d", kind: "workflow", result: "waiting" }),
          action: "See these runs",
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
export function checkSaid(check: Pick<ActivityCheck, "name" | "message" | "evidence">): CheckSaid[] {
  const own = [said[check.name]?.(check.evidence ?? {}, check.message) ?? []].flat();
  return own.length ? own : [{ title: checkLabel(check.name), detail: check.message }];
}

export type BackupsPrune = import("./client").PostResult<"/backups/prune">;
/** What a prune removed, or would, in words: "12 backups, 1.9 GB (tasks 8, asset-engine-keys 4)". */
export function pruneSummary(result: BackupsPrune): string {
  const folders = result.folders.map((f) => `${f.folder} ${f.count}`).join(", ");
  return `${plural(result.count, "backup")}, ${bytes(result.bytes)}${folders ? ` (${folders})` : ""}`;
}
