// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { ApiError, assetSource, request, sessionEnded, title } from "./client";
import type { FileActions } from "./library-files-model";
import type { Asset, AssetDetail, AssetSummary, Json } from "./types";
export interface SearchHit extends AssetSummary {
  score?: number;
  tags?: string[];
}
export interface SearchResult {
  hits: SearchHit[];
  warnings?: string[];
  tip?: string;
  searchMode?: string;
  timing?: { totalMs: number };
}
export interface AssetRead extends Omit<AssetDetail, "feedback"> {
  location?: { bundle: string; path: string; parent: string } | null;
  /** What akm accepts doing to the asset's file; null when it has none in a bundle. */
  actions?: FileActions | null;
  /** Where the body starts in the text the asset is read from. */
  bodyStart?: number;
  headings?: Array<{ text: string; slug: string; line: number; level?: number }>;
  feedback?: {
    counts: { positive?: number; negative?: number };
    history: Array<{ at: string; signal: string; source: string; reason?: string; tags?: string[] }>;
  };
}
export interface Improvement {
  proposals: Array<{ id: string; source: string; status: string; outcome: string; decidedAt?: string | null }>;
  usageByWeek: Array<{ week: string; hits: number; positive: number; negative: number }>;
}
export function documentTitle(asset?: Asset): string {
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
export function typedLinks(
  value: Json | undefined,
): Array<{ direction: string; kind: string; refs: string[]; total: number }> {
  const rows: Array<{ direction: string; kind: string; refs: string[]; total: number }> = [];
  if (!value || typeof value !== "object" || Array.isArray(value)) return rows;
  for (const [direction, kinds] of Object.entries(value)) {
    if (!kinds || typeof kinds !== "object" || Array.isArray(kinds)) continue;
    for (const [kind, info] of Object.entries(kinds)) {
      if (!info || typeof info !== "object" || Array.isArray(info)) continue;
      const refs = Array.isArray(info.refs) ? info.refs.filter((r): r is string => typeof r === "string") : [];
      rows.push({ direction, kind, refs, total: typeof info.total === "number" ? info.total : refs.length });
    }
  }
  return rows;
}
export async function libraryRead<T>(path: string, params: Record<string, string>, signal?: AbortSignal): Promise<T> {
  const query = new URLSearchParams(Object.entries(params).filter(([, value]) => value !== ""));
  const response = await request(`/api${path}?${query}`, { signal });
  const envelope = await response.json();
  if (!response.ok) {
    sessionEnded(response.status);
    throw new ApiError(envelope.error ?? "Could not read AKM data.", envelope.code ?? "", response.status);
  }
  return (envelope.ok === true && Object.hasOwn(envelope, "data") ? envelope.data : envelope) as T;
}
