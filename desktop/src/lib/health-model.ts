// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Health as a page shows it: each problem once, worst first, then the checks that need nothing, in groups. */

import { runsHref } from "./activity-address.ts";
import type { ActivityCheck, ActivityHealth } from "./activity-types";
import { age, plural } from "./format.ts";
import { checkSaid } from "./home-model.ts";
import type { RunRow } from "./run-model.ts";

export interface Problem {
  /** The checks this problem stands for. */
  checks: ActivityCheck[];
  tone: "fail" | "warn";
  title: string;
  detail: string;
  href?: string;
  action?: string;
}

/** These checks look at the same runs as the list does, so a run that failed is said once, by the list. */
const ABOUT_RUNS = ["task-fail-rate", "improve-failures"];

const allChecks = (health: ActivityHealth) => [...health.hardChecks, ...health.advisories];

/** What needs care. `runs` are the runs of the last week, or null when they could not be read. */
export function healthProblems(health: ActivityHealth, runs: RunRow[] | null, now = Date.now()): Problem[] {
  const failedRuns = (runs ?? []).filter((run) => run.outcome === "failed");
  const latest = failedRuns[0];
  const wrong = allChecks(health).filter((check) => check.status === "fail" || check.status === "warn");
  const about = latest ? wrong.filter((check) => ABOUT_RUNS.includes(check.name)) : [];
  const problems: Problem[] = wrong
    .filter((check) => !about.includes(check))
    .map((check) => {
      const { title, detail, href, action } = checkSaid(check);
      return {
        checks: [check],
        tone: check.status as Problem["tone"],
        title,
        detail,
        ...(href && action ? { href, action } : {}),
      };
    });
  if (latest) {
    const when = age(latest.startedAt, now);
    problems.push({
      checks: about,
      tone: "fail",
      title: `${plural(failedRuns.length, "run")} failed this week`,
      detail: `The latest is ${latest.name}, ${when === "just now" ? when : `${when} ago`}.`,
      href: runsHref({ result: "failed" }),
      action: "See failed runs",
    });
  }
  return [...problems.filter((one) => one.tone === "fail"), ...problems.filter((one) => one.tone === "warn")];
}

export interface CheckGroup {
  /** "10 passing": the count and what these checks have in common. */
  label: string;
  /** What to know about the group; "" where the label says it all. */
  note: string;
  checks: ActivityCheck[];
}
const GROUPS: Array<[key: string, label: string, note: string]> = [
  ["pass", "passing", ""],
  ["not-probed", "not checked", "These need the network or write a test record. Run all checks includes them."],
  ["blocked", "could not be checked", "Something these checks depend on is not working."],
  ["off", "turned off", "These belong to parts of akm that are turned off."],
  ["idle", "with nothing to check yet", "akm has not recorded what these checks look at."],
];
/** The checks that need nothing, by why: a check akm could not decide says so, and never counts as passing. */
export function healthGroups(health: ActivityHealth): CheckGroup[] {
  const key = (check: ActivityCheck) => (check.status === "unknown" ? check.reason : check.status);
  return GROUPS.flatMap(([name, label, note]) => {
    const checks = allChecks(health).filter((check) => key(check) === name);
    return checks.length ? [{ label: `${checks.length} ${label}`, note, checks }] : [];
  });
}
