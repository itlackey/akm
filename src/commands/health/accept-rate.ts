// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Per-proposal-source accept-rate metrics, part of `akm health --report`.
 *
 * Provides the core self-measurement metric for recursive self-improvement:
 * if reflect proposals are accepted at 20% and distill proposals at 60%,
 * that guides resource allocation to higher-ROI generators.
 *
 * Counted in SQL: the accepted/rejected archive keeps every proposal's full
 * text, and a count needs none of it.
 */

import { stateBundleId } from "../../core/bundle-at-dir";
import { resolveStashDir } from "../../core/common";
import { isProceduralRejection } from "../../proposals/proposal-types";
import type { Database } from "../../storage/database";
import { countProposalDecisions } from "../../storage/repositories/proposal-decision-counts";
import { type ProposalsContext, withProposalsDb } from "../proposal/repository";

export interface AcceptRateEntry {
  /** Proposal source (one of PROPOSAL_SOURCES or a custom value). */
  source: string;
  /** Total proposals seen (accepted + rejected + pending). */
  total: number;
  /** Proposals accepted. */
  accepted: number;
  /** Proposals rejected. */
  rejected: number;
  /** Proposals still pending (not yet decided). */
  pending: number;
  /** Accept rate as a fraction [0, 1]. null when total decided = 0. */
  acceptRate: number | null;
}

/**
 * Compute accept-rate-per-source metrics from the proposal store. Defaults to
 * the configured default stash when `stashDir` is omitted (same resolution
 * `akm health` already uses for the rest of its report). A caller that passes
 * holds a connection (`ctx.db`) reads through it, so state.db is not opened
 * for writing (`akm metrics`).
 */
export function computeAcceptRateBySource(stashDir?: string, ctx?: ProposalsContext): AcceptRateEntry[] {
  const stash = stashDir ?? resolveStashDir();
  const bySource = new Map<string, { accepted: number; rejected: number; pending: number }>();

  const read = (db: Database) => countProposalDecisions(db, stateBundleId(stash));
  for (const decision of ctx?.db ? read(ctx.db) : withProposalsDb(ctx, read)) {
    // A stale-target auto-reject (STALE, R20) is procedural, not a
    // judgement on the content — counting it would understate the
    // source's real accept rate for content the drain will re-propose.
    if (decision.status === "rejected" && isProceduralRejection(decision)) continue;
    const src = decision.source || "(unknown)";
    const entry = bySource.get(src) ?? { accepted: 0, rejected: 0, pending: 0 };
    entry[decision.status] += decision.count;
    bySource.set(src, entry);
  }

  return Array.from(bySource.entries())
    .map(([source, counts]) => {
      const decided = counts.accepted + counts.rejected;
      return {
        source,
        total: decided + counts.pending,
        accepted: counts.accepted,
        rejected: counts.rejected,
        pending: counts.pending,
        acceptRate: decided > 0 ? counts.accepted / decided : null,
      } satisfies AcceptRateEntry;
    })
    .sort((a, b) => b.total - a.total); // Most active source first
}
