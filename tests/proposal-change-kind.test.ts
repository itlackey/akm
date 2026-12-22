import { describe, expect, test } from "bun:test";
import { type Proposal, proposalChangeKind } from "../src/proposals/proposal-types";

function proposal(fields: Partial<Proposal> & { op?: "create" | "update" | "delete" }): Proposal {
  const { op = "update", ...rest } = fields;
  return {
    source: "reflect",
    changes: [{ ref: "memories/a", op, content: "x" }],
    ...rest,
  } as Proposal;
}

describe("proposalChangeKind", () => {
  test("names each kind from what the row stores", () => {
    expect(proposalChangeKind(proposal({ op: "delete" }))).toBe("retire");
    expect(proposalChangeKind(proposal({ source: "consolidate", promotionSource: "memories/m" }))).toBe("promotion");
    expect(proposalChangeKind(proposal({ feedback: { reason: "wrong", source: "https://x" } }))).toBe("feedback-fix");
    expect(proposalChangeKind(proposal({}))).toBe("write");
  });

  test("checks retire, then promotion, then feedback fix", () => {
    const both = { source: "consolidate", promotionSource: "memories/m", feedback: { reason: "r", source: "s" } };
    expect(proposalChangeKind(proposal({ ...both, op: "delete" }))).toBe("retire");
    expect(proposalChangeKind(proposal(both))).toBe("promotion");
  });

  test("a consolidate proposal without a promotion source is a plain write", () => {
    expect(proposalChangeKind(proposal({ source: "consolidate" }))).toBe("write");
  });
});
