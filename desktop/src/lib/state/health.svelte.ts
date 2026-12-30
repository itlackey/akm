// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ActivityHealth } from "../activity-types";
import { Answer, type Shown } from "../answers.svelte";
import { api, apiPost } from "../client";

/**
 * akm's health report. The checks take seconds, so the server keeps its last report, from an earlier start too: a page
 * shows that one, with its time, until the server has one that holds. Asking for it runs none while the last holds.
 */
export class Health implements Shown {
  #last = new Answer<ActivityHealth | null>(() => api("/health/last"));
  /** Someone asked for a new run, and waits for it. */
  checking = $state(false);
  #refused = $state.raw<unknown>(null);
  #report = new Answer<ActivityHealth>((signal) => api("/health", {}, signal));

  constructor() {
    void this.#last.refresh();
  }
  get current() {
    return this.#report.current ?? this.#last.current ?? undefined;
  }
  get error() {
    return this.#refused ?? this.#report.error;
  }
  get loading() {
    return this.#report.loading;
  }
  get readAt() {
    return this.#report.readAt;
  }
  shown() {
    return this.#last.shown();
  }
  revisit() {
    this.#report.revisit();
  }
  refresh() {
    this.#refused = null;
    return this.#report.refresh();
  }
  /** Runs all of them now, whatever the age of the report. */
  async check() {
    if (this.checking) return;
    this.checking = true;
    this.#refused = null;
    try {
      await apiPost("/health/check", {});
      await this.#report.refresh();
    } catch (cause) {
      this.#refused = cause;
    }
    this.checking = false;
  }
}

let health: Health | undefined;
export function askHealth(): Health {
  health ??= new Health();
  health.revisit();
  return health;
}
