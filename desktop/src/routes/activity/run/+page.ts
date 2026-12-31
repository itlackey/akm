// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { type Answer, ask, shown } from "../../../lib/answers.svelte";
import type { StateResult } from "../../../lib/client";
import { Runs, runList } from "../../../lib/state/runs.svelte";
import type { PageLoad } from "./$types";

type History = Answer<StateResult<"/tasks/history">>;

/** The run the address names. A task run is named by its task and its start. */
export const load: PageLoad = async ({ url }) => {
  const [task, at, workflow, improve] = ["task", "at", "workflow", "improve"].map(
    (name) => url.searchParams.get(name) ?? "",
  ) as [string, string, string, string];
  const named = task && at && !workflow && !improve;
  const run = {
    trace: workflow ? ask("/workflows/run", { id: workflow }) : undefined,
    improved: improve && !workflow ? ask("/improve/run", { id: improve }) : undefined,
    ran: named ? (ask("/tasks/history", { taskId: task, since: at, until: at }) as History) : undefined,
  };
  const log = named ? ask("/tasks/log", { taskId: task, startedAt: at }) : undefined;
  // The other runs only put this one in context: the page says nothing when they cannot be read.
  const others = named ? (ask("/tasks/history", { taskId: task, since: "30d", limit: "200" }) as History) : undefined;
  // Opened by its address: the newest runs stand beside it. Without them the run has the page.
  const beside = runList.listed.length ? undefined : new Runs("7d");
  await shown(...[run.trace, run.improved, run.ran, log, others, beside].filter((one) => one !== undefined));
  return { task, at, workflow, improve, ...run, log, others, beside };
};
