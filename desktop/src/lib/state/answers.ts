// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { onDestroy } from "svelte";
import { api, type GetResponses, type GetResult, requireState, type StateResult, writes } from "../client";

/**
 * What akm last answered, so that a view opens at once on what is known. The read is made again behind it, and when the
 * answer is another one, the open views read again and find it here. A write forgets everything: what follows a change
 * always comes from akm. Protected files are never read through this.
 */
const answers = new Map<string, Answer>();
type Answer = {
  value: Promise<unknown>;
  text?: string;
  at: number;
  /** Read for a view that has not opened yet, which does not have to ask again. */
  ahead: boolean;
};
const views = new Set<() => unknown>();
/** An answer this new is not asked for again, in milliseconds: views that open together share it. */
const FRESH = 300;
const FRESH_AHEAD = 2000;
/** akm's checks take long enough to hold up whatever is opened next. */
const FRESH_HEALTH = 30_000;
const KEEP = 60;
let written = 0,
  asking = 0,
  changed = false;

export async function known<Path extends keyof GetResponses>(
  path: Path,
  query: Record<string, string> = {},
  ahead = false,
): Promise<GetResult<Path>> {
  if (written !== writes()) forget();
  const key = `${path}?${new URLSearchParams(query)}`;
  const kept = answers.get(key);
  if (!kept) return ask(key, () => api(path, query), ahead) as Promise<GetResult<Path>>;
  const fresh = path === "/health" ? FRESH_HEALTH : kept.ahead ? FRESH_AHEAD : FRESH;
  const old = performance.now() - kept.at > fresh;
  if (old || !ahead) kept.ahead = ahead;
  if (old && kept.text !== undefined) void renew(key, kept.text, () => api(path, query));
  return kept.value as Promise<GetResult<Path>>;
}

/** The same for akm's state database, with its reason when that is not available. */
export async function knownState<Path extends keyof GetResponses>(
  path: Path,
  query: Record<string, string> = {},
): Promise<StateResult<Path>> {
  const data = await known(path, query);
  requireState(data);
  return data;
}

/** Reads the open view's data again whenever an answer it opened on turns out to be out of date. */
export function reread(view: () => unknown) {
  views.add(view);
  onDestroy(() => views.delete(view));
}

/** What the sections open on, read while nothing else is going on, so that the first visit to each is as quick as the next. */
export async function readSections() {
  for (const path of ["/settings/bundles", "/library/search", "/review", "/activity/health"])
    await readAhead(path, new URLSearchParams());
}

/** What the page at an address opens on: read when a link to it is pointed at, which is well before it is pressed. */
export async function readAhead(path: string, query: URLSearchParams) {
  const [, section, name = ""] = path.split("/").map(decodeURIComponent);
  const ref = query.get("ref");
  const since = query.get("window") ?? "30d";
  const reads: (() => Promise<unknown>)[] = [];
  if (section === "library" && ref) {
    // The page goes on with the full ref that akm gives the asset.
    reads.push(async () => {
      const read = await known("/asset", { ref }, true);
      if (!read.redacted)
        await known(
          query.get("view") === "related" ? "/asset/links" : "/desktop/file",
          { ref: read.durableRef ?? ref },
          true,
        );
    });
  } else if (path === "/library/search" && !query.size)
    reads.push(() => known("/search", { belief: "current", limit: "50" }, true));
  else if (path === "/library/map" || path === "/activity/replay") reads.push(() => known("/graph", {}, true));
  else if (section === "projects" && name) reads.push(() => known("/projects/overview", { project: name }, true));
  else if (section === "settings")
    reads.push(
      () => known("/config", {}, true),
      () => known("/bundles", {}, true),
    );
  else if (section === "review" && name) reads.push(() => known(`/proposals/${encodeURIComponent(name)}`, {}, true));
  else if (section === "review" && !query.size)
    reads.push(() =>
      known("/proposals", { status: "pending", source: "", age: "", week: "", class: "", limit: "200" }, true),
    );
  else if (path === "/" || path === "/activity/health")
    reads.push(
      () => known("/tasks/runs", { since: "7d" }, true),
      () => known("/workflows/runs", { since: "7d" }, true),
      () => known("/improve/runs", { since: "7d" }, true),
      () => known("/health", {}, true),
    );
  else if (path === "/activity/insights")
    reads.push(
      () => known("/retrieval", { since }, true),
      () => known("/improve/impact", { since }, true),
    );
  for (const read of reads) await read().catch(() => {});
}

/** Refresh and Try again: the next reads come from akm. */
export function forget() {
  written = writes();
  answers.clear();
}

function ask(key: string, read: () => Promise<unknown>, ahead: boolean) {
  const answer: Answer = { value: read(), at: performance.now(), ahead };
  answers.set(key, answer);
  if (answers.size > KEEP) answers.delete(answers.keys().next().value!);
  answer.value.then(
    (value) => {
      answer.text = JSON.stringify(value);
      answer.at = performance.now();
    },
    () => answers.get(key) === answer && answers.delete(key),
  );
  return answer.value;
}

async function renew(key: string, before: string, read: () => Promise<unknown>) {
  const kept = answers.get(key)!;
  kept.at = performance.now();
  const since = written;
  asking++;
  let next: { value: unknown } | null = null;
  try {
    next = { value: await read() };
  } catch {
    // The view asks for itself, and says why it cannot be read.
  }
  asking--;
  if (since === written && written === writes() && answers.get(key) === kept) {
    if (!next) answers.delete(key);
    else {
      kept.text = JSON.stringify(next.value);
      kept.value = Promise.resolve(next.value);
      kept.at = performance.now();
    }
    changed ||= !next || kept.text !== before;
  }
  if (asking || !changed) return;
  changed = false;
  for (const view of views) view();
}
