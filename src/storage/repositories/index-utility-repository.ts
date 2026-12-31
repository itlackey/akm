// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `index.db` utility-score + retrieval-count repository (MemRL signals).
 *
 * Owns the raw SQL for `utility_scores` and the retrieval-frequency counting
 * over `usage_events`. The utility formula itself lives in
 * `recomputeUtilityScores` (`indexer/indexer.ts`); this repo only reads/writes.
 */

import { heldAssetRef } from "../../core/asset/asset-ref";
import type { Database } from "../database";
import type { RetrievalCountOptions, UtilityScoreData, UtilityScoreRow } from "./index-entry-types";

/**
 * Get the utility score for an entry, or undefined if none exists.
 */
export function getUtilityScore(db: Database, entryId: number): UtilityScoreRow | undefined {
  const row = db
    .prepare(
      "SELECT entry_id, utility, show_count, search_count, select_rate, last_used_at, updated_at FROM utility_scores WHERE entry_id = ?",
    )
    .get(entryId) as
    | {
        entry_id: number;
        utility: number;
        show_count: number;
        search_count: number;
        select_rate: number;
        last_used_at: string | null;
        updated_at: string;
      }
    | undefined;
  if (!row) return undefined;
  return {
    entryId: row.entry_id,
    utility: row.utility,
    showCount: row.show_count,
    searchCount: row.search_count,
    selectRate: row.select_rate,
    lastUsedAt: row.last_used_at ?? undefined,
    updatedAt: row.updated_at,
  };
}

/** What the index knows of the use of each of `itemRefs` that has a utility score, by item ref. */
export function getUtilityByItemRef(
  db: Database,
  itemRefs: readonly string[],
): Map<string, Pick<UtilityScoreRow, "utility" | "lastUsedAt">> {
  const rows = db
    .prepare(
      `SELECT e.item_ref, u.utility, u.last_used_at FROM entries e JOIN utility_scores u ON u.entry_id = e.id
       WHERE e.item_ref IN (SELECT value FROM json_each(?))`,
    )
    .all(JSON.stringify(itemRefs)) as Array<{ item_ref: string; utility: number; last_used_at: string | null }>;
  return new Map(
    rows.map((row) => [row.item_ref, { utility: row.utility, lastUsedAt: row.last_used_at ?? undefined }]),
  );
}

/**
 * Insert or update a utility score for an entry.
 */
export function upsertUtilityScore(db: Database, entryId: number, data: UtilityScoreData): boolean {
  // Pre-flight FK guard (mirrors `upsertEmbedding`): when an entry is
  // deleted between when its id is aggregated from usage_events and when
  // this INSERT runs, the FK constraint fails and rolls back the entire
  // finalize transaction. A cheap SELECT here turns the race into a
  // clean skip. Returns false when the entry no longer exists.
  const exists = db.prepare("SELECT 1 FROM entries WHERE id = ?").get(entryId);
  if (!exists) return false;

  db.prepare(`
    INSERT INTO utility_scores (entry_id, utility, show_count, search_count, select_rate, last_used_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
    ON CONFLICT(entry_id) DO UPDATE SET
      utility = excluded.utility,
      show_count = excluded.show_count,
      search_count = excluded.search_count,
      select_rate = excluded.select_rate,
      last_used_at = excluded.last_used_at,
      updated_at = datetime('now')
  `).run(entryId, data.utility, data.showCount, data.searchCount, data.selectRate, data.lastUsedAt ?? null);
  return true;
}

/**
 * Reduce a stored ref to its bare form, dropping any `origin//` / `bundle//`
 * prefix, matching the counting SQL's `substr` after the first `//`.
 */
function bareRef(ref: string): string {
  const boundary = ref.indexOf("//");
  return boundary >= 0 ? ref.slice(boundary + 2) : ref;
}

/**
 * Count retrieval events for the given entry refs.
 *
 * Counts `search`, `show`, and `curate` usage events. Returns a
 * Map<inputRef, count> keyed by the *input* ref strings (only those with at
 * least one matching event appear). Used by the improve loop's
 * proactive-maintenance selector to rank zero-feedback assets by retrieval
 * frequency.
 *
 * Source-scoped callers require either an event linked to an entry in the
 * selected stash root or a detached ref qualified with the selected source
 * name.
 *
 * `curate` events are included: their per-item rows are written with
 * entry_ref populated (see logCurateEvent), so curation is a real retrieval
 * signal here. Summary-only rows with a NULL entry_ref contribute nothing.
 *
 * Machine/eval/unattributed/extension events are excluded: this count feeds
 * salience and ranking, so only explicitly attributed `user` traffic counts.
 */
export function getRetrievalCounts(
  indexDb: Database,
  stateDb: Database,
  refs: string[],
  options: RetrievalCountOptions = {},
): Map<string, number> {
  if (refs.length === 0) return new Map();

  const inputsByBare = new Map<string, string[]>();
  for (const ref of refs) {
    const bare = bareRef(ref.trim());
    const inputs = inputsByBare.get(bare);
    if (inputs) inputs.push(ref);
    else inputsByBare.set(bare, [ref]);
  }

  // Usage is in state.db and entries are in index.db, so which events belong to the source is worked out here.
  const { sourceName } = options;
  const inSource =
    sourceName &&
    new Set(
      indexDb
        .prepare<{ id: number }>("SELECT id FROM entries WHERE bundle_id = ?")
        .all(sourceName)
        .map(({ id }) => id),
    );
  const used = stateDb
    .prepare<{ entry_ref: string; entry_id: number | null; uses: number }>(
      `SELECT entry_ref, entry_id, COUNT(*) AS uses
         FROM usage_events
        WHERE event_type IN ('search','show','curate')
          AND instr(entry_ref, '//') > 0
          AND source = 'user'
        GROUP BY entry_ref, entry_id`,
    )
    .all();

  const result = new Map<string, number>();
  for (const { entry_ref, entry_id, uses } of used) {
    const bare = bareRef(entry_ref);
    const inputs = inputsByBare.get(bare);
    if (!inputs) continue;
    if (inSource && !(entry_id === null ? entry_ref === heldAssetRef(sourceName, bare) : inSource.has(entry_id)))
      continue;
    for (const input of inputs) result.set(input, (result.get(input) ?? 0) + uses);
  }
  return result;
}

/** One indexed entry with its utility score, or `undefined` scores when it has none. */
export interface UtilityWithRef {
  /** Durable `bundle//conceptId` (`entries.item_ref`). */
  ref: string;
  score?: Pick<UtilityScoreRow, "utility" | "showCount" | "searchCount" | "selectRate" | "lastUsedAt">;
}

/**
 * Every indexed entry with its `utility_scores` row (when it has one), for
 * `akm metrics`. `utility_scores` is keyed by the unstable `entry_id`, so the
 * join to `entries` is what yields a durable ref.
 */
export function listUtilityWithRefs(db: Database): UtilityWithRef[] {
  const rows = db
    .prepare(
      `SELECT e.item_ref AS ref, u.utility, u.show_count, u.search_count, u.select_rate, u.last_used_at
       FROM entries e LEFT JOIN utility_scores u ON u.entry_id = e.id
       ORDER BY e.item_ref`,
    )
    .all() as Array<{
    ref: string;
    utility: number | null;
    show_count: number | null;
    search_count: number | null;
    select_rate: number | null;
    last_used_at: string | null;
  }>;
  return rows.map((row) =>
    row.utility === null
      ? { ref: row.ref }
      : {
          ref: row.ref,
          score: {
            utility: row.utility,
            showCount: row.show_count ?? 0,
            searchCount: row.search_count ?? 0,
            selectRate: row.select_rate ?? 0,
            lastUsedAt: row.last_used_at ?? undefined,
          },
        },
  );
}
