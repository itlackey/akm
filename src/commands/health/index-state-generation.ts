// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Database } from "../../storage/database";
import { itemRefLookup } from "../../storage/repositories/index-entries-repository";
import { iterateLinkedUsageEvents } from "../../storage/repositories/usage-events-repository";
import { readHealthIndex } from "./read-index";
import type { HealthCheckResult } from "./types";

/**
 * Detect the durable signature of an interrupted cross-database update.
 *
 * `usage_events.entry_ref` is the stable identity while `entry_id` names the
 * current, regenerable index row. A linked event whose id is absent or resolves
 * to a different ref means index.db and state.db describe adjacent generations.
 * Legacy/bare refs and deliberately detached rows are excluded. The scan is
 * streaming and keeps only a bounded evidence sample so health cannot mirror
 * either database into the JS heap.
 *
 * Best-effort by design: an absent/unreadable/incompatible index has its own
 * diagnostics and must not make the state health path throw.
 */
export function collectIndexStateGenerationAdvisory(stateDb: Database): HealthCheckResult | undefined {
  const read = readHealthIndex((indexDb): HealthCheckResult | undefined => {
    const itemRefOf = itemRefLookup(indexDb);
    const rows = iterateLinkedUsageEvents(stateDb);
    let mismatches = 0;
    const sample: Array<{ entryId: number; entryRef: string; indexedRef: string | null }> = [];
    for (const row of rows) {
      const indexedRef = itemRefOf(row.entry_id) ?? null;
      if (indexedRef === row.entry_ref) continue;
      mismatches += 1;
      if (sample.length < 5) sample.push({ entryId: row.entry_id, entryRef: row.entry_ref, indexedRef });
    }
    if (mismatches === 0)
      return {
        name: "index-state-generation",
        kind: "deterministic",
        status: "pass",
        confidence: "high",
        message: "The usage links in state.db match the index.",
      };
    return {
      name: "index-state-generation",
      kind: "deterministic",
      status: "warn",
      confidence: "high",
      message:
        `${mismatches} durable usage link(s) disagree with the current searchable index generation. ` +
        "Stop concurrent writers and run 'akm index --full' to relink state to the current index.",
      evidence: { mismatches, sample },
    };
  });
  return "value" in read ? read.value : undefined;
}
