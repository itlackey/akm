import { afterEach, describe, expect, mock, test } from "bun:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { stageJudgedProposal } from "../../../src/commands/improve/stage";
import {
  buildJudgmentPrompt,
  type DrainOptions,
  drainProposals,
  type JudgmentInput,
  type JudgmentSeams,
  type PromoteFn,
  type RejectFn,
} from "../../../src/commands/proposal/drain";
import type { ProposalAcceptResult, ProposalRejectResult } from "../../../src/commands/proposal/proposal";
import {
  createProposal,
  getProposal,
  listProposals,
  type Proposal,
  proposalContentHash,
  recordGateDecision,
} from "../../../src/commands/proposal/repository";
import { isEmptyDiff } from "../../../src/commands/proposal/unattended-policy";
import { writeAssets } from "../../../src/core/assets/write";
import { stateBundleId } from "../../../src/core/bundle-at-dir";
import type { AkmConfig } from "../../../src/core/config/config";
import { writeTargetAt } from "../../../src/core/write-source";
import type { RunnerSpec } from "../../../src/integrations/agent/runner";
import type { ChatCompletionConfig } from "../../../src/llm/client";
import { proposalContent } from "../../../src/proposals/proposal-types";
import type { EventsContext } from "../../../src/storage/events";
import { getImproveLedgerRow } from "../../../src/storage/repositories/improve-ledger-repository";
import { openStateDatabase, withStateDb } from "../../../src/storage/state-db";
import { harnessCalls, promptOf, writeFakeHarness } from "../../_helpers/engine-stubs";
import { makeConfig } from "../../_helpers/factories";
import { testLlmRunner } from "../../_helpers/llm-runner";
import { mutateScopedEnv, withEnv } from "../../_helpers/sandbox";

// ── Test setup ────────────────────────────────────────────────────────────
//
// These tests are FS-bound (they seed real proposal files via createProposal
// and read them back via listProposals) but DO NOT mutate process.env — the
// stash dir is passed explicitly and events are routed to a per-test temp DB,
// so no sandbox/env helper is required and the isolation lint stays satisfied.

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function makeStashDir(): string {
  const stash = makeTempDir("akm-drain-stash-");
  for (const dir of ["lessons", "skills", "memories"]) {
    fs.mkdirSync(path.join(stash, dir), { recursive: true });
  }
  return stash;
}

function eventsCtx(): EventsContext {
  return { dbPath: path.join(makeTempDir("akm-drain-db-"), "state.db") };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

const VALID_LESSON = `---\ndescription: Use ripgrep before grep\nwhen_to_use: Searching large repos for patterns\n---\n\nPrefer rg over grep when scanning large code repos.\n`;
const EMPTY_LESSON = `---\ndescription: A lesson with an intentionally empty body\nwhen_to_use: Testing empty-diff proposal handling\n---\n\n`;
// A valid, unjudged lesson with a long body — left for judgment.
const BIG_LESSON = `---\ndescription: A large consolidated lesson\nwhen_to_use: When the body is intentionally long\n---\n\n${Array.from(
  { length: 300 },
  (_, i) => `line ${i}`,
).join("\n")}\n`;

function seed(
  stash: string,
  ref: string,
  source: string,
  content: string,
  eligibilitySource?: Proposal["eligibilitySource"],
): Proposal {
  // The consolidate source requires a non-empty frontmatter.description at
  // createProposal time, so always pass a parsed frontmatter for seeded fixtures.
  const result = createProposal(stash, {
    ref,
    source,
    sourceRun: "run-x",
    target: { source: "stash", root: stash },
    payload: { content, frontmatter: { description: `${ref} fixture` } },
    // A consolidate fixture is a promotion unless a test says otherwise (#1132).
    ...(source === "consolidate" ? { promotionSource: "memories/fixture-source" } : {}),
    ...(eligibilitySource ? { eligibilitySource } : {}),
  });
  return result;
}

/** Seed a proposal whose quality judge passed on its content (a `staged` stamp). */
function seedJudged(
  stash: string,
  ref: string,
  source: string,
  content: string,
  eligibilitySource?: Proposal["eligibilitySource"],
): Proposal {
  return stageJudgedProposal(stash, seed(stash, ref, source, content, eligibilitySource));
}

function ledgerRow(stash: string, ref: string, source: string) {
  const db = openStateDatabase();
  try {
    return getImproveLedgerRow(db, stateBundleId(stash), ref, source);
  } finally {
    db.close();
  }
}

function proposalFixture(source: string, content: string): Proposal {
  return {
    source,
    payload: { content },
    changes: [{ ref: "stash//lessons/fixture", op: "create", content }],
  } as Proposal;
}

/** The judgment input the drain builds for a proposal (its content, live asset, same-ref proposals and neighbours). */
function judgmentPrompt(
  proposal: Proposal,
  reason: "needs-judgment" | "proactive-needs-review",
  ctx: { liveAsset: string | undefined; siblings: Proposal[]; neighbours?: JudgmentInput["neighbours"] },
): string {
  const part = (p: Proposal) => ({ id: p.id, source: p.source, content: proposalContent(p) });
  return buildJudgmentPrompt({
    proposal: { ref: proposal.ref, source: proposal.source, content: proposalContent(proposal) },
    reason,
    ...(ctx.liveAsset !== undefined ? { liveAsset: ctx.liveAsset } : {}),
    siblings: ctx.siblings.map(part),
    ...(ctx.neighbours ? { neighbours: ctx.neighbours } : {}),
  });
}

function baseOpts(stash: string, overrides: Partial<DrainOptions> = {}): DrainOptions {
  return {
    stashDir: stash,
    applyMode: "promote",
    maxAccepts: 25,
    dryRun: false,
    eventsCtx: eventsCtx(),
    ...overrides,
  };
}

function fakeAccept() {
  return mock(
    async (opts: { id: string }): Promise<ProposalAcceptResult> => ({
      schemaVersion: 1,
      ok: true,
      id: opts.id,
      ref: "lessons/fake",
      assetPath: "/tmp/fake.md",
      proposal: { id: opts.id } as Proposal,
    }),
  );
}

function fakeReject() {
  return mock(
    (opts: { id: string; reason?: string }): ProposalRejectResult => ({
      schemaVersion: 1,
      ok: true,
      id: opts.id,
      ref: "lessons/fake",
      ...(opts.reason !== undefined ? { reason: opts.reason } : {}),
      proposal: { id: opts.id } as Proposal,
    }),
  );
}

describe("isEmptyDiff", () => {
  test("frontmatter-only content is empty", () => {
    expect(isEmptyDiff(proposalFixture("extract", EMPTY_LESSON))).toBe(true);
  });
  test("content with a body is not empty", () => {
    expect(isEmptyDiff(proposalFixture("extract", VALID_LESSON))).toBe(false);
  });
});

// ── drainProposals (engine) ─────────────────────────────────────────────────

describe("drainProposals — the one rule", () => {
  test("judge-passed→accept, empty→reject, unjudged→left for judgment", async () => {
    const stash = makeStashDir();
    const accepted = seedJudged(stash, "lessons/good", "extract", VALID_LESSON);
    const empty = seed(stash, "lessons/empty", "extract", EMPTY_LESSON);
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();
    const result = await drainProposals(baseOpts(stash), promoteFn, rejectFn);

    expect(result.promoted).toEqual([accepted.id]);
    expect(result.rejected).toEqual([empty.id]);
    expect(result.deferred.map((d) => d.id)).toEqual([deferred.id]);
    expect(result.deferred).toEqual([{ id: deferred.id, reason: "needs-judgment" }]);
    expect(promoteFn).toHaveBeenCalledTimes(1);
    expect(rejectFn).toHaveBeenCalledTimes(1);
    expect(promoteFn).toHaveBeenCalledWith(
      expect.objectContaining({ gateDecision: { outcome: "auto-accepted", reason: "judge-passed", gate: "triage" } }),
    );
  });

  test("an edit after judging sends the proposal back for judgment", async () => {
    const stash = makeStashDir();
    const judged = seedJudged(stash, "lessons/edited", "extract", VALID_LESSON);
    const db = openStateDatabase();
    try {
      db.prepare("UPDATE proposals SET content = content || ? WHERE id = ?").run("\nedited", judged.id);
    } finally {
      db.close();
    }

    const promoteFn = fakeAccept();
    const result = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.deferred.map((d) => d.id)).toEqual([judged.id]);
  });
});

describe("drainProposals — excludeIds", () => {
  test("fresh ids are filtered out (decision #2)", async () => {
    const stash = makeStashDir();
    const fresh = seedJudged(stash, "lessons/fresh", "extract", VALID_LESSON);
    const old = seedJudged(stash, "lessons/old", "extract", VALID_LESSON);

    const promoteFn = fakeAccept();
    const result = await drainProposals(baseOpts(stash, { excludeIds: new Set([fresh.id]) }), promoteFn, fakeReject());

    expect(result.promoted).toEqual([old.id]);
    expect(result.promoted).not.toContain(fresh.id);
  });
});

describe("drainProposals — maxAccepts ceiling", () => {
  test("ceiling stops promotion and reports skippedByCap", async () => {
    const stash = makeStashDir();
    seedJudged(stash, "lessons/a", "extract", VALID_LESSON);
    seedJudged(stash, "lessons/b", "extract", VALID_LESSON);
    seedJudged(stash, "lessons/c", "extract", VALID_LESSON);

    const promoteFn = fakeAccept();
    const result = await drainProposals(baseOpts(stash, { maxAccepts: 1 }), promoteFn, fakeReject());

    expect(result.promoted).toHaveLength(1);
    expect(result.skippedByCap).toHaveLength(2);
    expect(promoteFn).toHaveBeenCalledTimes(1);
  });

  test("deterministic promotion receives the frozen target and config", async () => {
    const stash = makeStashDir();
    seedJudged(stash, "lessons/a", "extract", VALID_LESSON);
    const config = { semanticSearchMode: "off" } as AkmConfig;
    const promoteFn = fakeAccept();

    await drainProposals(baseOpts(stash, { target: "team", config }), promoteFn, fakeReject());

    expect(promoteFn).toHaveBeenCalledWith(expect.objectContaining({ target: "team", config }));
  });
});

describe("drainProposals — maxAccepts bounds judgment-tier promotions (FIX 1)", () => {
  test("total promotions (deterministic + judgment) never exceed maxAccepts", async () => {
    const stash = makeStashDir();
    // 1 deterministic accept (extract) + 2 deferred consolidate items the judge
    // will accept. maxAccepts=1 → the deterministic accept consumes the whole
    // budget, so BOTH judged-accepts must be skipped by the cap.
    const det = seedJudged(stash, "lessons/det", "extract", VALID_LESSON);
    const big1 = seed(stash, "lessons/big1", "consolidate", BIG_LESSON);
    const big2 = seed(stash, "lessons/big2", "consolidate", BIG_LESSON);

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "ok" }));
    const promoteFn = fakeAccept();

    const result = await drainProposals(
      baseOpts(stash, { maxAccepts: 1, judgment: FAKE_LLM_RUNNER }),
      promoteFn,
      fakeReject(),
      { chat },
    );

    // Only the deterministic accept was promoted; the cap bounds the total.
    expect(result.promoted).toEqual([det.id]);
    expect(promoteFn).toHaveBeenCalledTimes(1);
    // Both judged-accept items dropped by the shared cap.
    expect(result.skippedByCap.sort()).toEqual([big1.id, big2.id].sort());
    expect(result.deferred).toEqual([]);
  });

  test("judgment promotions consume the remaining budget after deterministic ones", async () => {
    const stash = makeStashDir();
    // 1 deterministic accept + 2 judged-accepts, maxAccepts=2 → deterministic
    // promotes 1, judgment may promote 1 more, the 2nd judged-accept is capped.
    const det = seedJudged(stash, "lessons/det", "extract", VALID_LESSON);
    seed(stash, "lessons/big1", "consolidate", BIG_LESSON);
    seed(stash, "lessons/big2", "consolidate", BIG_LESSON);

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "ok" }));
    const promoteFn = fakeAccept();

    const result = await drainProposals(
      baseOpts(stash, { maxAccepts: 2, judgment: FAKE_LLM_RUNNER }),
      promoteFn,
      fakeReject(),
      { chat },
    );

    expect(result.promoted).toContain(det.id);
    expect(result.promoted).toHaveLength(2);
    expect(result.skippedByCap).toHaveLength(1);
    expect(promoteFn).toHaveBeenCalledTimes(2);
  });
});

describe("drainProposals — applyMode queue", () => {
  test("queue mode never calls promoteFn but still rejects empties", async () => {
    const stash = makeStashDir();
    seedJudged(stash, "lessons/a", "extract", VALID_LESSON);
    const empty = seed(stash, "lessons/empty", "extract", EMPTY_LESSON);

    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();
    const result = await drainProposals(baseOpts(stash, { applyMode: "queue" }), promoteFn, rejectFn);

    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.rejected).toEqual([empty.id]);
    expect(rejectFn).toHaveBeenCalledTimes(1);
  });
});

describe("drainProposals — dry-run", () => {
  test("performs zero writes (promote/reject never called)", async () => {
    const stash = makeStashDir();
    const accepted = seedJudged(stash, "lessons/good", "extract", VALID_LESSON);
    const empty = seed(stash, "lessons/empty", "extract", EMPTY_LESSON);

    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();
    const result = await drainProposals(baseOpts(stash, { dryRun: true }), promoteFn, rejectFn);

    expect(promoteFn).not.toHaveBeenCalled();
    expect(rejectFn).not.toHaveBeenCalled();
    // dry-run still REPORTS what it would do
    expect(result.promoted).toEqual([accepted.id]);
    expect(result.rejected).toEqual([empty.id]);

    // and the queue is untouched on disk
    const stillPending = listProposals(stash, { status: "pending" });
    expect(stillPending.map((p) => p.id).sort()).toEqual([accepted.id, empty.id].sort());
  });

  test("reports a candidate the real preflight only flags advisorily as promotable", async () => {
    const stash = makeStashDir();
    const advisoryOnly = seedJudged(
      stash,
      "lessons/preflight-advisory",
      "extract",
      "---\ndescription: Proposal lint:blocks invalid output.\nwhen_to_use: Testing drain preflight\n---\n\nUseful body.\n",
    );

    const result = await drainProposals(
      baseOpts(stash, { dryRun: true, config: makeConfig(stash) }),
      fakeAccept(),
      fakeReject(),
    );

    expect(result.promoted).toEqual([advisoryOnly.id]);
    expect(getProposal(stash, advisoryOnly.id).status).toBe("pending");
  });
});

describe("drainProposals — failed reporting (#921)", () => {
  test("a promote failure lands in result.failed, not silently as failed:0", async () => {
    const stash = makeStashDir();
    const accepted = seedJudged(stash, "lessons/promote-boom", "extract", VALID_LESSON);
    const promoteFn = mock(async () => {
      throw new Error("simulated write failure");
    });

    const result = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(result.promoted).toEqual([]);
    expect(result.failed).toEqual([{ id: accepted.id, reason: "promote-error", detail: "simulated write failure" }]);
  });

  test("a reject failure lands in result.failed", async () => {
    const stash = makeStashDir();
    const empty = seed(stash, "lessons/reject-boom", "extract", EMPTY_LESSON);
    const rejectFn = mock(() => {
      throw new Error("simulated reject failure");
    });

    const result = await drainProposals(baseOpts(stash), fakeAccept(), rejectFn);

    expect(result.rejected).toEqual([]);
    expect(result.failed).toEqual([{ id: empty.id, reason: "reject-error", detail: "simulated reject failure" }]);
  });

  test("a stale-target refusal is auto-rejected once, not left as a generic failure (STALE, R20)", async () => {
    const stash = makeStashDir();
    const accepted = seedJudged(stash, "lessons/promote-stale", "extract", VALID_LESSON);
    const promoteFn = mock(async () => {
      throw new Error(
        `Proposal target changed after proposal ${accepted.id} was created; refusing to overwrite newer content.`,
      );
    });
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash), promoteFn, rejectFn);

    // The stale-target category is not a merit rejection, so the drain
    // resolves it with a structured auto-reject instead of retrying forever
    // — it lands in `rejected`, not `failed`.
    expect(result.failed).toEqual([]);
    expect(result.rejected).toEqual([accepted.id]);
    expect(rejectFn).toHaveBeenCalledWith(
      expect.objectContaining({
        id: accepted.id,
        gateDecision: { outcome: "auto-rejected", reason: "stale-target", gate: "triage" },
      }),
    );
  });

  test("dry-run predicts the same stale-target refusal a real promote hits, then auto-rejects (parity)", async () => {
    const stash = makeStashDir();
    const assetPath = path.join(stash, "lessons", "dry-run-stale.md");
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Original: prefer rg"), "utf8");
    const created = createProposal(stash, {
      ref: "lessons/dry-run-stale",
      source: "extract",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: { content: VALID_LESSON, frontmatter: { description: "dry-run-stale fixture" } },
    });
    stageJudgedProposal(stash, created);
    // The target changes again after the proposal is minted — the exact
    // condition both the dry-run preflight and the real promote must refuse.
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Newer: someone else edited this"), "utf8");

    const dryRunResult = await drainProposals(
      baseOpts(stash, { dryRun: true, config: makeConfig(stash) }),
      fakeAccept(),
      fakeReject(),
    );
    // Dry-run performs zero writes, but still predicts the same outcome as a
    // real run: the stale-target refusal is not a merit rejection, so it is
    // reported under `rejected`, not `failed`.
    expect(dryRunResult.promoted).toEqual([]);
    expect(dryRunResult.failed).toEqual([]);
    expect(dryRunResult.rejected).toEqual([created.id]);

    // The real run (no promote/reject seams — exercises the actual write
    // path) hits the exact same guard, then resolves it with the drain's
    // stale-target auto-reject (STALE, R20) instead of leaving it pending.
    const realResult = await drainProposals(baseOpts(stash, { config: makeConfig(stash) }));
    expect(realResult.promoted).toEqual([]);
    expect(realResult.failed).toEqual([]);
    expect(realResult.rejected).toEqual([created.id]);
    expect(fs.readFileSync(assetPath, "utf8")).toContain("Newer: someone else edited this");
    expect(getProposal(stash, created.id)).toMatchObject({
      status: "rejected",
      gateDecision: { outcome: "auto-rejected", reason: "stale-target" },
    });
  });

  test("a bookkeeping-only target rewrite stays normalized-fresh: dry-run predicts promotion, the real run promotes and keeps the marker (STALE, R20)", async () => {
    const stash = makeStashDir();
    const assetPath = path.join(stash, "lessons", "bookkeeping-fresh.md");
    fs.writeFileSync(assetPath, VALID_LESSON, "utf8");
    const created = createProposal(stash, {
      ref: "lessons/bookkeeping-fresh",
      source: "extract",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: {
        content: VALID_LESSON.replace("Prefer rg", "Prefer rg (revised)"),
        frontmatter: { description: "bookkeeping-fresh fixture" },
      },
    });
    stageJudgedProposal(stash, created);

    // A same-run bookkeeping-only rewrite of the target after mint, through the
    // asset writer, which also stamps `updated` with today's date.
    const rewritten = VALID_LESSON.replace("---\n\nPrefer", "inferenceProcessed: true\n---\n\nPrefer");
    writeAssets(writeTargetAt(stash), { purpose: "test" }, (w) => w.update("lessons/bookkeeping-fresh", rewritten));
    expect(fs.readFileSync(assetPath, "utf8")).toContain("updated: ");

    const dryRunResult = await drainProposals(
      baseOpts(stash, { dryRun: true, config: makeConfig(stash) }),
      fakeAccept(),
      fakeReject(),
    );
    expect(dryRunResult.promoted).toEqual([created.id]);
    expect(dryRunResult.failed).toEqual([]);

    // The real run (no promote/reject seams) hits the same normalized-fresh
    // guard and actually promotes, keeping the bookkeeping field that was
    // written after mint.
    const realResult = await drainProposals(baseOpts(stash, { config: makeConfig(stash) }));
    expect(realResult.promoted).toEqual([created.id]);
    expect(realResult.failed).toEqual([]);
    const finalContent = fs.readFileSync(assetPath, "utf8");
    expect(finalContent).toContain("inferenceProcessed: true");
  });

  test("a proposal whose normalized before-hash an older akm wrote is still fresh while its target is unchanged", async () => {
    const stash = makeStashDir();
    const assetPath = path.join(stash, "lessons", "older-hash.md");
    fs.writeFileSync(assetPath, VALID_LESSON.replace("---\n\nPrefer", "updated: 2026-10-30\n---\n\nPrefer"), "utf8");
    const created = createProposal(stash, {
      ref: "lessons/older-hash",
      source: "extract",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: {
        content: VALID_LESSON.replace("Prefer rg", "Prefer rg (revised)"),
        frontmatter: { description: "older-hash fixture" },
      },
    });
    stageJudgedProposal(stash, created);
    // The older hash covered `updated`, so it is not the one this akm computes.
    withStateDb((db) =>
      db
        .prepare(
          "UPDATE proposals SET metadata_json = json_set(metadata_json, '$.beforeHashNormalized', ?) WHERE id = ?",
        )
        .run("0".repeat(64), created.id),
    );

    const result = await drainProposals(baseOpts(stash, { config: makeConfig(stash) }));
    expect(result.promoted).toEqual([created.id]);
  });

  test("a stale-target auto-reject records `failed` in the improve ledger — no rejection window (STALE, R20)", async () => {
    const stash = makeStashDir();
    const assetPath = path.join(stash, "lessons", "reproposable.md");
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Original: prefer rg"), "utf8");
    const created = createProposal(stash, {
      ref: "lessons/reproposable",
      source: "extract",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: { content: VALID_LESSON, frontmatter: { description: "reproposable fixture" } },
    });
    stageJudgedProposal(stash, created);
    // A real content edit after mint — the drain's promote will hit the
    // stale-target guard and auto-reject.
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Newer: someone else edited this"), "utf8");

    const result = await drainProposals(baseOpts(stash, { config: makeConfig(stash) }));
    expect(result.rejected).toEqual([created.id]);

    // A stale-target rejection is procedural, not a judgement on the content:
    // the ref stays re-proposable against its current content at once.
    expect(ledgerRow(stash, "stash//lessons/reproposable", "extract")).toMatchObject({
      outcome: "failed",
      nextEligibleAt: null,
      proposalId: created.id,
    });
  });
});

// ── Judgment tier (Phase 3) ─────────────────────────────────────────────────
//
// The judgment tier adjudicates the items no quality judge has passed. We
// inject a fake runner that returns a verdict and assert the ENGINE performs
// the resulting accept / reject write (the runner only judges). An `llm`-mode test injects a fake `chat`; an
// `agent`-mode test runs a fake harness binary.

/** A minimal connection RunnerSpec — the injected `chat` seam ignores the endpoint. */
const FAKE_LLM_RUNNER = testLlmRunner(
  {
    endpoint: "http://fake.invalid/v1/chat/completions",
    model: "provider/exact-fake-judge",
    inference: { temperature: 0.11, maxTokens: 77 },
    contextLength: 8_192,
  },
  "fake-llm-judge",
);

let judgeBins = 0;

/** A harness judge: a fake `claude` binary that answers `replies` in turn (or exits non-zero), and the runner for it. */
function agentJudge(
  replies: readonly string[],
  options?: Parameters<typeof writeFakeHarness>[3],
): { runner: RunnerSpec; bin: string } {
  judgeBins += 1;
  const bin = writeFakeHarness(makeTempDir("akm-drain-judge-"), `judge-${judgeBins}`, replies, options);
  const runner: RunnerSpec = {
    kind: "harness",
    name: "fake-agent-judge",
    platform: "claude",
    bin,
    args: [],
    model: "provider/exact-agent-judge",
    timeoutMs: 1_234,
  };
  return { runner, bin };
}

const verdict = (decision: "accept" | "reject" | "defer", reason: string) => JSON.stringify({ decision, reason });

describe("drainProposals — judgment tier (llm mode)", () => {
  test("an unused judgment credential is not materialized when every proposal is already judged", async () => {
    const stash = makeStashDir();
    const accepted = seedJudged(stash, "lessons/deterministic-only", "extract", VALID_LESSON);
    const runner = { ...FAKE_LLM_RUNNER, apiKey: "$AKM_UNUSED_DRAIN_REQUIRED_KEY" };
    const chat = mock(async () => {
      throw new Error("deterministic-only drain reached judgment provider");
    });

    const result = await withEnv({ AKM_UNUSED_DRAIN_REQUIRED_KEY: undefined }, () =>
      drainProposals(baseOpts(stash, { judgment: runner }), fakeAccept(), fakeReject(), { chat }),
    );

    expect(result.promoted).toEqual([accepted.id]);
    expect(result.deferred).toEqual([]);
    expect(chat).not.toHaveBeenCalled();
  });

  test("each deferred judgment reads the credential current at its dispatch", async () => {
    const stash = makeStashDir();
    const first = seed(stash, "lessons/rotation-first", "consolidate", BIG_LESSON);
    const second = seed(stash, "lessons/rotation-second", "consolidate", BIG_LESSON);
    const secret = "drain-original-092";
    const rotated = "drain-rotated-092";
    const runner = { ...FAKE_LLM_RUNNER, apiKey: "$AKM_DRAIN_ROTATING_KEY" };
    const observed: Array<string | undefined> = [];
    const chat = mock(async (connection: ChatCompletionConfig) => {
      observed.push(connection.apiKey);
      if (observed.length === 1) mutateScopedEnv("AKM_DRAIN_ROTATING_KEY", rotated);
      return JSON.stringify({ decision: "reject", reason: "rotation fixture" });
    });
    const rejectFn = fakeReject();

    const result = await withEnv({ AKM_DRAIN_ROTATING_KEY: secret }, () =>
      drainProposals(baseOpts(stash, { judgment: runner }), fakeAccept(), rejectFn, { chat }),
    );

    expect(result.rejected.sort()).toEqual([first.id, second.id].sort());
    expect(observed).toEqual([secret, rotated]);
    expect(rejectFn).toHaveBeenCalledTimes(2);
  });

  test("engine accepts a deferred item when the llm verdict is accept", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "valuable consolidation" }));
    const seams: JudgmentSeams = { chat };
    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, rejectFn, seams);

    expect(chat).toHaveBeenCalledTimes(1);
    expect(chat).toHaveBeenCalledWith(
      expect.objectContaining({
        model: "provider/exact-fake-judge",
        inference: { temperature: 0.11, maxTokens: 77 },
        contextLength: 8_192,
      }),
      [
        {
          role: "user",
          content: judgmentPrompt(deferred, "needs-judgment", { liveAsset: undefined, siblings: [] }),
        },
      ],
      expect.anything(),
    );
    expect(result.notices).toBeUndefined();
    // The ENGINE performed the accept (promote mode), not the runner.
    expect(result.promoted).toEqual([deferred.id]);
    expect(result.deferred).toEqual([]);
    expect(promoteFn).toHaveBeenCalledTimes(1);
    expect(rejectFn).not.toHaveBeenCalled();
  });

  test("the second overlapping promotion sees the first accepted in this drain", async () => {
    const stash = makeStashDir();
    const source = "Plugin trigger wording is the highest-leverage surface for reliable activation.";
    fs.writeFileSync(path.join(stash, "memories", "first.md"), source, "utf8");
    fs.writeFileSync(path.join(stash, "memories", "second.md"), source, "utf8");
    const first = createProposal(stash, {
      ref: "knowledge/plugin-trigger-first",
      source: "consolidate",
      target: { source: "stash", root: stash },
      payload: {
        content: `---\ndescription: First trigger lesson\n---\n\n${source}\n`,
        frontmatter: { description: "First trigger lesson" },
      },
      promotionSource: "memories/first",
    });
    const second = createProposal(stash, {
      ref: "knowledge/plugin-trigger-second",
      source: "consolidate",
      target: { source: "stash", root: stash },
      payload: {
        content: `---\ndescription: Second trigger lesson\n---\n\n${source}\n`,
        frontmatter: { description: "Second trigger lesson" },
      },
      promotionSource: "memories/second",
    });
    const prompts: string[] = [];
    const chat = mock(async (_config: unknown, messages: Array<{ content: string }>) => {
      prompts.push(messages[0]?.content ?? "");
      return JSON.stringify({ decision: "accept", reason: "valuable" });
    });

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), fakeAccept(), fakeReject(), {
      chat: chat as unknown as JudgmentSeams["chat"],
    });

    expect(result.promoted).toEqual([first.id, second.id]);
    expect(prompts[1]).toContain("### stash//knowledge/plugin-trigger-first");
    expect(prompts[1]).toContain(source);
  });

  test("an unrelated promotion accepted in this drain is not a neighbour", async () => {
    const stash = makeStashDir();
    fs.writeFileSync(
      path.join(stash, "memories", "first.md"),
      "Gutterpress parser errors carry the line number.",
      "utf8",
    );
    fs.writeFileSync(
      path.join(stash, "memories", "second.md"),
      "Splinter cron jobs run akm from the bun install.",
      "utf8",
    );
    createProposal(stash, {
      ref: "knowledge/parser-errors",
      source: "consolidate",
      target: { source: "stash", root: stash },
      payload: {
        content: "---\ndescription: Parser errors\n---\n\nGutterpress parser errors carry the line number.\n",
        frontmatter: { description: "Parser errors" },
      },
      promotionSource: "memories/first",
    });
    createProposal(stash, {
      ref: "knowledge/cron-install",
      source: "consolidate",
      target: { source: "stash", root: stash },
      payload: {
        content: "---\ndescription: Cron install\n---\n\nSplinter cron jobs run akm from the bun install.\n",
        frontmatter: { description: "Cron install" },
      },
      promotionSource: "memories/second",
    });
    const prompts: string[] = [];
    const chat = mock(async (_config: unknown, messages: Array<{ content: string }>) => {
      prompts.push(messages[0]?.content ?? "");
      return JSON.stringify({ decision: "accept", reason: "valuable" });
    });

    await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), fakeAccept(), fakeReject(), {
      chat: chat as unknown as JudgmentSeams["chat"],
    });

    expect(prompts).toHaveLength(2);
    expect(prompts[1]).not.toContain("knowledge/parser-errors");
  });

  test("judgment promotion receives the frozen target and config", async () => {
    const stash = makeStashDir();
    seed(stash, "lessons/big", "consolidate", BIG_LESSON);
    const config = { semanticSearchMode: "off" } as AkmConfig;
    const promoteFn = fakeAccept();
    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "valuable" }));

    await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, target: "team", config }),
      promoteFn,
      fakeReject(),
      { chat },
    );

    expect(promoteFn).toHaveBeenCalledWith(expect.objectContaining({ target: "team", config }));
  });

  test("engine rejects a deferred item when the llm verdict is reject", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const chat = mock(async () => '```json\n{"decision":"reject","reason":"duplicate"}\n```');
    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, rejectFn, { chat });

    expect(result.rejected).toEqual([deferred.id]);
    expect(result.deferred).toEqual([]);
    expect(rejectFn).toHaveBeenCalledTimes(1);
    expect(promoteFn).not.toHaveBeenCalled();
  });

  test("verdict 'defer' leaves the item unresolved (triage_deferred)", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const chat = mock(async () => JSON.stringify({ decision: "defer", reason: "need more context" }));
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, fakeReject(), {
      chat,
    });

    expect(result.promoted).toEqual([]);
    expect(result.deferred.map((d) => d.id)).toEqual([deferred.id]);
    expect(promoteFn).not.toHaveBeenCalled();
  });

  test("the judge's reason is recorded on accept, reject and defer, and a parse failure or runner error is its own reason", async () => {
    const stash = makeStashDir();
    const accepted = seed(stash, "lessons/rec-accept", "consolidate", BIG_LESSON);
    const rejected = seed(stash, "lessons/rec-reject", "consolidate", BIG_LESSON);
    const deferred = seed(stash, "lessons/rec-defer", "consolidate", BIG_LESSON);
    const garbled = seed(stash, "lessons/rec-garbled", "consolidate", BIG_LESSON);
    const failed = seed(stash, "lessons/rec-error", "consolidate", BIG_LESSON);
    const byContent: Record<string, string> = {
      "lessons/rec-accept": JSON.stringify({ decision: "accept", reason: "new and correct" }),
      "lessons/rec-reject": JSON.stringify({ decision: "reject", reason: "already covered" }),
      "lessons/rec-defer": JSON.stringify({ decision: "defer", reason: "needs the source memory" }),
      "lessons/rec-garbled": "I think this is fine.",
    };
    const chat = mock(async (_config: unknown, messages: Array<{ content: string }>) => {
      const prompt = messages[0]?.content ?? "";
      if (prompt.includes("lessons/rec-error")) throw new Error("runner down");
      return byContent[Object.keys(byContent).find((r) => prompt.includes(r)) ?? ""] ?? "";
    });
    const accepts: Array<{ id: string; gateDecision?: unknown }> = [];
    const rejects: Array<{ id: string; gateDecision?: unknown }> = [];
    const promoteFn: PromoteFn = async (opts) => {
      accepts.push(opts);
      return { schemaVersion: 1, ok: true, id: opts.id, ref: "lessons/fake", assetPath: "/tmp/fake.md" } as never;
    };
    const rejectFn: RejectFn = (opts) => {
      rejects.push(opts);
      return { schemaVersion: 1, ok: true, id: opts.id, ref: "lessons/fake" } as never;
    };

    await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, rejectFn, {
      chat: chat as unknown as JudgmentSeams["chat"],
    });

    expect(accepts.map((a) => a.id)).toEqual([accepted.id]);
    expect(accepts[0]?.gateDecision).toMatchObject({
      outcome: "auto-accepted",
      reason: "judgment-accept",
      judgeReason: "new and correct",
    });
    expect(rejects.map((r) => r.id)).toEqual([rejected.id]);
    expect(rejects[0]?.gateDecision).toMatchObject({
      outcome: "auto-rejected",
      reason: "judgment-reject",
      judgeReason: "already covered",
    });
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({
      outcome: "deferred",
      reason: "judgment-deferred",
      judgeReason: "needs the source memory",
    });
    const garbledDecision = getProposal(stash, garbled.id).gateDecision;
    expect(garbledDecision).toMatchObject({ outcome: "deferred", reason: "judgment-parse-failure" });
    expect(garbledDecision?.judgeReason).toBeUndefined();
    const failedDecision = getProposal(stash, failed.id).gateDecision;
    expect(failedDecision).toMatchObject({ outcome: "deferred", reason: "judgment-error" });
    expect(JSON.stringify(failedDecision)).not.toContain("runner down");
  });

  test("a staged queue-mode accept keeps the judge's reason", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/staged-reason", "consolidate", BIG_LESSON);
    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "new and correct" }));
    await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "queue" }),
      fakeAccept(),
      fakeReject(),
      {
        chat,
      },
    );
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({
      outcome: "staged",
      judgeReason: "new and correct",
    });
  });

  test("provider rejection remains deferred without fabricating lowering notices", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/provider-reject", "consolidate", BIG_LESSON);
    const chat = mock(async () => {
      throw new Error("PROVIDER-BODY-SENTINEL");
    });

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), fakeAccept(), fakeReject(), {
      chat,
    });

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.deferred.map((item) => item.id)).toEqual([deferred.id]);
    expect(result.notices).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("PROVIDER-BODY-SENTINEL");
  });

  test("a judged-accept promote that hits the stale-target guard is auto-rejected, not left deferred (STALE, R20)", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/judged-stale", "consolidate", VALID_LESSON);
    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "valuable" }));
    const promoteFn = mock(async () => {
      throw new Error(
        `Proposal target changed after proposal ${deferred.id} was created; refusing to overwrite newer content.`,
      );
    });
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, rejectFn, {
      chat,
    });

    expect(result.rejected).toEqual([deferred.id]);
    expect(result.promoted).toEqual([]);
    expect(result.deferred).toEqual([]);
    expect(rejectFn).toHaveBeenCalledWith(
      expect.objectContaining({
        id: deferred.id,
        gateDecision: { outcome: "auto-rejected", reason: "stale-target", gate: "triage" },
      }),
    );
  });

  test("a judged-accept stale-target auto-reject that itself fails leaves the item unresolved", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/judged-stale-reject-fails", "consolidate", VALID_LESSON);
    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "valuable" }));
    const promoteFn = mock(async () => {
      throw new Error(
        `Proposal target changed after proposal ${deferred.id} was created; refusing to overwrite newer content.`,
      );
    });
    const rejectFn = mock(() => {
      throw new Error("simulated reject failure");
    });

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, rejectFn, {
      chat,
    });

    expect(result.rejected).toEqual([]);
    expect(result.promoted).toEqual([]);
    expect(result.deferred.map((item) => item.id)).toEqual([deferred.id]);
  });

  test("judgment-tier dry-run predicts the same stale-target refusal a real judged promote would hit (parity)", async () => {
    const stash = makeStashDir();
    const assetPath = path.join(stash, "lessons", "judgment-dry-run-stale.md");
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Original: prefer rg"), "utf8");
    const created = createProposal(stash, {
      ref: "lessons/judgment-dry-run-stale",
      source: "consolidate",
      promotionSource: "memories/fixture-source",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: { content: VALID_LESSON, frontmatter: { description: "judgment-dry-run-stale fixture" } },
    });
    // The target changes again after the proposal is minted — the exact
    // condition the judged-accept preflight must refuse.
    fs.writeFileSync(assetPath, VALID_LESSON.replace("Prefer rg", "Newer: someone else edited this"), "utf8");

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "valuable distill" }));
    const promoteFn = fakeAccept();
    const rejectFn = fakeReject();

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, dryRun: true, config: makeConfig(stash) }),
      promoteFn,
      rejectFn,
      { chat },
    );

    // Dry-run performs zero writes, but still predicts the same outcome a real
    // judged promote would hit: the stale-target refusal, reported under
    // `rejected` rather than as a promotion.
    expect(result.promoted).toEqual([]);
    expect(result.rejected).toEqual([created.id]);
    expect(promoteFn).not.toHaveBeenCalled();
    expect(rejectFn).not.toHaveBeenCalled();
    expect(getProposal(stash, created.id).status).toBe("pending");
    expect(fs.readFileSync(assetPath, "utf8")).toContain("Newer: someone else edited this");
  });
});

describe("buildJudgmentPrompt — fences", () => {
  const inner = "Intro\n\n```ts\nconst a = 1;\n```\n\nOutro after the block.\n";
  const proposal = (content: string) => proposalFixture("consolidate", content);

  test("a note holding its own code block is wrapped in a longer fence", () => {
    const prompt = judgmentPrompt(proposal(inner), "needs-judgment", { liveAsset: undefined, siblings: [] });
    expect(prompt).toContain(`\n\`\`\`\`\n${inner}\n\`\`\`\`\n`);
    // the only line that could close the block is the four-backtick fence itself
    const fences = prompt.split("\n").filter((l) => /^`{4,}$/.test(l));
    expect(fences).toEqual(["````", "````"]);
  });

  test("the live asset, siblings and neighbour excerpts get the same treatment, and plain content keeps three backticks", () => {
    const six = "a ``````` run of seven";
    const prompt = judgmentPrompt(proposal(VALID_LESSON), "needs-judgment", {
      liveAsset: inner,
      siblings: [proposal(six)],
      neighbours: [{ ref: "knowledge/n", description: "d", excerpt: inner }] as never,
    });
    expect(prompt).toContain("```\n---\ndescription: Use ripgrep");
    const fences = prompt.split("\n").filter((l) => /^`{4,}$/.test(l));
    expect(fences).toEqual(["````", "````", "````````", "````````", "````", "````"]);
  });
});

describe("buildJudgmentPrompt — rubric", () => {
  const prompt = (source: string, liveAsset?: string) =>
    judgmentPrompt(proposalFixture(source, VALID_LESSON), "needs-judgment", { liveAsset, siblings: [] });

  test("a promotion is rejected when it is a status, a plan or a retired thing, not only when it is wrong or a duplicate", () => {
    const text = prompt("consolidate");
    expect(text).toContain("or is not durable: it reports the state of something that changes");
    expect(text).toContain("describes something already retired, replaced or superseded.");
    expect(text).toContain("A lesson drawn from an incident is durable.");
  });

  test("a proposal that is not a promotion keeps the plain rubric", () => {
    for (const text of [prompt("reflect"), prompt("consolidate", "live note")]) {
      expect(text).toContain("- accept: the proposed content is a correct, valuable update worth committing.");
      expect(text).not.toContain("durable");
    }
  });
});

describe("drainProposals — judgment tier (agent mode)", () => {
  test("engine accepts a deferred item when the agent verdict is accept", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);
    const judge = agentJudge([verdict("accept", "merge is correct")]);
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash, { judgment: judge.runner }), promoteFn, fakeReject());

    const calls = harnessCalls(judge.bin);
    expect(calls).toHaveLength(1);
    expect(promptOf(calls[0])).toBe(judgmentPrompt(deferred, "needs-judgment", { liveAsset: undefined, siblings: [] }));
    // The model comes from the runner, and a triage judgment is unattended model work: it runs confined, with no Edit.
    expect(calls[0]?.argv).toEqual(expect.arrayContaining(["--model", "provider/exact-agent-judge", "--restricted"]));
    expect(calls[0]?.argv.join(" ")).not.toContain("Edit");
    expect(result.notices).toBeUndefined();
    expect(result.promoted).toEqual([deferred.id]);
    expect(result.deferred).toEqual([]);
    expect(promoteFn).toHaveBeenCalledTimes(1);
  });

  test("a failed agent run leaves the item unresolved", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);
    const judge = agentJudge([""], { exitCode: 1, stderr: "boom" });
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash, { judgment: judge.runner }), promoteFn, fakeReject());

    expect(result.promoted).toEqual([]);
    expect(result.deferred.map((d) => d.id)).toEqual([deferred.id]);
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({ reason: "judgment-error" });
    expect(promoteFn).not.toHaveBeenCalled();
  });

  test("a reply that is no verdict is told apart from a failed run", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const result = await drainProposals(
      baseOpts(stash, { judgment: agentJudge(["Looks fine to me."]).runner }),
      fakeAccept(),
      fakeReject(),
    );

    expect(result.deferred.map((d) => d.id)).toEqual([deferred.id]);
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({ reason: "judgment-parse-failure" });
  });

  test("queue applyMode stages an accept verdict rather than promoting", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);
    const promoteFn = fakeAccept();

    const result = await drainProposals(
      baseOpts(stash, { judgment: agentJudge([verdict("accept", "ok")]).runner, applyMode: "queue" }),
      promoteFn,
      fakeReject(),
    );

    // queue mode never writes; the staged accept is RESOLVED (judge decided)
    // and surfaces under result.staged, NOT as an unresolved deferral (FIX 7).
    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.staged).toEqual([deferred.id]);
    expect(result.deferred).toEqual([]);
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({
      outcome: "staged",
      reason: "judgment-accept",
    });

    const second = agentJudge([verdict("reject", "should not run")]);
    const promoted = fakeAccept();
    const secondRun = await drainProposals(
      baseOpts(stash, { judgment: second.runner, applyMode: "promote" }),
      promoted,
      fakeReject(),
    );
    expect(harnessCalls(second.bin)).toHaveLength(0);
    expect(secondRun.promoted).toEqual([deferred.id]);
  });

  test("past the caller's deadline nothing is dispatched and the items wait for a person", async () => {
    const stash = makeStashDir();
    const first = seed(stash, "lessons/first", "consolidate", BIG_LESSON);
    const second = seed(stash, "lessons/second", "consolidate", BIG_LESSON);
    const judge = agentJudge([verdict("accept", "ok")]);

    const result = await drainProposals(
      baseOpts(stash, { judgment: judge.runner, signal: AbortSignal.abort() }),
      fakeAccept(),
      fakeReject(),
    );

    expect(harnessCalls(judge.bin)).toHaveLength(0);
    expect(result.deferred.map((d) => d.id).sort()).toEqual([first.id, second.id].sort());
    expect(getProposal(stash, first.id).gateDecision).toMatchObject({ reason: "judgment-error" });
  });

  test("the caller's signal reaches the judgment call", async () => {
    const stash = makeStashDir();
    seed(stash, "lessons/big", "consolidate", BIG_LESSON);
    const controller = new AbortController();
    let seen: AbortSignal | undefined;
    const chat = mock(
      async (_connection: ChatCompletionConfig, _messages: unknown, options?: { signal?: AbortSignal }) => {
        seen = options?.signal;
        return verdict("defer", "later");
      },
    );

    await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, signal: controller.signal }),
      fakeAccept(),
      fakeReject(),
      { chat: chat as unknown as JudgmentSeams["chat"] },
    );

    expect(seen).toBe(controller.signal);
  });
});

describe("drainProposals — terminal transition ordering", () => {
  test("a failed rejection does not leave an auto-rejected pre-stamp and is retried", async () => {
    const stash = makeStashDir();
    const empty = seed(stash, "lessons/retry-empty", "extract", EMPTY_LESSON);
    const failingReject = mock(async () => {
      throw new Error("transient");
    });

    await drainProposals(baseOpts(stash), fakeAccept(), failingReject);
    expect(getProposal(stash, empty.id).gateDecision).toBeUndefined();

    const retry = fakeReject();
    const result = await drainProposals(baseOpts(stash), fakeAccept(), retry);
    expect(result.rejected).toEqual([empty.id]);
    expect(retry).toHaveBeenCalledTimes(1);
  });

  test("content changes invalidate a staged judgment", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/staged-change", "consolidate", BIG_LESSON);
    await drainProposals(
      baseOpts(stash, { judgment: agentJudge([verdict("accept", "ok")]).runner, applyMode: "queue" }),
      fakeAccept(),
      fakeReject(),
    );

    const { openStateDatabase } = await import("../../../src/storage/state-db");
    const db = openStateDatabase();
    try {
      db.prepare("UPDATE proposals SET content = content || ? WHERE id = ?").run("\nchanged", deferred.id);
    } finally {
      db.close();
    }
    const rejudge = agentJudge([verdict("defer", "changed")]);
    await drainProposals(
      baseOpts(stash, { judgment: rejudge.runner, applyMode: "promote" }),
      fakeAccept(),
      fakeReject(),
    );
    expect(harnessCalls(rejudge.bin)).toHaveLength(1);
  });
});

// ── FIX 7: queue-mode staged accept is not reported as "unresolved" ─────────

describe("drainProposals — queue-mode staged accept (FIX 7)", () => {
  test("a judged-accept in queue mode does NOT emit triage_deferred 'unresolved'", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const ctx = eventsCtx();

    const result = await drainProposals(
      baseOpts(stash, { judgment: agentJudge([verdict("accept", "ok")]).runner, applyMode: "queue", eventsCtx: ctx }),
      fakeAccept(),
      fakeReject(),
    );

    // The staged accept is resolved, so the unresolved deferred list is empty.
    expect(result.staged).toEqual([deferred.id]);
    expect(result.deferred).toEqual([]);

    // No triage_deferred "left unresolved" event should be present.
    const { readEvents } = await import("../../../src/storage/events");
    const { events } = readEvents({ type: "triage_deferred" }, ctx);
    expect(events).toEqual([]);
  });
});

describe("drainProposals — judgment disabled", () => {
  test("deferred items stay unresolved when no runner is configured", async () => {
    const stash = makeStashDir();
    const deferred = seed(stash, "lessons/big", "consolidate", BIG_LESSON);

    const result = await drainProposals(baseOpts(stash, { judgment: null }), fakeAccept(), fakeReject(), {});

    expect(result.deferred.map((d) => d.id)).toEqual([deferred.id]);
    // Left for review: a per-proposal reason, and `review_needed` in the ledger.
    expect(getProposal(stash, deferred.id).gateDecision).toMatchObject({
      outcome: "deferred",
      reason: "no-judge-configured",
      gate: "triage",
    });
    expect(ledgerRow(stash, "stash//lessons/big", "consolidate")).toMatchObject({ outcome: "review_needed" });
  });
});

// ── REVIEW: the quality gate's review_needed band must reach a human ────────
//
// `writeQualityRejection` (distill.ts) stamps a `review_needed`
// mint `deferred`/`quality-gate`. `classifyPendingProposals` must skip that
// row entirely — not classify it, not re-stamp it, not send it to the
// judgment tier, which could auto-accept it under `applyMode: promote` with
// no human ever seeing content the gate explicitly refused to auto-queue.
// Reflect's own deferrals (gate `reflect`) are skipped the same way. An
// unstamped `distill` row, and a row the drain itself deferred, still reach
// judgment normally.

describe("drainProposals — REVIEW: quality-gate review-band rows are skipped, not judged", () => {
  test("a distill row stamped deferred/quality-gate stays pending and untouched; the judgment seam is never called", async () => {
    const stash = makeStashDir();
    const reviewNeeded = seed(stash, "lessons/review-needed", "distill", VALID_LESSON);
    recordGateDecision(stash, reviewNeeded.id, {
      outcome: "deferred",
      reason: "quality-review",
      gate: "quality-gate",
    });
    const before = getProposal(stash, reviewNeeded.id);

    const chat = mock(async () => {
      throw new Error("quality-gate review_needed row reached the judgment tier");
    });

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "promote" }),
      fakeAccept(),
      fakeReject(),
      { chat },
    );

    expect(chat).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.rejected).toEqual([]);
    expect(result.deferred).toEqual([]);
    expect(getProposal(stash, reviewNeeded.id)).toEqual(before);
  });

  test("a reflect row stamped deferred/reflect stays pending and untouched; the judgment seam is never called", async () => {
    const stash = makeStashDir();
    const bodyEdit = seed(stash, "lessons/body-edit", "reflect", VALID_LESSON);
    recordGateDecision(stash, bodyEdit.id, { outcome: "deferred", reason: "body-edit", gate: "reflect" });
    const before = getProposal(stash, bodyEdit.id);

    const chat = mock(async () => {
      throw new Error("a reflect deferral reached the judgment tier");
    });

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "promote" }),
      fakeAccept(),
      fakeReject(),
      { chat },
    );

    expect(chat).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.rejected).toEqual([]);
    expect(result.deferred).toEqual([]);
    expect(getProposal(stash, bodyEdit.id)).toEqual(before);
  });

  test("a row the drain itself deferred is judged again", async () => {
    const stash = makeStashDir();
    const drainDeferred = seed(stash, "lessons/drain-deferred", "consolidate", VALID_LESSON);
    recordGateDecision(stash, drainDeferred.id, { outcome: "deferred", reason: "judgment-deferred", gate: "triage" });

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "genuinely useful" }));

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "promote" }),
      fakeAccept(),
      fakeReject(),
      { chat },
    );

    expect(chat).toHaveBeenCalledTimes(1);
    expect(result.promoted).toEqual([drainDeferred.id]);
  });

  test("an unstamped distill row still reaches the judgment tier, but a judged accept leaves it for a person (#1132)", async () => {
    const stash = makeStashDir();
    const distillRow = seed(stash, "lessons/unstamped-distill", "distill", VALID_LESSON);

    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "genuinely useful" }));
    const promoteFn = fakeAccept();

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "promote" }),
      promoteFn,
      fakeReject(),
      { chat },
    );

    expect(chat).toHaveBeenCalledTimes(1);
    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.deferred).toEqual([{ id: distillRow.id, reason: "needs-judgment" }]);
  });
});

// The judgment tier may accept only a consolidate promotion (#1132). A kind it
// would accept is left for a person; a reject still stands.
describe("drainProposals — judgment tier accepts promotions only (#1132)", () => {
  const acceptChat = () => mock(async () => JSON.stringify({ decision: "accept", reason: "looks right" }));

  test("a good promotion is accepted while a retirement-like consolidate, an exact fix and a reflect proposal are deferred", async () => {
    const stash = makeStashDir();
    const promotion = seed(stash, "knowledge/new-note", "consolidate", BIG_LESSON);
    // A consolidate proposal over an existing note with no promotionSource (a supersede/retire-style change).
    const retirement = createProposal(stash, {
      ref: "lessons/old-note",
      source: "consolidate",
      sourceRun: "run-x",
      target: { source: "stash", root: stash },
      payload: { content: BIG_LESSON, frontmatter: { description: "old note" } },
    });
    const exactFix = seed(stash, "lessons/exact-fix", "distill", VALID_LESSON);
    const reflect = seed(stash, "lessons/reflect-edit", "reflect", VALID_LESSON);
    const chat = acceptChat();
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, fakeReject(), {
      chat,
    });

    expect(chat).toHaveBeenCalledTimes(4);
    expect(result.promoted).toEqual([promotion.id]);
    expect(promoteFn).toHaveBeenCalledTimes(1);
    expect(result.deferred.map((d) => d.id).sort()).toEqual([retirement.id, exactFix.id, reflect.id].sort());
    for (const proposal of [retirement, exactFix, reflect]) {
      expect(getProposal(stash, proposal.id)?.gateDecision).toMatchObject({
        outcome: "deferred",
        reason: "judgment-not-promotion",
        gate: "triage",
        judgeReason: "looks right",
      });
    }
  });

  test("queue mode stages a promotion but never a judged-accept of another kind", async () => {
    const stash = makeStashDir();
    const promotion = seed(stash, "knowledge/new-note", "consolidate", BIG_LESSON);
    const fix = seed(stash, "lessons/exact-fix", "distill", VALID_LESSON);

    const result = await drainProposals(
      baseOpts(stash, { judgment: FAKE_LLM_RUNNER, applyMode: "queue" }),
      fakeAccept(),
      fakeReject(),
      { chat: acceptChat() },
    );

    expect(result.staged).toEqual([promotion.id]);
    expect(result.deferred.map((d) => d.id)).toEqual([fix.id]);
    expect(getProposal(stash, fix.id)?.gateDecision).toMatchObject({ outcome: "deferred" });
  });

  test("a reject verdict on a non-promotion still rejects it", async () => {
    const stash = makeStashDir();
    const fix = seed(stash, "lessons/exact-fix", "distill", VALID_LESSON);
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), fakeAccept(), rejectFn, {
      chat: mock(async () => JSON.stringify({ decision: "reject", reason: "wrong" })),
    });

    expect(result.rejected).toEqual([fix.id]);
  });

  test("a judgment accept staged earlier on a non-promotion is not promoted by a later drain", async () => {
    const stash = makeStashDir();
    const fix = seed(stash, "lessons/exact-fix", "distill", VALID_LESSON);
    recordGateDecision(stash, fix.id, {
      outcome: "staged",
      reason: "judgment-accept",
      contentHash: proposalContentHash(fix),
      gate: "triage",
    });
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.promoted).toEqual([]);
    expect(result.deferred.map((d) => d.id)).toEqual([fix.id]);
  });
});

// A proposal from the proactive lane has no feedback behind it: it waits for a person (#1147).
describe("drainProposals — proactive-lane proposals wait for a person (#1147)", () => {
  test("a judge-passed reflect proposal from the lane is deferred; the same one from feedback is accepted", async () => {
    const stash = makeStashDir();
    const proactive = seedJudged(stash, "lessons/lane", "reflect", VALID_LESSON, "proactive");
    const feedback = seedJudged(stash, "lessons/fed", "reflect", VALID_LESSON, "signal-delta");
    const scoped = seedJudged(stash, "lessons/scoped", "reflect", VALID_LESSON, "scope");
    expect(getProposal(stash, proactive.id).eligibilitySource).toBe("proactive");

    const promoteFn = fakeAccept();
    const result = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(result.promoted.sort()).toEqual([feedback.id, scoped.id].sort());
    expect(result.deferred).toEqual([{ id: proactive.id, reason: "proactive-needs-review" }]);
    expect(getProposal(stash, proactive.id).gateDecision).toMatchObject({
      outcome: "deferred",
      reason: "proactive-needs-review",
      gate: "triage",
    });
  });

  test("the judgment tier never sees or accepts a lane proposal", async () => {
    const stash = makeStashDir();
    const proactive = seed(stash, "knowledge/lane-note", "consolidate", BIG_LESSON, "proactive");
    const chat = mock(async () => JSON.stringify({ decision: "accept", reason: "looks right" }));
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash, { judgment: FAKE_LLM_RUNNER }), promoteFn, fakeReject(), {
      chat,
    });

    expect(chat).not.toHaveBeenCalled();
    expect(promoteFn).not.toHaveBeenCalled();
    expect(result.deferred).toEqual([{ id: proactive.id, reason: "proactive-needs-review" }]);
  });

  test("a staged accept of a lane proposal is not promoted by a later drain", async () => {
    const stash = makeStashDir();
    const proactive = seedJudged(stash, "lessons/lane", "reflect", VALID_LESSON, "proactive");
    // A staged accept whose stamp matches the content, as a drain before the lane rule left it.
    expect(getProposal(stash, proactive.id).gateDecision).toMatchObject({ outcome: "staged" });
    const promoteFn = fakeAccept();

    const first = await drainProposals(baseOpts(stash), promoteFn, fakeReject());
    const second = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(promoteFn).not.toHaveBeenCalled();
    expect(first.deferred).toEqual([{ id: proactive.id, reason: "proactive-needs-review" }]);
    expect(second.deferred).toEqual([{ id: proactive.id, reason: "proactive-needs-review" }]);
  });
});

describe("drainProposals — order of the rules", () => {
  test("an empty proactive proposal is rejected as an empty diff, not deferred for a person", async () => {
    const stash = makeStashDir();
    const empty = seed(stash, "lessons/lane-empty", "reflect", EMPTY_LESSON, "proactive");
    const rejectFn = fakeReject();

    const result = await drainProposals(baseOpts(stash), fakeAccept(), rejectFn);

    expect(result.rejected).toEqual([empty.id]);
    expect(result.deferred).toEqual([]);
  });

  test("a promotion staged by an earlier drain is accepted with the judgment-accept reason", async () => {
    const stash = makeStashDir();
    const promotion = seed(stash, "knowledge/staged-note", "consolidate", BIG_LESSON);
    recordGateDecision(stash, promotion.id, {
      outcome: "staged",
      reason: "judgment-accept",
      contentHash: proposalContentHash(promotion),
      gate: "triage",
    });
    const promoteFn = fakeAccept();

    const result = await drainProposals(baseOpts(stash), promoteFn, fakeReject());

    expect(result.promoted).toEqual([promotion.id]);
    expect(promoteFn).toHaveBeenCalledWith(
      expect.objectContaining({
        gateDecision: { outcome: "auto-accepted", reason: "judgment-accept", gate: "triage" },
      }),
    );
  });
});
