// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { Database } from "../database";

/** How many proposals of one source share a status and, for a rejection, its recorded reason. */
export interface ProposalDecisionCount {
  source: string;
  status: "pending" | "accepted" | "rejected";
  gateDecision?: { outcome: string; reason: string };
  review?: { reason: string };
  count: number;
}

/**
 * Pending, accepted and rejected proposals of one stash counted by source and status, without reading one: only a
 * rejection's reason is looked up. Pending first, then accepted, then rejected, each source by its oldest proposal.
 */
export function countProposalDecisions(db: Database, bundleId: string): ProposalDecisionCount[] {
  const rows = db
    .prepare(
      `SELECT source, status, rejection, COUNT(*) AS n
       FROM (SELECT rowid AS row, source, status, created_at,
                    CASE WHEN status = 'rejected' AND json_valid(metadata_json) THEN json_extract(
                      metadata_json, '$.gateDecision.outcome', '$.gateDecision.reason', '$.review.reason') END AS rejection
             FROM proposals WHERE bundle_id = ? AND status IN ('pending', 'accepted', 'rejected'))
       GROUP BY source, status, rejection
       ORDER BY status = 'pending' DESC, status, MIN(created_at), MIN(row)`,
    )
    .all(bundleId) as Array<{
    source: string;
    status: ProposalDecisionCount["status"];
    rejection: string | null;
    n: number;
  }>;
  return rows.map(({ source, status, rejection, n }) => {
    const [outcome, reason, reviewReason] = rejection ? (JSON.parse(rejection) as unknown[]) : [];
    return {
      source,
      status,
      count: n,
      ...(typeof outcome === "string" && typeof reason === "string" ? { gateDecision: { outcome, reason } } : {}),
      ...(typeof reviewReason === "string" ? { review: { reason: reviewReason } } : {}),
    };
  });
}
