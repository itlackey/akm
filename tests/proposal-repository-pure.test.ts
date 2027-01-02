// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { formatRetireDiff, formatUnifiedDiff } from "../src/commands/proposal/diff-format";
// Import directly from the relocated module (the proposals repository split
// out of `validators/proposals.ts`).
import {
  isAutomatedProposalSource,
  isValidProposalSource,
  PROPOSAL_SOURCES,
} from "../src/commands/proposal/repository";
import { validateProposal } from "../src/commands/proposal/validators/proposals";
import { isLegacyProposalRef } from "../src/proposals/legacy-records";
import { proposalWaitingSince } from "../src/proposals/proposal-types";
import {
  type ProposalRow,
  proposalToRowValues,
  proposalRowToProposal as readProposalRow,
} from "../src/storage/repositories/proposals-repository";

function proposalRowToProposal(row: ProposalRow) {
  return readProposalRow(row, () => () => undefined);
}

const historicalRow = {
  id: "historical",
  bundle_id: "stash",
  ref: "team//lessons/history",
  status: "pending",
  source: "reflect",
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  content: "historical body",
  frontmatter_json: null,
  metadata_json: "{}",
};

describe("proposal repository — pure helpers (post-split)", () => {
  test("isValidProposalSource accepts known sources and rejects typos", () => {
    for (const s of PROPOSAL_SOURCES) {
      expect(isValidProposalSource(s)).toBe(true);
    }
    expect(isValidProposalSource("reflct")).toBe(false);
    expect(isValidProposalSource("")).toBe(false);
  });

  test("isAutomatedProposalSource distinguishes automated from human sources", () => {
    expect(isAutomatedProposalSource("reflect")).toBe(true);
    expect(isAutomatedProposalSource("distill")).toBe(true);
    // Human-initiated sources are not automated.
    expect(isAutomatedProposalSource("propose")).toBe(false);
    expect(isAutomatedProposalSource("remember")).toBe(false);
    expect(isAutomatedProposalSource("import")).toBe(false);
  });

  test("formatUnifiedDiff returns empty string when sides are identical", () => {
    expect(formatUnifiedDiff("a\nb\n", "a\nb\n", "skills/x")).toBe("");
  });

  test("formatUnifiedDiff renders a familiar header + line markers", () => {
    const out = formatUnifiedDiff("one\ntwo", "one\nTWO", "skills/x");
    const lines = out.split("\n");
    expect(lines[0]).toBe("--- skills/x (existing)");
    expect(lines[1]).toBe("+++ skills/x (proposed)");
    expect(lines[2]).toBe("@@ 1,2 1,2 @@");
    // Unchanged line kept with a leading space; changed line shows -/+ pair.
    expect(out).toContain(" one");
    expect(out).toContain("-two");
    expect(out).toContain("+TWO");
  });

  test("formatRetireDiff renders only removals, under a header that says the file is archived (#997)", () => {
    const out = formatRetireDiff("stash//memories/old", "line one\nline two\n", "memories/new");
    expect(out.split("\n")).toEqual([
      "--- stash//memories/old (existing)",
      "+++ /dev/null (retired: archived; successor memories/new)",
      "@@ 1,2 0,0 @@",
      "-line one",
      "-line two",
    ]);
    // Nothing is added: the padding blank `+` line formatUnifiedDiff would render is exactly the bug.
    expect(out.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"))).toEqual([]);
    expect(formatUnifiedDiff("line one\nline two\n", "", "x")).toContain("\n+\n");
  });

  test("formatRetireDiff: no trailing newline, an empty file, no known successor, and a file already gone", () => {
    expect(formatRetireDiff("r", "only line", undefined).split("\n")).toEqual([
      "--- r (existing)",
      "+++ /dev/null (retired: archived)",
      "@@ 1,1 0,0 @@",
      "-only line",
    ]);
    expect(formatRetireDiff("r", "", "s").split("\n")).toEqual([
      "--- r (existing)",
      "+++ /dev/null (retired: archived; successor s)",
      "@@ 1,0 0,0 @@",
    ]);
    expect(formatRetireDiff("r", null, "s")).toBe("--- r (missing)\n+++ /dev/null (retired: archived; successor s)");
  });

  test("reviewHistory round-trips through the row; a malformed one is refused (#997)", () => {
    const base = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({
        changes: [{ ref: "team//lessons/history", op: "update" }],
        proposedTarget: { source: "team" },
      }),
    });
    const reviewHistory = [
      {
        review: { outcome: "rejected" as const, reason: "no", decidedAt: "2026-01-02T00:00:00.000Z" },
        gateDecision: { outcome: "auto-rejected" as const, reason: "expired", decidedAt: "2026-01-02T00:00:00.000Z" },
        reopenedAt: "2026-01-03T00:00:00.000Z",
        reopenReason: "second look",
      },
    ];
    const values = proposalToRowValues({ ...base, reviewHistory }, historicalRow.bundle_id);
    expect(proposalRowToProposal({ ...historicalRow, ...values }).reviewHistory).toEqual(reviewHistory);
    // Never written when absent, so a row that was never reopened is byte-identical to before.
    expect(proposalToRowValues(base, historicalRow.bundle_id).metadata_json).not.toContain("reviewHistory");

    const withHistory = (history: unknown) => ({
      ...historicalRow,
      metadata_json: JSON.stringify({
        changes: [{ ref: "team//lessons/history", op: "update" }],
        proposedTarget: { source: "team" },
        reviewHistory: history,
      }),
    });
    expect(() => proposalRowToProposal(withHistory("nope"))).toThrow(/reviewHistory/);
    expect(() => proposalRowToProposal(withHistory([{ reopenedAt: 5 }]))).toThrow(/reviewHistory/);
    expect(() => proposalRowToProposal(withHistory([{ reopenedAt: "t", review: { outcome: "rejected" } }]))).toThrow(
      /reviewHistory/,
    );
    expect(proposalRowToProposal(withHistory([])).reviewHistory).toEqual([]);
  });

  test("acceptedAt round-trips through the row codec, old-shape rows decode without it, a non-string is refused", () => {
    const envelope = {
      changes: [{ ref: "team//lessons/history", op: "update" }],
      proposedTarget: { source: "team" },
    };
    const oldRow = { ...historicalRow, status: "accepted", metadata_json: JSON.stringify(envelope) };
    const old = proposalRowToProposal(oldRow);
    expect(old.acceptedAt).toBeUndefined();
    expect(proposalToRowValues(old, historicalRow.bundle_id).metadata_json).not.toContain("acceptedAt");

    const acceptedAt = "2026-01-02T00:00:00.000Z";
    const accepted = { ...old, acceptedAt };
    const reverted = {
      ...accepted,
      status: "reverted" as const,
      review: { outcome: "rejected" as const, reason: "reverted", decidedAt: "2026-01-09T00:00:00.000Z" },
    };
    const values = proposalToRowValues(reverted, historicalRow.bundle_id);
    expect(proposalRowToProposal({ ...historicalRow, ...values }).acceptedAt).toBe(acceptedAt);

    const bad = { ...oldRow, metadata_json: JSON.stringify({ ...envelope, acceptedAt: 5 }) };
    expect(() => proposalRowToProposal(bad)).toThrow(/acceptedAt/);
  });

  test("review.decidedBy round-trips, old-shape reviews decode without it, a non-string is refused", () => {
    const envelope = { changes: [{ ref: "team//lessons/history", op: "update" }] };
    const review = { outcome: "accepted", decidedAt: "2026-01-02T00:00:00.000Z" };
    const row = (r: Record<string, unknown>) => ({
      ...historicalRow,
      status: "accepted",
      metadata_json: JSON.stringify({ ...envelope, review: r }),
    });
    expect(proposalRowToProposal(row(review)).review?.decidedBy).toBeUndefined();

    for (const decidedBy of ["triage", "human"] as const) {
      const decoded = proposalRowToProposal(row({ ...review, decidedBy }));
      expect(decoded.review?.decidedBy).toBe(decidedBy);
      const values = proposalToRowValues(decoded, historicalRow.bundle_id);
      expect(proposalRowToProposal({ ...historicalRow, ...values }).review?.decidedBy).toBe(decidedBy);
    }

    expect(() => proposalRowToProposal(row({ ...review, decidedBy: 5 }))).toThrow(/review/);
  });

  test("proposalWaitingSince counts from the last reopen, else from creation (#997)", () => {
    const created = "2026-01-01T00:00:00.000Z";
    expect(proposalWaitingSince({ createdAt: created })).toBe(created);
    expect(proposalWaitingSince({ createdAt: created, reviewHistory: [] })).toBe(created);
    expect(
      proposalWaitingSince({
        createdAt: created,
        reviewHistory: [
          { reopenedAt: "2026-02-01T00:00:00.000Z" },
          { reopenedAt: "2026-03-01T00:00:00.000Z", reopenReason: "again" },
        ],
      }),
    ).toBe("2026-03-01T00:00:00.000Z");
  });

  test("tolerates a row without the current proposal envelope (#859)", () => {
    // historicalRow has an entirely empty metadata_json — missing both
    // `changes` and `proposedTarget`. Per the #859 reopening, both are
    // envelope metadata absent from real archived rows (~89% and ~93%
    // respectively) and neither blocks decode on its own: an already-
    // decided proposal is counted/displayed, never re-applied.
    const proposal = proposalRowToProposal(historicalRow);
    expect(proposal.changes).toEqual([]);
    expect(proposal.proposedTarget).toBeUndefined();
  });

  test("tolerates a legacy row missing only `changes` (#858/#859)", () => {
    const proposal = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({ proposedTarget: { source: "team" } }),
    });
    expect(proposal.changes).toEqual([]);
  });

  test("tolerates a legacy row missing only `proposedTarget` (#859)", () => {
    const proposal = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({ changes: [{ ref: "team//lessons/history", op: "update" }] }),
    });
    expect(proposal.proposedTarget).toBeUndefined();
  });

  test("rejects malformed JSON and malformed present envelope fields", () => {
    expect(() => proposalRowToProposal({ ...historicalRow, metadata_json: "{" })).toThrow(/metadata_json/i);
    expect(() => proposalRowToProposal({ ...historicalRow, frontmatter_json: "[]" })).toThrow(/frontmatter_json/i);
    expect(() =>
      proposalRowToProposal({
        ...historicalRow,
        metadata_json: JSON.stringify({ changes: [{ ref: 1, op: "create" }] }),
      }),
    ).toThrow(/changes/i);
    expect(() =>
      proposalRowToProposal({
        ...historicalRow,
        metadata_json: JSON.stringify({
          changes: [{ ref: "team//lessons/history", op: "update" }],
          proposedTarget: { source: 42 },
        }),
      }),
    ).toThrow(/proposedTarget/i);
  });

  test("current proposal envelopes round-trip", () => {
    const proposal = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({
        changes: [{ ref: "team//lessons/history", op: "update" }],
        proposedTarget: { source: "team" },
      }),
    });
    expect(proposalToRowValues(proposal, historicalRow.bundle_id).metadata_json).toContain("proposedTarget");
  });

  // #859: field-by-field real-archive absence combinations (see the
  // reopening comment's evidence table — beforeHash, proposedTarget,
  // changes, eligibilitySource, backupContent, confidence, sourceRun all
  // absent on real rows at meaningful rates). Each combination below is a
  // terminal-status row (archived rows are never re-applied) and must decode
  // without throwing, with the absent fields simply omitted.
  const terminalRow = { ...historicalRow, status: "accepted" };

  test("tolerates a fully envelope-less terminal row (every optional field absent)", () => {
    const proposal = proposalRowToProposal({
      ...terminalRow,
      metadata_json: JSON.stringify({
        sourceRun: "reflect-1",
        review: { outcome: "accepted", decidedAt: "2026-01-01T00:00:00.000Z" },
      }),
    });
    expect(proposal.changes).toEqual([]);
    expect(proposal.proposedTarget).toBeUndefined();
    expect(proposal.beforeHash).toBeUndefined();
    expect(proposal.beforeHashNormalized).toBeUndefined();
    expect(proposal.eligibilitySource).toBeUndefined();
    expect(proposal.backupContent).toBeUndefined();
    expect(proposal.confidence).toBeUndefined();
    expect(proposal.sourceRun).toBe("reflect-1");
  });

  test("tolerates changes + proposedTarget + beforeHash all absent together, gateDecision present", () => {
    const proposal = proposalRowToProposal({
      ...terminalRow,
      metadata_json: JSON.stringify({
        sourceRun: "consolidate-1",
        review: { outcome: "accepted", decidedAt: "2026-01-01T00:00:00.000Z" },
        confidence: 0.92,
        gateDecision: {
          outcome: "auto-accepted",
          reason: "policy-accept",
          gate: "triage:personal-stash",
          decidedAt: "2026-01-01T00:00:00.000Z",
        },
      }),
    });
    expect(proposal.changes).toEqual([]);
    expect(proposal.proposedTarget).toBeUndefined();
    expect(proposal.beforeHash).toBeUndefined();
    expect(proposal.confidence).toBe(0.92);
    expect(proposal.gateDecision?.outcome).toBe("auto-accepted");
  });

  test("a fully-populated modern row round-trips every field", () => {
    const metadata = {
      sourceRun: "reflect-modern",
      changes: [{ ref: "team//lessons/history", op: "update" }],
      proposedTarget: { source: "team" },
      beforeHash: "a".repeat(64),
      beforeHashNormalized: "c".repeat(64),
      review: { outcome: "accepted", decidedAt: "2026-01-01T00:00:00.000Z" },
      confidence: 0.5,
      gateDecision: { outcome: "deferred", reason: "mid-band", decidedAt: "2026-01-01T00:00:00.000Z" },
      backupContent: "prior content",
      acceptedTarget: { bundle: "team", ref: "team//lessons/history", contentHash: "b".repeat(64) },
      eligibilitySource: "signal-delta",
    };
    const proposal = proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify(metadata) });
    expect(proposal.changes).toEqual([{ ref: "team//lessons/history", op: "update", content: "historical body" }]);
    expect(proposal.proposedTarget).toEqual({ source: "team" });
    expect(proposal.beforeHash).toBe(metadata.beforeHash);
    expect(proposal.beforeHashNormalized).toBe(metadata.beforeHashNormalized);
    expect(proposal.confidence).toBe(0.5);
    expect(proposal.gateDecision?.outcome).toBe("deferred");
    expect(proposal.backupContent).toBe("prior content");
    expect(proposal.acceptedTarget?.contentHash).toBe(metadata.acceptedTarget.contentHash);
    expect(proposal.eligibilitySource).toBe("signal-delta");
  });

  test("a genuinely corrupt row (present-but-malformed field) is still rejected, not tolerated", () => {
    // Wrong type for a present field is corruption, distinct from the
    // field being absent entirely — absence is tolerated, malformed
    // presence is not.
    expect(() =>
      proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify({ confidence: "high" }) }),
    ).toThrow(/confidence/i);
    expect(() =>
      proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify({ beforeHash: 12345 }) }),
    ).toThrow(/beforeHash/i);
    expect(() =>
      proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify({ eligibilitySource: 7 }) }),
    ).toThrow(/eligibilitySource/i);
  });

  // alpha.9: the consolidate pair pass's retire proposals.
  test.each([undefined, {}, { user: "alice", agent: "assistant", run: "batch", channel: "chat" }])(
    "retirement metadata round-trips judged scope %j without inventing a legacy scope",
    (judgedScope) => {
      const retirement = {
        ...(judgedScope !== undefined ? { judgedScope } : {}),
        retiredRef: "team//memories/old-note",
        successorRef: "team//memories/new-note",
        cosine: 0.94,
        judgeLabel: "duplicate" as const,
        judgeReason: "Same durable facts, B adds nothing.",
        retiredContentHash: "a".repeat(64),
        successorContentHash: "b".repeat(64),
        reason: "duplicate" as const,
      };
      const metadata = {
        changes: [{ ref: "team//memories/old-note", op: "delete" }],
        proposedTarget: { source: "team" },
        retirement,
        promotionSource: undefined,
      };
      const proposal = proposalRowToProposal({
        ...historicalRow,
        ref: "team//memories/old-note",
        content: "",
        metadata_json: JSON.stringify(metadata),
      });
      expect(proposal.changes).toEqual([{ ref: "team//memories/old-note", op: "delete" }]);
      expect(proposal.retirement).toEqual(retirement);

      // Round-trips back through the write path unchanged.
      const rowValues = proposalToRowValues(proposal, "/tmp/stash");
      const decoded = proposalRowToProposal({ ...historicalRow, ...rowValues });
      expect(decoded.retirement).toEqual(retirement);
      expect(decoded.changes).toEqual([{ ref: "team//memories/old-note", op: "delete" }]);
    },
  );

  test("retiredArchive, promotionSource and promotionSourceHash round-trip", () => {
    const proposal = proposalRowToProposal({
      ...terminalRow,
      metadata_json: JSON.stringify({
        retiredArchive: {
          retired: [
            {
              ref: "team//memories/old-note",
              handle: ".akm/memory-cleanup/archive/2026-09-28T00-00-00-000Z-memories-old-note",
            },
          ],
        },
        promotionSource: "team//memories/promoted-source",
        promotionSourceHash: "c".repeat(64),
      }),
    });
    expect(proposal.retiredArchive).toEqual({
      retired: [
        {
          ref: "team//memories/old-note",
          handle: ".akm/memory-cleanup/archive/2026-09-28T00-00-00-000Z-memories-old-note",
        },
      ],
    });
    expect(proposal.promotionSource).toBe("team//memories/promoted-source");
    expect(proposal.promotionSourceHash).toBe("c".repeat(64));
  });

  test("a malformed retirement, retiredArchive or promotionSourceHash is rejected, not tolerated", () => {
    expect(() =>
      proposalRowToProposal({
        ...terminalRow,
        metadata_json: JSON.stringify({ retirement: { retiredRef: "x" } }),
      }),
    ).toThrow(/retirement/i);
    expect(() =>
      proposalRowToProposal({
        ...terminalRow,
        metadata_json: JSON.stringify({ retiredArchive: { dirs: [] } }),
      }),
    ).toThrow(/retiredArchive/i);
    expect(() =>
      proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify({ promotionSource: 7 }) }),
    ).toThrow(/promotionSource/i);
    expect(() =>
      proposalRowToProposal({ ...terminalRow, metadata_json: JSON.stringify({ promotionSourceHash: 7 }) }),
    ).toThrow(/promotionSourceHash/i);
  });

  test("write path: pending status still requires the full envelope (write path not weakened)", () => {
    const pendingNoTarget = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({ changes: [{ ref: "team//lessons/history", op: "update" }] }),
    });
    expect(pendingNoTarget.status).toBe("pending");
    expect(() => proposalToRowValues(pendingNoTarget, historicalRow.bundle_id)).toThrow(/proposedTarget/i);

    const pendingNoChanges = proposalRowToProposal({
      ...historicalRow,
      metadata_json: JSON.stringify({ proposedTarget: { source: "team" } }),
    });
    expect(() => proposalToRowValues(pendingNoChanges, historicalRow.bundle_id)).toThrow(/no file changes/i);
  });

  test("write path: a terminal-status row carrying forward legacy gaps re-persists without error", () => {
    // Mirrors `proposal revert` re-persisting an already-decoded legacy
    // accepted row: the write path must not block a status transition that
    // does not add new data, only carry forward what the row already had.
    const legacyAccepted = proposalRowToProposal({
      ...terminalRow,
      metadata_json: JSON.stringify({ review: { outcome: "accepted", decidedAt: "2026-01-01T00:00:00.000Z" } }),
    });
    expect(legacyAccepted.changes).toEqual([]);
    expect(legacyAccepted.proposedTarget).toBeUndefined();
    const reverted = { ...legacyAccepted, status: "reverted" as const };
    const row = proposalToRowValues(reverted, historicalRow.bundle_id);
    expect(row.metadata_json).not.toContain("proposedTarget");
    // An empty `changes` list is never written: an absent key is the legacy shape the reader tolerates, an empty
    // array is corruption it refuses, so writing `[]` made the row unreadable after the transition (#1513).
    expect(row.metadata_json).not.toContain("changes");
    expect(proposalRowToProposal({ ...terminalRow, ...row }).status).toBe("reverted");
  });

  // The row from itlackey/akm#1513: a pending distillation recorded before concept IDs, with the retired
  // `<type>:<name>` ref and none of the current envelope.
  const legacyColonRow = {
    id: "00000000-0000-4000-8000-000000000001",
    bundle_id: "example-stash",
    ref: "lesson:example-legacy-note",
    status: "pending",
    source: "distill",
    created_at: "2026-07-05T03:03:28.486Z",
    updated_at: "2026-07-05T03:03:28.486Z",
    content: "Synthetic legacy content; no private source text.",
    frontmatter_json: null,
    metadata_json: "{}",
  };

  test("a pending row with a pre-concept-ID `<type>:<name>` ref is read as written and marked non-applicable (#1513)", () => {
    const proposal = proposalRowToProposal(legacyColonRow);
    expect(proposal.ref).toBe("lesson:example-legacy-note");
    expect(proposal.status).toBe("pending");
    expect(proposal.payload.content).toBe(legacyColonRow.content);
    expect(proposal.changes).toEqual([]);
    expect(proposal.proposedTarget).toBeUndefined();
    // Reading is idempotent: the same row gives the same proposal.
    expect(proposalRowToProposal(legacyColonRow)).toEqual(proposal);
    expect(proposalRowToProposal({ ...legacyColonRow, ref: "stash//lesson:example-legacy-note" }).ref).toBe(
      "stash//lesson:example-legacy-note",
    );

    // `akm proposal show` names what the row lacks and how to retire it; `accept` refuses on the same finding.
    const report = validateProposal(proposal);
    expect(report.ok).toBe(false);
    expect(report.findings.map((f) => f.kind)).toEqual(["legacy-ref"]);
    const message = report.findings[0]?.message ?? "";
    expect(message).toContain('"lesson:example-legacy-note"');
    expect(message).toContain("changes");
    expect(message).toContain("proposedTarget");
    expect(message).toContain(`akm proposal reject ${legacyColonRow.id}`);

    expect(isLegacyProposalRef("lesson:example-legacy-note")).toBe(true);
    expect(isLegacyProposalRef("stash//knowledge:guide")).toBe(true);
    expect(isLegacyProposalRef("stash//lessons/example-legacy-note")).toBe(false);
    // An opaque colon concept that is not an akm asset type is current identity syntax, not a legacy ref.
    expect(isLegacyProposalRef("stash//external:record")).toBe(false);
    expect(isLegacyProposalRef("")).toBe(false);

    // Every other ref defect is still refused: a fragment (#898), and a ref that does not parse.
    expect(() => proposalRowToProposal({ ...legacyColonRow, ref: "lesson:example-legacy-note#section" })).toThrow(
      /fragment/,
    );
    expect(() => proposalRowToProposal({ ...legacyColonRow, ref: "stash//" })).toThrow(/invalid current ref/);
  });

  test("a decision on a legacy-ref row keeps its ref and content and reads back; a pending write is still refused (#1513)", () => {
    const proposal = proposalRowToProposal(legacyColonRow);
    // Nothing mints a pending proposal in this shape: the write path keeps requiring the full envelope.
    expect(() => proposalToRowValues(proposal, legacyColonRow.bundle_id)).toThrow(/no file changes/i);

    const decidedAt = "2026-11-09T12:00:00.000Z";
    const rejected = {
      ...proposal,
      status: "rejected" as const,
      updatedAt: decidedAt,
      review: { outcome: "rejected" as const, reason: "predates concept IDs", decidedAt, decidedBy: "human" as const },
    };
    const values = proposalToRowValues(rejected, legacyColonRow.bundle_id);
    expect(values.ref).toBe("lesson:example-legacy-note");
    expect(values.content).toBe(legacyColonRow.content);
    expect(values.created_at).toBe(legacyColonRow.created_at);
    expect(JSON.parse(values.metadata_json)).toEqual({ review: rejected.review });

    const reread = proposalRowToProposal({ ...legacyColonRow, ...values });
    expect(reread.status).toBe("rejected");
    expect(reread.ref).toBe("lesson:example-legacy-note");
    expect(reread.review).toEqual(rejected.review);
  });
});
