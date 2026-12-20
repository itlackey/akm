// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { api, assetSource, type GetResult, title } from "./client";
import type { Asset } from "./types";

type SearchResponse = GetResult<"/search">;
export type SearchHit = Extract<SearchResponse["hits"][number], { ref: string }>;
export type SearchResult = Omit<SearchResponse, "hits"> & { hits: SearchHit[] };

export function localSearchResults(result: SearchResponse): SearchResult {
  return { ...result, hits: result.hits.filter((hit) => "ref" in hit) };
}
export type AssetRead = GetResult<"/asset">;
export type Improvement = Extract<GetResult<"/asset/improve">, { available: true }>;

export function documentTitle(asset?: Partial<Asset>): string {
  const source = assetSource(asset);
  const front = source.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/)?.[1];
  const metadataTitle = front
    ?.match(/^title:\s*(.+)$/m)?.[1]
    ?.trim()
    .replace(/^(['"])(.*)\1$/, "$2");
  return (
    metadataTitle ||
    source
      .replace(/^---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/, "")
      .match(/^#\s+(.+)$/m)?.[1]
      ?.trim() ||
    title(asset)
  );
}
export function resultContext(query: URLSearchParams): URLSearchParams {
  const returned = query.get("returnTo");
  const params =
    returned && /^\/library\/search(?:\?|$)/.test(returned)
      ? new URLSearchParams(returned.split("?")[1] ?? "")
      : new URLSearchParams(query);
  for (const key of ["ref", "section", "history", "revision", "returnTo", "compare", "saved"]) params.delete(key);
  return params;
}
export function searchHref(params: URLSearchParams, ref?: string): string {
  const next = new URLSearchParams(params);
  if (ref) next.set("ref", ref);
  else next.delete("ref");
  return `/library/search${next.size ? `?${next}` : ""}`;
}
export function typedLinks(value: unknown): Array<{ direction: string; kind: string; refs: string[]; total: number }> {
  const rows: Array<{ direction: string; kind: string; refs: string[]; total: number }> = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return rows;
  for (const [direction, kinds] of Object.entries(value)) {
    if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) continue;
    for (const [kind, info] of Object.entries(kinds)) {
      if (!info || typeof info !== "object" || Array.isArray(info)) continue;
      const refs =
        "refs" in info && Array.isArray(info.refs) ? info.refs.filter((r): r is string => typeof r === "string") : [];
      rows.push({
        direction,
        kind,
        refs,
        total: "total" in info && typeof info.total === "number" ? info.total : refs.length,
      });
    }
  }
  return rows;
}
export function libraryRead<Path extends keyof import("./client").GetResponses>(
  path: Path,
  params: Record<string, string>,
  signal?: AbortSignal,
) {
  return api(path, params, undefined, signal);
}
