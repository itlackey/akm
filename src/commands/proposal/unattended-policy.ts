// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * When a proposal may be applied without a person deciding it, for the two
 * paths that do so: the triage drain and bulk accept.
 *
 * The drain decides each pending proposal by one ordered rule (`classifyForDrain`):
 *   - a retire proposal is accepted only when the pair pass staged it on this exact content with no
 *     continuity risk; any other retire proposal waits for a person;
 *   - a proposal another gate rejected or handed to a person is left as it is, and so is a row from before
 *     proposals carried their changes;
 *   - an empty diff is rejected;
 *   - a proposal planned by the proactive lane (no feedback behind it) is never accepted, whatever a judge
 *     or an earlier drain staged: a person decides;
 *   - a proposal whose quality judge passed on this exact content (a `staged` decision carrying its content
 *     hash) is accepted; a judgment accept the drain itself staged carries only a promotion;
 *   - everything else needs a judge.
 * The judgment tier may accept only a promotion (`judgmentMayAccept`): judged over every kind it accepted
 * unsafe retirements, applied exact fixes unreviewed and changed notes no one had touched.
 *
 * Bulk accept is deliberately narrower: a person names the generator, so it applies one rule, the
 * continuity-risk exclusion (`bulkAcceptHold`), and no staging, hash or proactive rule. The drain runs
 * with nobody looking and therefore needs every rule above.
 */

import { parseFrontmatter } from "../../core/asset/frontmatter";
import {
  PAIR_PASS_GATE,
  type Proposal,
  type ProposalDecider,
  proposalChangeKind,
  proposalContent,
} from "../../proposals/proposal-types";
import { proposalContentHash } from "./repository";

/** The gate label on every decision the drain records. */
export const DRAIN_GATE = "triage" satisfies ProposalDecider;

export type DrainDeferReason = "needs-judgment" | "proactive-needs-review";

/** What the drain does with one pending proposal. `leave` keeps it pending and unrecorded. */
export type DrainVerdict =
  | { kind: "accept"; reason: string }
  | { kind: "reject"; reason: "empty-diff" }
  | { kind: "defer"; reason: DrainDeferReason }
  | { kind: "leave" };

const LEAVE: DrainVerdict = { kind: "leave" };
const NEEDS_JUDGMENT: DrainVerdict = { kind: "defer", reason: "needs-judgment" };

/** An empty diff: no non-blank body line outside the frontmatter. */
export function isEmptyDiff(proposal: Proposal): boolean {
  return !parseFrontmatter(proposalContent(proposal))
    .content.split("\n")
    .some((line) => line.trim().length > 0);
}

/** The retirement continuity check flagged this proposal: a person accepts it by id or not at all. */
function carriesContinuityRisk(proposal: Proposal): boolean {
  return Boolean(proposal.retirement?.continuityRisk);
}

/** Only a promotion may be accepted on a judge's word. */
export function judgmentMayAccept(proposal: Proposal): boolean {
  return proposalChangeKind(proposal) === "promotion";
}

/** Whether bulk accept must skip this proposal, and why. Bulk reject has no such hold. */
export function bulkAcceptHold(proposal: Proposal): "continuity-risk" | undefined {
  return carriesContinuityRisk(proposal) ? "continuity-risk" : undefined;
}

/** The drain's decision for one pending proposal. */
export function classifyForDrain(proposal: Proposal): DrainVerdict {
  const decision = proposal.gateDecision;
  if (proposalChangeKind(proposal) === "retire") {
    const stagedByPairPass =
      decision?.outcome === "staged" &&
      decision.gate === PAIR_PASS_GATE &&
      decision.contentHash === proposalContentHash(proposal) &&
      !carriesContinuityRisk(proposal);
    return stagedByPairPass ? { kind: "accept", reason: decision.reason } : LEAVE;
  }
  // Another gate's rejection stands, and another gate's deferral is a generating stage's hand-off to a person.
  if (
    (decision?.outcome === "auto-rejected" || decision?.outcome === "deferred") &&
    !decision.gate?.startsWith(DRAIN_GATE)
  ) {
    return LEAVE;
  }
  if (proposal.changes.length === 0) return LEAVE;
  if (isEmptyDiff(proposal)) return { kind: "reject", reason: "empty-diff" };
  if (proposal.eligibilitySource === "proactive") return { kind: "defer", reason: "proactive-needs-review" };
  if (decision?.outcome === "staged" && decision.contentHash === proposalContentHash(proposal)) {
    if (decision.gate === DRAIN_GATE && !judgmentMayAccept(proposal)) return NEEDS_JUDGMENT;
    return { kind: "accept", reason: decision.gate === "quality-gate" ? "judge-passed" : "judgment-accept" };
  }
  return NEEDS_JUDGMENT;
}
