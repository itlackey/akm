// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { activity } from "akm-cli/workspace";
import type { WebState } from "../web-access.js";

export type Checks = Pick<Awaited<ReturnType<typeof activity.health>>, "hardChecks" | "advisories">;
export type HealthReport = Checks & { checkedAt: string };
type Run = (signal: AbortSignal | undefined) => Promise<Checks>;

/** A report older than this is run again when a page asks for it. */
const FRESH_MS = 10 * 60_000;

/**
 * akm's checks, run in a process of their own and held here, so that opening a page starts none of them. Every page
 * that asks while they run waits for the same run.
 */
export class HealthChecks {
  #run: Run;
  #last: HealthReport | undefined;
  #running: Promise<HealthReport> | undefined;
  #changed = false;

  constructor(run: Run) {
    this.#run = run;
  }

  /** The last report while it holds, else the one of a new run. */
  report(): Promise<HealthReport> {
    if (this.#last && !this.#changed && Date.now() - Date.parse(this.#last.checkedAt) < FRESH_MS)
      return Promise.resolve(this.#last);
    this.#running ??= this.#check().finally(() => {
      this.#running = undefined;
    });
    return this.#running;
  }

  /** Something the checks look at has changed: the next report is of a new run, and one that is under way starts over. */
  outdated() {
    this.#changed = true;
  }

  async #check(): Promise<HealthReport> {
    const signal = (globalThis as { __akmWeb?: WebState }).__akmWeb?.closing;
    this.#last = undefined;
    let report: HealthReport;
    do {
      this.#changed = false;
      const { hardChecks, advisories } = await this.#run(signal);
      report = { hardChecks, advisories, checkedAt: new Date().toISOString() };
    } while (this.#changed);
    this.#last = report;
    return report;
  }
}

export const healthChecks = new HealthChecks((signal) => activity.health({ probe: true, signal }));
