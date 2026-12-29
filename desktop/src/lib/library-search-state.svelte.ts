// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { SearchHit } from "./library-model";
import { known } from "./state/answers";

/** The filters under "More filters": who made an asset, as akm records it. */
export const SCOPES = [
  { key: "scope_user", label: "Made by user" },
  { key: "scope_agent", label: "Made by agent" },
  { key: "scope_run", label: "Made in run" },
  { key: "scope_channel", label: "Made in channel" },
];
/** The address also names a project when the search was opened from one: only what that project reads is searched. */
export const FILTERS = ["project", "bundle", "type", "belief", ...SCOPES.map((scope) => scope.key)];
/** "Show more" adds this many to what the search asks for, and akm answers with at most `SEARCH_MAX`. */
export const SEARCH_STEP = 50;
export const SEARCH_MAX = 200;

/** The search the address asks for and its results. They outlive the list, so an asset opened from it leads back to it. */
export class SearchState {
  /** The words, the filters and the limit, as the address has them. */
  params = $state.raw(new URLSearchParams());
  hits = $state.raw<SearchHit[] | null>(null);
  /** How many match, the ones not listed included. */
  total = $state(0);
  /** akm's remarks about the state of its index. */
  warnings = $state.raw<string[]>([]);
  loading = $state(false);
  error = $state.raw<unknown>(null);
  /** The asset that was opened from the list, and where the list was, for the way back. */
  opened = "";
  scroll = 0;
  /** Settles when the search that was started last is over. */
  done: Promise<void> = Promise.resolve();
  #key: string | null = null;
  #controller: AbortController | undefined;

  /** Brings the results in line with the address; the same search is not asked twice. */
  show(params: URLSearchParams) {
    this.params = params;
    const key = [...["q", "limit", ...FILTERS].map((name) => params.get(name) ?? "")].join("\n");
    if (key === this.#key && !this.error) return;
    this.#key = key;
    this.load();
  }
  /** The library changed: results that were read before are read again. */
  refresh() {
    if (this.hits) this.load();
  }
  load() {
    this.done = this.#read();
  }
  async #read() {
    this.stop();
    this.#controller = new AbortController();
    const { signal } = this.#controller;
    const asked = { belief: "current", limit: String(SEARCH_STEP) } as Record<string, string>;
    for (const name of ["q", "limit", ...FILTERS]) if (this.params.get(name)) asked[name] = this.params.get(name)!;
    this.loading = true;
    this.error = null;
    try {
      const read = await known("/search", asked);
      if (signal.aborted) return;
      this.hits = read.hits.filter((hit) => "ref" in hit);
      this.total = Math.max(read.total ?? 0, this.hits.length);
      this.warnings = read.warnings ?? [];
    } catch (cause) {
      if (!signal.aborted) this.error = cause;
    } finally {
      if (!signal.aborted) this.loading = false;
    }
  }
  stop() {
    this.#controller?.abort();
  }
}
