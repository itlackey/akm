// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityHealth } from "../activity-types";
import { api, appHref } from "../client";
import { type LastRun, lastRunOf, withLastRun } from "../health-model";
import { known } from "./answers";

/** One key for each place Desktop is served from: hosts behind one proxy have one origin and are told apart by path. */
const key = () => `akm-ui-checks ${appHref("/")}`;

/** What the last run of all checks found over the network, kept by the browser until the next run. */
export function lastRun(): LastRun | null {
  try {
    const kept = JSON.parse(localStorage.getItem(key()) ?? "null");
    return Array.isArray(kept?.checks) && typeof kept.at === "string" ? kept : null;
  } catch {
    return null;
  }
}

/** akm's checks. `run` also asks what needs the network; without it the answers of the last run stand, with their time. */
export async function readHealth(run = false): Promise<ActivityHealth> {
  if (!run) return withLastRun(await known("/health"), lastRun());
  const health = await api("/health", { probe: "1" });
  try {
    localStorage.setItem(key(), JSON.stringify(lastRunOf(health, new Date().toISOString())));
  } catch {
    /* This page still has the result. */
  }
  return health;
}
