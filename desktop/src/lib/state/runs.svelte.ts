// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Window } from "../activity-address";
import { type RunRow, runRows } from "../run-model";
import { knownState } from "./answers";

/** The runs of a window, of every kind, newest first. `cut` says that the oldest task runs are missing. */
export async function readRuns(since: Window): Promise<{ rows: RunRow[]; cut: boolean }> {
  const [tasks, workflows, improve] = await Promise.all([
    knownState("/tasks/runs", { since }),
    knownState("/workflows/runs", { since }),
    knownState("/improve/runs", { since }),
  ]);
  return {
    rows: runRows({ tasks: tasks.runs, workflows: workflows.runs, improve: improve.runs }),
    cut: tasks.truncated,
  };
}

/** What the list of runs last showed, so that the way back from a run finds the list as it was left. */
class RunList {
  /** The address of the list, with its filters. */
  href = $state("/activity/runs");
  window = $state<Window | null>(null);
  rows = $state.raw<RunRow[]>([]);
  /** Those that the filters leave: they stand beside a run that is open. */
  listed = $state.raw<RunRow[]>([]);
  cut = $state(false);
  shown = $state(50);
  /** The run that was opened from the list. */
  opened = "";
}
export const runList = new RunList();
