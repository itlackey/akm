// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Pure browser code. The package provides the metadata from the same routes as the server.
/** @param {Record<string, { method: string; path: string }>} catalog */
export function createResolver(catalog) {
  const routes = Object.entries(catalog).map(([name, route]) => ({
    name,
    method: route.method,
    parts: route.path.split("/"),
  }));
  /**
   * @param {string} target
   * @param {{ method: string; body?: string }} init
   */
  return function resolveOperation(target, { method, body }) {
    const [path, ...query] = target.split("?");
    const parts = path.split("/");
    const route = routes.find(
      (r) =>
        r.method === method &&
        r.parts.length === parts.length &&
        r.parts.every((part, i) => (part.startsWith(":") ? !!parts[i] : part === parts[i])),
    );
    if (!route) throw new Error("Unknown AKM Web operation.");
    const params =
      method === "GET" ? Object.fromEntries(new URLSearchParams(query.join("?"))) : JSON.parse(body ?? "{}");
    if (!params || typeof params !== "object" || Array.isArray(params)) throw new Error("Expected an object.");
    // The matched path owns its parameters even if the caller also supplied them in the query or body.
    route.parts.forEach((part, i) => {
      if (part.startsWith(":")) params[part.slice(1)] = decodeURIComponent(parts[i]);
    });
    return { name: route.name, params };
  };
}
