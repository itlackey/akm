// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { compareCodePoints } from "../../core/common";
import type { Database } from "../database";
import { getEntryRefs } from "./index-entries-repository";
import type { CandidateFilter, DbVecResult } from "./index-entry-types";
import { type FtsCandidate, searchFts } from "./index-fts-repository";
import { searchVec } from "./index-vec-repository";

export interface SearchCandidatesInput {
  query: string;
  /** How many candidates each list holds. */
  depth: number;
  /** Narrows the keyword search to one type; otherwise `excludeTypes` are left out of it. */
  typeFilter?: string;
  excludeTypes: readonly string[];
  /** Keeps only the entries the caller's filters accept (type included); applied to both lists before `depth` is taken. */
  eligible: CandidateFilter;
  /**
   * The query's embedding, already requested by the caller so it is in flight
   * while the keyword search runs. Absent: keyword candidates only.
   */
  queryVector?: Promise<ArrayLike<number>>;
}

export interface SearchCandidates {
  /** Keyword candidates, best first. */
  lexical: FtsCandidate[];
  /** Vector candidates, nearest first; `null` when there were none to look for or the vector side failed. */
  vector: FtsCandidate[] | null;
  /** Why `vector` is `null` although a `queryVector` was given. */
  vectorError?: unknown;
}

/**
 * The keyword and the vector candidates of a query, each list ranked by its own
 * measure; fusing and ranking them is the caller's. A failed `queryVector` (or a
 * failed scan) costs only the vector list, never the keyword one.
 */
export async function searchCandidates(db: Database, input: SearchCandidatesInput): Promise<SearchCandidates> {
  // Settle the request now: the keyword search below can throw, and a rejection
  // nobody awaits would be unhandled.
  const settled = input.queryVector?.then(
    (vector) => ({ vector }),
    (error: unknown) => ({ error }),
  );
  const lexical = searchFts(db, input.query, input.depth, input.typeFilter, input.excludeTypes, input.eligible);
  if (!settled) return { lexical, vector: null };
  const result = await settled;
  if ("error" in result) return { lexical, vector: null, vectorError: result.error };
  try {
    return { lexical, vector: withRefs(db, searchVec(db, result.vector, input.depth, undefined, input.eligible)) };
  } catch (error) {
    return { lexical, vector: null, vectorError: error };
  }
}

/** The neighbours with their refs, nearest first; equal distances are ordered by ref. */
function withRefs(db: Database, neighbors: readonly DbVecResult[]): FtsCandidate[] {
  const refs = getEntryRefs(
    db,
    neighbors.map((neighbor) => neighbor.id),
  );
  return neighbors
    .flatMap(({ id, distance }) => {
      const itemRef = refs.get(id);
      return itemRef === undefined ? [] : [{ id, itemRef, distance }];
    })
    .sort((a, b) => a.distance - b.distance || compareCodePoints(a.itemRef, b.itemRef))
    .map(({ id, itemRef }) => ({ id, itemRef }));
}
