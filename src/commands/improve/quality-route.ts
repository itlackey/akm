// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { ProposalGateDecision } from "../../proposals/proposal-types";
import type { QualityJudgeResult } from "./stage";

/** How a generating stage routes a quality verdict: refuse the proposal, or mint it (for a person to review when `review` is set). */
export type QualityRoute =
  | { route: "reject"; verdict: QualityJudgeResult }
  | {
      route: "mint";
      /** The judge gave no verdict (error, timeout or unparseable reply). */
      judgeFailed: boolean;
      /** The judge scored the proposal inside its review band. */
      judgeUncertain: boolean;
      /** The hand-off to a person, without the judge's `judgeReason`: each stage adds its own. */
      review?: Pick<ProposalGateDecision, "reason" | "gate"> & { scores?: Record<string, number> };
    };

/**
 * Route a quality verdict (`undefined`: no judge ran). A verdict that is neither a pass nor marked for review is
 * refused; one marked for review, and a proposal nobody judged because no judge is configured, go to a person.
 */
export function routeQualityVerdict(verdict: QualityJudgeResult | undefined, skippedNoJudge: boolean): QualityRoute {
  if (verdict && !verdict.pass && !verdict.reviewNeeded) return { route: "reject", verdict };
  const needsReview = verdict?.reviewNeeded === true;
  const judgeFailed = needsReview && verdict.score === -1;
  const judgeUncertain = needsReview && !judgeFailed;
  const reasons = [
    ...(skippedNoJudge ? ["no-judge-configured"] : []),
    ...(judgeFailed ? ["judge-error"] : []),
    ...(judgeUncertain ? ["judge-uncertain"] : []),
  ];
  if (reasons.length === 0) return { route: "mint", judgeFailed, judgeUncertain };
  return {
    route: "mint",
    judgeFailed,
    judgeUncertain,
    review: {
      reason: reasons.join("+"),
      // The quality gate's hand-off to a person: the triage drain leaves it alone.
      gate: needsReview ? "quality-gate" : "reflect",
      ...(needsReview && verdict.criteria ? { scores: verdict.criteria } : {}),
    },
  };
}
