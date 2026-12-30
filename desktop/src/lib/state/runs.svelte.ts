// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Window } from "../activity-address";
import { type Answer, ask, type Shown } from "../answers.svelte";
import type { StateResult } from "../client";
import { type RunRow, runRows } from "../run-model";

/** The runs of a window, of every kind, newest first: three answers of akm's as one list. */
export class Runs implements Shown {
  since: Window;
  #tasks: Answer<StateResult<"/tasks/runs">>;
  #workflows: Answer<StateResult<"/workflows/runs">>;
  #improve: Answer<StateResult<"/improve/runs">>;
  /** Undefined until all three are read. */
  rows: RunRow[] | undefined = $derived.by(() => {
    const [tasks, workflows, improve] = [this.#tasks.current, this.#workflows.current, this.#improve.current];
    return tasks && workflows && improve
      ? runRows({ tasks: tasks.runs, workflows: workflows.runs, improve: improve.runs })
      : undefined;
  });

  constructor(since: Window) {
    this.since = since;
    this.#tasks = ask("/tasks/runs", { since });
    this.#workflows = ask("/workflows/runs", { since });
    this.#improve = ask("/improve/runs", { since });
  }
  get #all() {
    return [this.#tasks, this.#workflows, this.#improve];
  }
  /** The oldest task runs are missing. */
  get cut() {
    return this.#tasks.current?.truncated ?? false;
  }
  get error() {
    return this.#all.find((one) => one.error)?.error ?? null;
  }
  get loading() {
    return this.#all.some((one) => one.loading);
  }
  get readAt() {
    return this.#tasks.readAt;
  }
  async shown() {
    await Promise.all(this.#all.map((one) => one.shown()));
  }
  async refresh() {
    await Promise.all(this.#all.map((one) => one.refresh()));
  }
}

/** What the list of runs last showed, so that the way back from a run finds the list as it was left. */
class RunList {
  /** The address of the list, with its filters. */
  href = $state("/activity/runs");
  /** Those that the filters leave: they stand beside a run that is open. */
  listed = $state.raw<RunRow[]>([]);
  shown = $state(50);
  /** The run that was opened from the list. */
  opened = "";
}
export const runList = new RunList();
