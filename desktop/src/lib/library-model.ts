// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { api, apiPost, assetSource, type GetResult, title } from "./client";
import { shortDate } from "./format";
import { explain } from "./messages";
import { showToast } from "./state/toasts.svelte";
import type { Asset, FrontmatterRead } from "./types";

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
/** A date without a time is that day where the reader is, not midnight UTC. */
const localDay = (value: string) => (/^\d{4}-\d\d-\d\d$/.test(value) ? `${value}T00:00:00` : value);

/**
 * What a file's header says from its properties: the description as a sentence, the tags, and when it was last updated.
 * `rest` is what the header does not say. The title is the header's own, so it is in neither.
 */
export function headerFacts(properties: FrontmatterRead | null) {
  const entries = properties?.entries ?? [];
  const words = (key: string) => {
    const value = entries.find((entry) => entry.key === key)?.value;
    if (Array.isArray(value)) return value.join(", ");
    return typeof value === "string" || typeof value === "number" ? String(value) : "";
  };
  const updated = shortDate(localDay(words("updated")));
  const facts = {
    description: words("description"),
    tags: words("tags"),
    updated: updated === "Not recorded" ? "" : updated,
  };
  const said = new Map(Object.entries({ title: words("title"), ...facts }));
  return { ...facts, rest: entries.filter((entry) => !said.get(entry.key)) };
}

/** The search a page goes back to: its words and filters, without the asset, the view or the choice that was open. */
export function resultContext(query: URLSearchParams): URLSearchParams {
  const returned = query.get("returnTo");
  const params =
    returned && /^\/library\/search(?:\?|$)/.test(returned)
      ? new URLSearchParams(returned.split("?")[1] ?? "")
      : new URLSearchParams(query);
  for (const key of ["ref", "view", "show", "section", "history", "revision", "returnTo", "compare", "saved"])
    params.delete(key);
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
  return api(path, params, signal);
}
/** Says what was done to an asset, with Undo: akm keeps what it applied as an accepted change, and reverting that puts the asset back. */
export function undoable(
  done: string,
  undone: string,
  proposal: string | undefined,
  onUndone: () => void,
  detail = "",
) {
  showToast({
    title: done,
    ...(detail ? { kind: "warning", detail } : {}),
    ...(proposal
      ? {
          action: {
            label: "Undo",
            run: async () => {
              try {
                await apiPost(`/proposals/${encodeURIComponent(proposal)}/revert`, {});
                showToast({ title: undone });
                onUndone();
              } catch (cause) {
                showToast({ kind: "error", title: "That could not be undone", detail: explain(cause).message });
              }
            },
          },
        }
      : {}),
  });
}
