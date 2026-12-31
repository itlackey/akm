// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The addresses of Activity: how they are made, and where the ones from before the five tabs lead now. */

export const WINDOWS = { "24h": "24 hours", "7d": "7 days", "30d": "30 days", "90d": "90 days" } as const;
export type Window = keyof typeof WINDOWS;

/** The window an address names, or the one the page has without it. */
export const windowIn = (params: Pick<URLSearchParams, "get">, otherwise: Window): Window => {
  const window = params.get("window") ?? "";
  return Object.hasOwn(WINDOWS, window) ? (window as Window) : otherwise;
};

/** The periods of Insights: a day says too little about search. */
export const INSIGHTS_PERIODS = ["7d", "30d", "90d"] as const;
export const insightsPeriod = (params: Pick<URLSearchParams, "get">) =>
  INSIGHTS_PERIODS.find((one) => one === params.get("window")) ?? "30d";

/** The most commits akm gives at once, which is how many Source history reads. */
export const HISTORY_LIMIT = 200;

const query = (values: Record<string, string>) => {
  const params = new URLSearchParams(Object.entries(values).filter(([, value]) => value));
  return params.size ? `?${params}` : "";
};

/** The list of runs. What is left out has its default: seven days, every kind and every result. */
export const runsHref = (filter: { window?: string; kind?: string; result?: string; q?: string } = {}) =>
  `/activity/runs${query({
    window: filter.window === "7d" ? "" : (filter.window ?? ""),
    kind: filter.kind ?? "",
    result: filter.result ?? "",
    q: filter.q ?? "",
  })}`;
/** A task run has no id of its own: its task and its start name it. */
export const taskRunHref = (task: string, at: string) => `/activity/run${query({ task, at })}`;
export const workflowRunHref = (workflow: string) => `/activity/run${query({ workflow })}`;
export const improveRunHref = (improve: string) => `/activity/run${query({ improve })}`;

/** Where an address from before the five tabs leads now; null for one that is current. */
export function movedActivity(url: { pathname: string; searchParams: URLSearchParams }): string | null {
  const view = url.pathname.split("/").at(-1);
  const get = (name: string) => url.searchParams.get(name) ?? "";
  if (view === "improve") return "/activity/insights";
  if (view !== "overview") return null;
  const window = get("window") in WINDOWS ? get("window") : "";
  if (get("run")) return workflowRunHref(get("run"));
  if (get("improve")) return improveRunHref(get("improve"));
  if (get("task")) return get("at") ? taskRunHref(get("task"), get("at")) : runsHref({ window, q: get("task") });
  if (get("view") === "runs") return runsHref({ window });
  if (["usage", "retrieval", "misses"].includes(get("view"))) return `/activity/insights${query({ window })}`;
  const check = /^health-check-(.+)$/.exec(get("anchor"))?.[1];
  return `/activity/health${query({ check: check ? decodeURIComponent(check) : "" })}`;
}
