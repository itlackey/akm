// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

export class ApiError extends Error {
  code: string;
  status: number;
  constructor(message: string, code = "", status = 0) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

import type { JsonPayload } from "./server/http";
import type { routes } from "./server/routes";
import type { Asset } from "./types";

// Where the UI is served from: "" at the root of a site, "/akm" when a proxy serves it under that path and removes it
// before forwarding. Kit works it out from the page's address (`$app/paths`); `hooks.client.ts` (the first module Kit loads in
// the browser, before any load function or component) hands it over, so that this module needs no Kit import. Links, navigation and API calls keep app paths ("/library/search") and add it here.
let root = "";

export { root as appBase };
export function setRoot(base: string) {
  root = base;
}
/** An app path ("/library/search?q=a") as an address the browser can follow; anything else is returned as it is. */
export function appHref(path: string): string {
  return path.startsWith("/") && !path.startsWith("//") ? root + path : path;
}
/** The app path of a browser pathname: the reverse of `appHref`. */
export function appPath(pathname: string): string {
  return root && pathname.startsWith(`${root}/`) ? pathname.slice(root.length) : pathname;
}
export type HostedRequest = (
  path: string,
  init: { method: "GET" | "POST"; body?: string; signal?: AbortSignal },
) => Promise<Response>;

// The hosted page is marked independently of the adapter. A missing host must never select fetch.
export const hosted = typeof document !== "undefined" && document.querySelector('meta[name="akm-hosted"]') !== null;
const frame = hosted ? (window.frameElement as (Element & { akmRequest?: HostedRequest }) | null) : null;
const hostRequest = frame?.akmRequest;

type RequestOptions = { method: "GET"; signal?: AbortSignal } | { method: "POST"; body: string };

async function request(path: string, options: RequestOptions): Promise<Response> {
  if (hosted) {
    if (typeof hostRequest !== "function") throw new Error("Open AKM Web from its host application.");
    return hostRequest(path, options);
  }
  if (options.method === "POST")
    return fetch(appHref(path), { ...options, headers: { "content-type": "application/json" } });
  return fetch(appHref(path), options.signal === undefined ? {} : { signal: options.signal });
}

// True for a person logged in with a session cookie (the layout asks `GET /api/session`). When that session ends, a 401
// means the login form is due: one reload shows it. Under the header (Desktop, a proxy) a 401 is only an error.
let cookieSession = false;
export function setCookieSession(on: boolean) {
  cookieSession = on;
}
/** A failed response: reloads (once, whatever the number of calls in flight) when the person's session has ended. */
export function sessionEnded(status: number) {
  if (status !== 401 || !cookieSession) return;
  cookieSession = false;
  location.reload();
}
type Method = "GET" | "POST";
type Route = (typeof routes)[number];
type ApiPath<Url extends string> = Url extends `/api${infer Path}` ? Path : never;
type RequestPath<Path extends string> = Path extends `${infer Prefix}/:${string}/${infer Tail}`
  ? `${Prefix}/${string}/${Tail}`
  : Path extends `${infer Prefix}/:${string}`
    ? `${Prefix}/${string}`
    : Path;
type ResponseRoutes<M extends Method> = {
  [R in Extract<Route, { method: M }> as RequestPath<ApiPath<R["url"]>>]: JsonPayload<Awaited<ReturnType<R["run"]>>>;
};
export type GetResponses = ResponseRoutes<"GET"> & { "/session": { ok: true; active: boolean; session: boolean } };
export type PostResponses = ResponseRoutes<"POST"> & { "/session/logout": { ok: true } };
export type GetResult<Path extends keyof GetResponses> = GetResponses[Path];
export type PostResult<Path extends keyof PostResponses> = PostResponses[Path];

export function api<Path extends keyof GetResponses>(
  path: Path,
  query?: Record<string, string>,
  signal?: AbortSignal,
): Promise<GetResult<Path>>;
export function api(path: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<unknown> {
  const params = new URLSearchParams(Object.entries(query).filter(([, value]) => value !== ""));
  return request(`/api${path}${params.size ? `?${params}` : ""}`, {
    method: "GET",
    ...(signal === undefined ? {} : { signal }),
  }).then((response) => readResponse(response, path));
}

export function apiPost<Path extends keyof PostResponses>(path: Path, body: unknown): Promise<PostResult<Path>>;
export function apiPost(path: string, body: unknown): Promise<unknown> {
  return request(`/api${path}`, { method: "POST", body: JSON.stringify(body) ?? "{}" }).then((response) =>
    readResponse(response, path),
  );
}

async function readResponse(response: Response, path: string): Promise<unknown> {
  if (!response.ok) sessionEnded(response.status);
  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new ApiError("AKM returned an invalid JSON response.", "", response.status);
  }
  if (payload !== null && typeof payload === "object") {
    // An embedding host or proxy can deny the request before it reaches AKM's route.
    if (
      !response.ok &&
      (!("ok" in payload) || payload.ok === false) &&
      "error" in payload &&
      typeof payload.error === "string"
    ) {
      const code = "code" in payload && typeof payload.code === "string" ? payload.code : "";
      throw new ApiError(payload.error, code, response.status);
    }
    if (response.ok && "ok" in payload && payload.ok === true) {
      // Session status and logout are served by the auth hook and have their own envelopes.
      if (path === "/session/logout") return { ok: true };
      if (
        path === "/session" &&
        "active" in payload &&
        typeof payload.active === "boolean" &&
        "session" in payload &&
        typeof payload.session === "boolean"
      )
        return payload;
      if (path !== "/session" && Object.hasOwn(payload, "data") && "data" in payload) return payload.data;
    }
  }
  throw new ApiError("AKM returned an invalid response.", "", response.status);
}

/** akm says its state database cannot be read: there is none yet, or it needs a migration first. */
export type StateUnavailable = { available: false; reason: "absent" | "needs-migration" };
export function stateUnavailableText(state: StateUnavailable): string {
  return state.reason === "absent"
    ? "AKM has no state database yet."
    : "AKM's state database needs a migration first: run `akm migrate apply`.";
}
export type StateResult<Path extends keyof GetResponses> = Exclude<GetResult<Path>, StateUnavailable>;

function requireState<T>(data: T): asserts data is Exclude<T, StateUnavailable> {
  if (
    data &&
    typeof data === "object" &&
    "available" in data &&
    data.available === false &&
    "reason" in data &&
    (data.reason === "absent" || data.reason === "needs-migration")
  )
    throw new Error(stateUnavailableText({ available: false, reason: data.reason }));
}

/** Read from akm's state database and report its reason when unavailable. */
export async function apiState<Path extends keyof GetResponses>(
  path: Path,
  query: Record<string, string> = {},
): Promise<StateResult<Path>> {
  const data = await api(path, query);
  requireState(data);
  return data;
}

/** The folder the person picks in the operating system's dialog (AKM Desktop app only), or null when they cancel. */
export async function pickFolder(start = ""): Promise<string | null> {
  return (await apiPost("/desktop/pick-folder", start ? { start } : {})).path;
}
export function title(asset?: {
  title?: unknown;
  metadata?: Record<string, unknown> | null;
  frontmatter?: Record<string, unknown> | null;
  name?: string | null;
  ref?: string;
}): string {
  const explicit = asset?.title ?? asset?.metadata?.title ?? asset?.frontmatter?.title;
  return typeof explicit === "string" && explicit
    ? explicit
    : asset?.name?.replace(/[-_]/g, " ") || asset?.ref?.split("/").pop()?.replace(/[-_]/g, " ") || "Untitled asset";
}
/** Match a search hit to a durable URL without conflating identical paths in different bundles. */
export function matchesAssetRef(
  hit: { ref: string; origin?: string | null },
  ref: string,
  defaultBundle: string,
): boolean {
  const qualify = (value: string, bundle: string) => (value.includes("//") || !bundle ? value : `${bundle}//${value}`);
  return qualify(hit.ref, hit.origin || defaultBundle) === qualify(ref, defaultBundle);
}
/** The display contract for documents, command templates, and agent prompts. */
export function assetSource(asset?: Pick<Partial<Asset>, "content" | "template" | "prompt"> | null): string {
  return asset?.content || asset?.template || asset?.prompt || "";
}
export function date(value: unknown): string {
  if (typeof value !== "string" || !value) return "Not recorded";
  const parsed = new Date(value);
  return Number.isNaN(parsed.valueOf()) ? value : parsed.toLocaleString();
}
export function saveContent(source: string, draft: string): string {
  if (draft === source.replace(/\r\n?/g, "\n")) return source;
  return source.includes("\r\n") && !/[\r\n]/.test(source.replace(/\r\n/g, ""))
    ? draft.replace(/\r?\n/g, "\r\n")
    : draft;
}
export function toggleSelection(selected: string[], id: string, max = Infinity): string[] {
  return selected.includes(id)
    ? selected.filter((item) => item !== id)
    : selected.length < max
      ? [...selected, id]
      : selected;
}
/** A bounded, integer-only scale for count charts, including the single-event case. */
export function countAxis(observedMaximum: number): { maximum: number; ticks: number[] } {
  const observed = Number.isFinite(observedMaximum) ? Math.max(1, Math.ceil(observedMaximum)) : 1;
  const roughStep = observed / 4;
  const magnitude = 10 ** Math.floor(Math.log10(roughStep));
  const factor = [1, 2, 5, 10].find((value) => value * magnitude >= roughStep) ?? 10;
  const step = Math.max(1, factor * magnitude);
  const maximum = Math.ceil(observed / step) * step;
  return { maximum, ticks: Array.from({ length: Math.round(maximum / step) + 1 }, (_, index) => index * step) };
}
