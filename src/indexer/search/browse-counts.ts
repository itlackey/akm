// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** How many assets a browse lists in each bundle, over the whole index. */

import type { Database } from "../../storage/database";
import { type EntryHead, listEntryHeads } from "../../storage/repositories/index-listing-repository";
import { type ScopeFilters, scopeMatchesFilters } from "../passes/metadata";
import { applyEntryFilters, deduplicateByPath, hasIndexedProvenance } from "./db-search";
import { findSourceForRow, type SearchSource } from "./search-source";

export interface BrowseCount {
  count: number;
  byType: Record<string, number>;
}

/**
 * For each source, how many assets a browse lists in it (`total`: the browse defaults, so no proposed or historical
 * entry and none of `excludeTypes`) and how many of those satisfy `filters` (`eligible`). Counts the whole index,
 * not a result page, through the same source narrowing, belief and scope matching the browse path applies.
 */
export function countBrowseEntries(
  db: Database,
  sources: SearchSource[],
  filters: ScopeFilters | undefined,
  excludeTypes: readonly string[],
  includeProposed = false,
): Array<{ total: BrowseCount; eligible: BrowseCount }> {
  const all = deduplicateByPath(
    listEntryHeads(db, { excludeTypes, frontmatter: filters !== undefined }).filter(hasIndexedProvenance),
  );
  const tally = (items: Array<{ entry: EntryHead }>): BrowseCount => {
    const byType: Record<string, number> = {};
    for (const { entry } of items) byType[entry.type] = (byType[entry.type] ?? 0) + 1;
    return { count: items.length, byType };
  };
  const listed = new Map(sources.map((source) => [source, [] as typeof all]));
  for (const item of applyEntryFilters(all, {
    db,
    sources,
    restrictToSources: true,
    includeProposed,
    beliefFilter: "current",
  }))
    listed.get(findSourceForRow(item, sources) as SearchSource)?.push(item);
  return sources.map((source) => {
    const total = listed.get(source) ?? [];
    const eligible = filters ? total.filter((item) => scopeMatchesFilters(item.entry, filters)) : total;
    return { total: tally(total), eligible: tally(eligible) };
  });
}
