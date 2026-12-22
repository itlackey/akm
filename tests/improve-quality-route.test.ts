import { describe, expect, test } from "bun:test";
import { routeQualityVerdict } from "../src/commands/improve/quality-route";
import type { QualityJudgeResult } from "../src/commands/improve/stage";

const criteria = { need: 2, quality: 5 };
const pass: QualityJudgeResult = { pass: true, score: 5, reason: "fine" };
const bad: QualityJudgeResult = { pass: false, score: 1, reason: "wrong" };
const uncertain: QualityJudgeResult = { pass: false, score: 3.6, reason: "borderline", reviewNeeded: true, criteria };
const noVerdict: QualityJudgeResult = { pass: false, score: -1, reason: "judge timeout", reviewNeeded: true };

describe("routeQualityVerdict", () => {
  test("refuses a verdict that is neither a pass nor marked for review", () => {
    expect(routeQualityVerdict(bad, false)).toEqual({ route: "reject", verdict: bad });
  });

  test("mints a pass, or an unjudged proposal when a judge was expected", () => {
    expect(routeQualityVerdict(pass, false)).toEqual({ route: "mint", judgeFailed: false, judgeUncertain: false });
    expect(routeQualityVerdict(undefined, false)).toEqual({ route: "mint", judgeFailed: false, judgeUncertain: false });
  });

  test("hands a proposal nobody judged to a person under the reflect gate", () => {
    expect(routeQualityVerdict(undefined, true)).toEqual({
      route: "mint",
      judgeFailed: false,
      judgeUncertain: false,
      review: { reason: "no-judge-configured", gate: "reflect" },
    });
  });

  test("hands an uncertain verdict to a person with its scores, and no verdict as a judge error", () => {
    expect(routeQualityVerdict(uncertain, false)).toEqual({
      route: "mint",
      judgeFailed: false,
      judgeUncertain: true,
      review: { reason: "judge-uncertain", gate: "quality-gate", scores: criteria },
    });
    expect(routeQualityVerdict(noVerdict, true)).toEqual({
      route: "mint",
      judgeFailed: true,
      judgeUncertain: false,
      review: { reason: "no-judge-configured+judge-error", gate: "quality-gate" },
    });
  });
});
