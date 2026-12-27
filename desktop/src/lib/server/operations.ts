// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { hostTools } from "./features/software.js";
import { execute } from "./http.js";
import { type Route, routes } from "./routes.js";

export const apiVersion = 1;

// Use the same operation names and parameters as the Web UI. Only authenticated owner
// operations are registered here. Login, cookies and framing belong to the HTTP server.
function operation(route: Route) {
  const path = `/api/${route.name}`;
  const kind = route.method === "GET" || route.background ? "read" : "write";
  const keys = Object.keys(route.path.exec(path)?.groups ?? {});
  async function run(params: Record<string, unknown>, { signal }: { signal?: AbortSignal } = {}) {
    signal?.throwIfAborted();
    if (!params || typeof params !== "object" || Array.isArray(params))
      return { ok: false, status: 400, code: "INVALID_JSON_ARGUMENT", error: "The request must be an object." };
    const input = { ...params };
    const values: Record<string, string> = {};
    for (const key of keys) {
      const value = input[key];
      if (typeof value !== "string" || !value)
        return { ok: false, status: 400, code: "INVALID_ARGUMENT", error: `The request needs a value for ${key}.` };
      values[key] = value;
      delete input[key];
    }
    const body = route.method === "GET" ? new URLSearchParams(input as Record<string, string>) : input;
    const response = await execute(route, values, body);
    if (path === "/api/desktop/software" && route.method === "POST") await hostTools.pending;
    if (response.status >= 500)
      return { ok: false, status: response.status, code: "INTERNAL_ERROR", error: "AKM Desktop could not do this." };
    const result = await response.json();
    return response.ok ? result : { ...result, status: response.status };
  }
  return { kind, path, method: route.method, run };
}

export const operations = Object.fromEntries(
  routes.map((route) => {
    const name =
      route.method.toLowerCase() +
      route.name
        .split(/[/:-]+/)
        .map((part) => part[0]!.toUpperCase() + part.slice(1))
        .join("");
    return [name, operation(route)];
  }),
);
if (Object.keys(operations).length !== routes.length) throw new Error("Duplicate AKM Web operation name");
