// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityHealth } from "../activity-types";
import { Answer } from "../answers.svelte";
import { api, apiPost, appHref } from "../client";

/** One key for each place Desktop is served from: hosts behind one proxy have one origin and are told apart by path. */
const key = () => `akm-ui-checks ${appHref("/")}`;

function keptReport(): ActivityHealth | undefined {
  try {
    const report = JSON.parse(localStorage.getItem(key()) ?? "null");
    return Array.isArray(report?.hardChecks) && Array.isArray(report.advisories) ? report : undefined;
  } catch {
    return undefined;
  }
}
async function readReport(): Promise<ActivityHealth> {
  const report = await api("/health");
  try {
    localStorage.setItem(key(), JSON.stringify(report));
  } catch {
    /* This window still has it. */
  }
  return report;
}

let report: Answer<ActivityHealth> | undefined;
/**
 * akm's checks. They take seconds, so the browser keeps the last report and a newly opened app shows that one, with its
 * time, until the server has the next. The server runs them; asking starts none while its report holds.
 */
export function askHealth(): Answer<ActivityHealth> {
  report ??= new Answer(readReport, keptReport());
  report.revisit();
  return report;
}
/** Runs them all now, whatever the age of the report. */
export async function checkAgain(): Promise<void> {
  await apiPost("/health/check", {});
  await askHealth().refresh();
}
