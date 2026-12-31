// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What needs care, as Home and Health both show it: each problem once, worst first. Then the checks that need nothing. */

import type { ActivityCheck, ActivityHealth } from "./activity-types";
import { age, plural } from "./format.ts";
import { type CheckSaid, checkSaid, failedRuns } from "./health-words.ts";
import type { RunRow } from "./run-model.ts";

export interface Problem extends CheckSaid {
  key: string;
  /** The checks this problem stands for. */
  checks: string[];
  tone: "fail" | "warn";
}

/** These checks look at the same runs as the list does, so a run that failed is said once, by the list. */
const ABOUT_RUNS = ["task-fail-rate", "improve-failures"];

const allChecks = (health: ActivityHealth | undefined) => (health ? [...health.hardChecks, ...health.advisories] : []);
export const isProblem = (check: ActivityCheck) => check.status === "fail" || check.status === "warn";

/**
 * Everything that failed, then every warning. `runs` are the runs of the last seven days; either input is undefined when it
 * could not be read, and the other still says what it found.
 */
export function healthProblems(
  health: ActivityHealth | undefined,
  runs: RunRow[] | undefined,
  now = Date.now(),
): Problem[] {
  const failed = (runs ?? []).filter((run) => run.outcome === "failed");
  const latest = failed[0];
  const wrong = allChecks(health).filter(isProblem);
  const about = latest ? wrong.filter((check) => ABOUT_RUNS.includes(check.name)).map((check) => check.name) : [];
  const problems = wrong
    .filter((check) => !about.includes(check.name))
    .flatMap((check) =>
      checkSaid(check).map(
        (said, index): Problem => ({
          ...said,
          key: `${check.name} ${index}`,
          checks: [check.name],
          tone: check.status as Problem["tone"],
        }),
      ),
    );
  if (latest) {
    const when = age(latest.startedAt, now);
    problems.push({
      key: "runs",
      checks: about,
      tone: "fail",
      title: `${plural(failed.length, "run")} failed in the last 7 days`,
      detail: `The latest is ${latest.name}, ${when === "just now" ? when : `${when} ago`}.`,
      ...failedRuns,
    });
  }
  return [...problems.filter((one) => one.tone === "fail"), ...problems.filter((one) => one.tone === "warn")];
}

/** The heading of the list: "4 things need attention". */
export const attentionTitle = (count: number): string =>
  count ? `${plural(count, "thing")} ${count === 1 ? "needs" : "need"} attention` : "Nothing needs attention";

const CONNECTIONS = "connections-and-harnesses";
type Row = { type?: string; name?: string; endpoint?: string; reachable?: boolean; error?: string };
const rowsOf = (check: ActivityCheck | undefined): Row[] => {
  const rows = (check?.evidence as { rows?: unknown } | undefined)?.rows;
  return Array.isArray(rows) ? rows : [];
};
/** Whether a connection answered when it was last asked, and when; null when it was not, or has another address now. */
export function connectionAnswer(health: ActivityHealth | undefined, name: string, endpoint: string | undefined) {
  const row = rowsOf(allChecks(health).find((check) => check.name === CONNECTIONS)).find(
    (one) => one.type === "connection" && one.name === name && one.endpoint === endpoint,
  );
  return health && typeof row?.reachable === "boolean"
    ? { reachable: row.reachable, error: row.error ?? "", checkedAt: health.probedAt }
    : null;
}

export interface CheckGroup {
  /** What stays the same while the count in the label changes. */
  name: string;
  /** "10 passing": the count and what these checks have in common. */
  label: string;
  /** What to know about the group; "" where the label says it all. */
  note: string;
  /** Something is in the way of these checks; akm's message says what. */
  blocked: boolean;
  passed: boolean;
  checks: ActivityCheck[];
}
const GROUPS: Array<[key: string, label: string, note: string]> = [
  ["pass", "passing", ""],
  ["not-probed", "not checked", ""],
  ["blocked", "could not be checked", "Something these checks depend on is not working."],
  ["off", "turned off", "These belong to parts of akm that are turned off."],
  ["idle", "with nothing to check yet", "akm has not recorded what these checks look at."],
  ["doctor", "checked only in a terminal", "akm doctor writes a test record for it. Desktop only reads akm's records."],
];
const NOT_HERE = "state-db-round-trip";
/** The checks that need nothing, by why: a check akm could not decide says so, and never counts as passing. */
export function healthGroups(health: ActivityHealth): CheckGroup[] {
  const key = (check: ActivityCheck) => {
    // akm passes this check when semantic search is off, for its keyword search is well.
    if ((check.evidence as { mode?: string } | undefined)?.mode === "off") return "off";
    return check.status !== "unknown" ? check.status : check.name === NOT_HERE ? "doctor" : check.reason;
  };
  return GROUPS.flatMap(([name, label, note]) => {
    const checks = allChecks(health).filter((check) => key(check) === name);
    return checks.length
      ? [
          {
            name,
            label: `${checks.length} ${label}`,
            note,
            blocked: name === "blocked",
            passed: name === "pass",
            checks,
          },
        ]
      : [];
  });
}
