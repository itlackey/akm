// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import {
  AkmError,
  activity,
  CONFLICT_CODES,
  clearAdapterCaches,
  embedPendingWrites,
  scrubUrlCredentials,
} from "akm-cli/workspace";
import { NEWER_INDEX_MESSAGE } from "../engine-skew.js";
import { healthChecks } from "./features/health.js";
import { HttpFailure } from "./input.js";
import { type Route, routes, USAGE_PAGE_ROUTE } from "./routes.js";
import { failure } from "./security.js";

/** The one place an error becomes an HTTP status and code. */
export function toHttpError(error: unknown): { status: number; code: string; message: string } {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof HttpFailure) return { status: error.status, code: error.code, message };
  if (!(error instanceof AkmError)) return { status: 500, code: "INTERNAL_ERROR", message };
  if (error.code === "INDEX_SCHEMA_INCOMPATIBLE")
    return { status: 409, code: error.code, message: NEWER_INDEX_MESSAGE };
  if (CONFLICT_CODES.has(error.code)) return { status: 409, code: error.code, message };
  const status = { usage: 400, "not-found": 404, config: 409, transient: 503 }[error.kind];
  return { status, code: error.code, message };
}

export const fail = (status: number, code: string, message: string) =>
  failure(status, code, scrubUrlCredentials(message) as string);
const failed = (error: unknown) => {
  const { status, code, message } = toHttpError(error);
  return fail(status, code, message);
};

type OmittedJsonValue = undefined | symbol | ((...args: never[]) => unknown);

/** The JSON payload of an operation after the route copies its enumerable data. */
export type JsonPayload<T> = T extends OmittedJsonValue
  ? undefined
  : T extends bigint
    ? never
    : T extends Date | ReadonlyMap<unknown, unknown> | ReadonlySet<unknown>
      ? Record<string, never>
      : T extends readonly unknown[]
        ? {
            [K in keyof T]:
              | Exclude<JsonPayload<T[K]>, undefined>
              | (undefined extends JsonPayload<T[K]> ? null : never);
          }
        : T extends object
          ? { [K in keyof T as K extends symbol ? never : K]: JsonPayload<T[K]> }
          : T;

// Operations return plain JSON-safe data (no bigint, no envelope).
export const success = (data: unknown) => Response.json({ ok: true, data: scrubUrlCredentials(data) });
/** A response that returns literal bytes (a file's text, an explicit reveal): not scrubbed and never cached. */
const literal = (data: unknown) => Response.json({ ok: true, data }, { headers: { "Cache-Control": "no-store" } });

const DEFAULT_LIMIT = 65_536;
const DOCUMENT_LIMIT = 8 * 1_048_576;

function find(method: string, path: string): { route: Route; params: Record<string, string> } | undefined {
  for (const route of routes) {
    if (route.method !== method) continue;
    const match = route.path.exec(path);
    if (match)
      return {
        route,
        params: Object.fromEntries(
          Object.entries(match.groups ?? {}).map(([key, value]) => [key, decodeURIComponent(value ?? "")]),
        ),
      };
  }
}

async function readBody(request: Request, limit: number): Promise<unknown | Response> {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) {
    return failure(415, "UNSUPPORTED_MEDIA_TYPE", "Actions require application/json.");
  }
  if (Number(request.headers.get("content-length")) > limit)
    return failure(413, "BODY_TOO_LARGE", `Body exceeds ${limit} bytes.`);
  const reader = request.body?.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  if (reader)
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return failure(413, "BODY_TOO_LARGE", `Body exceeds ${limit} bytes.`);
      }
      chunks.push(value);
    }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return failure(400, "INVALID_JSON_ARGUMENT", "The body must be valid JSON.");
  }
}

/** Serve one /api request: look the route up, apply its limits, run its operation, and wrap the result. */
export async function dispatch(request: Request, url: URL): Promise<Response> {
  const read = request.method === "GET" || request.method === "HEAD";
  if (!read && request.method !== "POST")
    return failure(405, "METHOD_NOT_ALLOWED", "Use GET or an explicit POST action.");
  const found = find(read ? "GET" : "POST", url.pathname);
  if (!found) return failure(404, "NOT_FOUND", read ? "No such API route." : "No such action.");
  return execute(found.route, found.params, read ? url.searchParams : request);
}

export async function execute(route: Route, params: Record<string, string>, input: unknown) {
  // What akm read of a keyring or vault lives for one request.
  clearAdapterCaches();
  // Each call is counted by the route's name in the usage counts; the app's report of a page it opened is not a call.
  let ok = false;
  try {
    if (route.method === "POST") {
      const limit = route.limit === "document" ? DOCUMENT_LIMIT : DEFAULT_LIMIT;
      if (input instanceof Request) {
        input = await readBody(input, limit);
        if (input instanceof Response) return input;
      } else if (Buffer.byteLength(JSON.stringify(input)) > limit) {
        return failure(413, "BODY_TOO_LARGE", `Body exceeds ${limit} bytes.`);
      }
    }
    const data = await route.run(input as never, params);
    ok = true;
    const answer = route.literal ? literal(data) : success(data);
    // The page reads again what it shows after an action, but not after a POST that only reads or counts.
    if (route.method === "POST" && route.background) answer.headers.set("akm-changed", "no");
    return answer;
  } catch (error) {
    return failed(error);
  } finally {
    // Whatever was written, also by an action that failed half way, may be something the health checks look at.
    if (route.method === "POST" && !route.background) healthChecks.outdated();
    if (`/api/${route.name}` !== USAGE_PAGE_ROUTE) activity.recordUse(`${route.method} ${route.name}`, !ok);
    // The vectors of the rows this request's writes recorded, before the request ends (fail-open).
    await embedPendingWrites();
  }
}
