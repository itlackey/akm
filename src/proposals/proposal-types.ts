// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Shared proposal types and queue helpers used by storage, validators, and command code.
 */

import type { AssetRef } from "../core/asset/resolve-ref";
import type { StashEntryScope } from "../core/asset/scope";

/**
 * The eligibility lane that selected an asset for an improve run, carried on
 * the invoked/promoted events and the proposal so outcomes can be sliced by
 * lane. When several lanes qualify, the most specific one wins:
 * `scope` > `signal-delta` > `proactive`. `unknown` is only for a lane that
 * genuinely cannot be attributed; `high-salience`, `forgetting-safety` and
 * `replay` are retired — none is assigned by anything any more, all appear on
 * rows older releases wrote.
 */
export type EligibilitySource =
  | "signal-delta"
  | "high-salience"
  | "proactive"
  | "scope"
  | "forgetting-safety"
  | "replay"
  | "unknown";

/**
 * Valid proposal `source` values (#385): typed sources keep accept-rate per
 * source aggregatable (PROV-DM). An unknown value is accepted with a warning.
 * `automated` sources are made by a run and should carry a `sourceRun`.
 */
export const PROPOSAL_SOURCE_SPECS = {
  reflect: { automated: true },
  distill: { automated: true },
  consolidate: { automated: true },
  /** The consolidate pair pass's own retire proposals — kept apart from `consolidate`'s promotions so a bulk `accept --generator consolidate` never sweeps a retirement, and the reverse. */
  "consolidate-pair": { automated: true },
  extract: { automated: true },
  improve: { automated: true },
  feedback: { automated: false },
  propose: { automated: false },
  remember: { automated: false },
  import: { automated: false },
  distill_quality_rejected: { automated: false },
  "schema-repair": { automated: true },
} as const satisfies Record<string, { automated: boolean }>;

export type ProposalSource = keyof typeof PROPOSAL_SOURCE_SPECS;

export const PROPOSAL_SOURCES = Object.keys(PROPOSAL_SOURCE_SPECS) as ProposalSource[];

export function isValidProposalSource(source: string): source is ProposalSource {
  return Object.hasOwn(PROPOSAL_SOURCE_SPECS, source);
}

export function isAutomatedProposalSource(source: string): boolean {
  return isValidProposalSource(source) && PROPOSAL_SOURCE_SPECS[source].automated;
}

/** `pending` is the live queue; the rest are archived rows kept for the audit trail. */
export type ProposalStatus = "pending" | "accepted" | "rejected" | "reverted";

/** What a change does to its asset. */
export type ProposalChangeOp = "create" | "update" | "delete";

/**
 * One asset a proposal changes, by ref (`bundle//conceptId`): never the file it is kept in, which only the bundle's
 * adapter knows. A proposal carries a list of them (multi-asset capable); one core transaction applies a whole batch.
 */
export interface ProposalChange {
  ref: string;
  op: ProposalChangeOp;
  /** What the change writes. Absent for `op: "delete"`. */
  content?: string;
}

/**
 * The content of a proposal's PRIMARY change.
 *
 * By construction `changes[0].content === payload.content` for a `create` or `update` change; consumers read through
 * this accessor so the single-content assumption lives in ONE place. A `delete` primary change (a consolidate retire
 * proposal) writes no content by definition, so it reads as `""` rather than throwing: every generic proposal scan
 * (dedup-by-body-hash, the triage drain's diff-size filter, the quality validators) can call this on ANY pending
 * proposal, retire included, without special-casing the op first.
 */
export function proposalContent(p: { changes: ProposalChange[] }): string {
  const primary = p.changes[0];
  if (primary?.op === "delete") return "";
  const content = primary?.content;
  if (content === undefined) throw new Error("Proposal primary change has no content.");
  return content;
}

/** Older archived rows can retain a body without recording the change that wrote it. */
export function proposalPreviewContent(proposal: Pick<Proposal, "changes" | "status" | "payload">): string {
  if (proposal.changes.length === 0 && proposal.status !== "pending") return proposal.payload.content;
  return proposalContent(proposal);
}

export interface ProposalPayload {
  /** The stored body, equal to `changes[0].content` when the primary change writes content. */
  content: string;
  frontmatter?: Record<string, unknown>;
}

/** Why a feedback fix was proposed: the feedback's reason and the source it cites for the correct fact. */
export interface ProposalFeedbackFix {
  reason: string;
  source: string;
}

/** Who made a decision: the triage drain (`triage`) or a person (`human`). */
export type ProposalDecider = "triage" | "human";

export interface ProposalReview {
  outcome: "accepted" | "rejected";
  reason?: string;
  decidedAt: string;
  /**
   * Written by accept/reject since #1373; absent on earlier decisions, which stay unknown. A revert has no decider of
   * its own, so it keeps the accept's.
   */
  decidedBy?: ProposalDecider;
}

/**
 * A rejection `akm proposal reopen` undid, kept on the proposal so reopening
 * it never erases what happened. The rejection's `gateDecision` is recorded
 * here too, and cleared from the proposal unless it is a `deferred` one: a
 * reopened proposal is adjudicated afresh, whereas a stale `staged` verdict
 * would let the drain accept it unseen and another gate's `auto-rejected`
 * would have the drain skip it. A `deferred` verdict (the quality gate's
 * hand-off to a person) stays, so the drain keeps leaving it alone.
 */
export interface ProposalReviewHistoryEntry {
  /** The rejection that was undone, as recorded when it was made. */
  review?: ProposalReview;
  gateDecision?: ProposalGateDecision;
  reopenedAt: string;
  /** The `--reason` given to `akm proposal reopen`. */
  reopenReason?: string;
}

/**
 * A gate's verdict (#577): `staged` means a judge passed this exact content
 * (a promote run may accept it without judging again); `deferred` leaves it
 * for review.
 */
export type ProposalGateDecisionOutcome = "auto-accepted" | "deferred" | "staged" | "auto-rejected";

/** Why a proposal is where it is, stamped by the gate that put it there (`akm proposal show`). */
export interface ProposalGateDecision {
  outcome: ProposalGateDecisionOutcome;
  /**
   * Stable reason token. The drain (`triage` gate): `empty-diff`,
   * `judge-passed`, `judgment-accept`, `judgment-reject`,
   * `no-judge-configured`, `judgment-deferred`, `judgment-not-promotion` (the judge
   * would accept, but only a consolidate promotion may be accepted on a
   * judgment), `judgment-parse-failure`
   * (the judge answered, but not with a verdict), `judgment-error` (the runner
   * failed), `stale-target`. The stage
   * quality judge (`quality-gate`): `quality-judge` on a staged pass,
   * `quality-review` for a human, `distill-review` for a human on a distill
   * pass, `distill-update` for a human on a distill update of an existing lesson, `judge-error` for a human when reflect's
   * judge gave no verdict, `judge-uncertain` when its mean is in reflect's review band. Reflect (`reflect`), for a human:
   * `no-judge-configured`. Also `expired` and `asset-missing`; older
   * releases wrote `body-edit`, `reflect-size-ratio`, `reflect-truncation-leak`,
   * `max-diff-lines`, `min-content-lines`, `policy-accept`, `mid-band` and
   * `possible-dup`. `akm feedback` (`feedback`) stamps `manual-fix` on the
   * exact fix a person typed, which it accepts at once, and the workspace
   * (`workspace`) stamps `manual-retire` on a retirement a person asked for.
   */
  reason: string;
  /** What an older threshold gate measured (e.g. the line count in "210 > 200"). */
  measured?: number;
  thresholds?: { maxDiffLines?: number; minContentLines?: number };
  /** SHA-256 of the content the gate evaluated, to tell an unchanged retry from an edit. */
  contentHash?: string;
  /** The quality judge's per-criterion scores, on a `quality-gate` pass, staged or deferred for review. */
  scores?: Record<string, number>;
  /** The judge's one-sentence reason: the quality judge on a `quality-gate` pass, or the drain's judgment tier on any verdict. */
  judgeReason?: string;
  gate?: string;
  decidedAt: string;
}

/**
 * A consolidate pair-pass retire proposal's metadata `ref` is the retired asset (same as `Proposal.ref`);
 * `reason` is the tombstone vocabulary `retireCleanupCandidate` writes,
 * derived from `judgeLabel` (`supersedes` → `superseded`, the other two
 * labels unchanged).
 */
export type RetireReason = "duplicate" | "subsumed" | "superseded" | "promoted";

export interface RetirementMetadata {
  /** Shared normalized tuple at judgment; {} is known unscoped, absent requires reassessment. */
  judgedScope?: StashEntryScope;
  /** The ref being retired — redundant with `Proposal.ref`, kept explicit for metadata-only readers. */
  retiredRef: string;
  /** The ref that survives this pair. */
  successorRef: string;
  /** Cosine similarity between the judged pair. */
  cosine: number;
  /** The pair judge's raw classification. */
  judgeLabel: "duplicate" | "subsumed" | "supersedes";
  /** The judge's own explanation (<=25 words, its `reason` field). */
  judgeReason: string;
  /**
   * The judge's claims only the retired / only the kept side holds (each at
   * most 20 x 200 chars, the verdict schema's own cap). Named by role rather
   * than A/B so a reader cannot mix the sides up. Absent on a proposal minted
   * before they were recorded.
   */
  onlyInRetired?: string[];
  onlyInSuccessor?: string[];
  /** Body-content hash (`contentHash(_, "body")`) of the retired asset at judge time. */
  retiredContentHash: string;
  /** Body-content hash of the successor asset at judge time. */
  successorContentHash: string;
  /** Tombstone-vocabulary reason (`judgeLabel` translated: supersedes -> superseded). */
  reason: Exclude<RetireReason, "promoted">;
  /**
   * Set at mint by the retirement continuity check when the retired asset ranked top 10 for one of its own past queries
   * but the successor did not. The proposal still mints — a person can still
   * accept it by id — but it is excluded from every bulk accept path.
   */
  continuityRisk?: RetirementContinuityRisk;
}

/** One query where the retired asset ranked top 10 but the successor did not. */
export interface ContinuityRiskRank {
  query: string;
  retiredRank: number;
  /** `null`: the successor did not rank in the top 10 at all for this query. */
  successorRank: number | null;
}

/** The retirement continuity check's failure report (see {@link RetirementMetadata.continuityRisk}). */
export interface RetirementContinuityRisk {
  /** Of the replayed queries, how many the successor failed to also rank top 10 for. */
  failingQueries: number;
  ranks: ContinuityRiskRank[];
  /**
   * Of the replayed queries, how many could not be verified: the
   * search call threw, or fell back to keyword-only ranking instead of the
   * real one. Omitted when every query was verified. A proposal carrying
   * this is excluded from bulk accept the same as a `failingQueries` one —
   * an unverified query must never read as "no risk found".
   */
  unverifiedQueries?: number;
}

/**
 * Where an archived retire proposal's files ended up (accept-time only, so
 * `akm proposal revert` can find them without re-scanning every tombstone):
 * one retirement per archived file (the retired asset, plus its `.derived`
 * twin when one was archived alongside it), each by the `ref` it was retired
 * under and the opaque `handle` of its archive (§0.2 P7).
 */
export interface RetiredArchiveRecord {
  retired: Array<{ ref: string; handle: string }>;
}

/**
 * A retire accept's durable intent, recorded on the still-
 * "pending" proposal BEFORE any file is moved: the exact bytes to preserve
 * as `backupContent`. A crashed accept resumes from this record instead of
 * re-deriving it from whatever the archive happens to contain. It names no
 * file: the asset is the proposal's ref, and the twin, if any, is a pure
 * function of the asset's concept id and its type (`derivedTwinOf`), whose
 * retirement by an earlier, crashed attempt is exactly what the bundle's
 * retirements under the proposal's id independently show.
 */
export interface RetireAcceptIntent {
  backupContent: string;
}

export interface Proposal {
  id: string;
  /** `[bundle//]conceptId` of the asset it creates or updates. */
  ref: string;
  status: ProposalStatus;
  source: ProposalSource | string;
  /** The automated run that made it. */
  sourceRun?: string;
  createdAt: string;
  updatedAt: string;
  payload: ProposalPayload;
  /** The assets it changes; a single-content proposal has one whose `content` is `payload.content`. */
  changes: ProposalChange[];
  /**
   * The bundle bound at mint, so a later accept cannot follow a changed default write target. Absent on rows from
   * before it existed; those re-resolve from `ref`.
   */
  proposedTarget?: { source: string };
  /** SHA-256 of the target as of mint (absent for a create). */
  beforeHash?: string;
  /**
   * The same, with akm's bookkeeping frontmatter and `updated` removed (STALE,
   * R20), so a same-run bookkeeping rewrite of the target does not stale out the
   * proposal while a real edit still does.
   */
  beforeHashNormalized?: string;
  review?: ProposalReview;
  /**
   * When the proposal was accepted (ISO). Written once at accept and kept when
   * the proposal is later reverted, which overwrites `review`. Absent on rows
   * accepted before this field existed; readers then fall back to the revert time.
   */
  acceptedAt?: string;
  /** Rejections undone by `akm proposal reopen`, oldest first; absent on a proposal never reopened. */
  reviewHistory?: ProposalReviewHistoryEntry[];
  /** Self-estimated confidence in [0, 1], for reviewers. */
  confidence?: number;
  gateDecision?: ProposalGateDecision;
  /** The negative feedback that supplied this proposal's exact fix (`akm feedback --replace`), for the reviewer. */
  feedback?: ProposalFeedbackFix;
  /** The target's content before promotion (absent for new assets), for revert and for the diff of what was accepted. */
  backupContent?: string;
  /** Exactly where the accepted content went (the bundle and the asset's ref), and its hash; prevents cross-target revert. */
  acceptedTarget?: { bundle: string; ref: string; contentHash: string };
  eligibilitySource?: EligibilitySource;
  /** Consolidate pair-pass retire proposals only: set at mint. */
  retirement?: RetirementMetadata;
  /** Set at accept time for a retire proposal; read back by `akm proposal revert`. */
  retiredArchive?: RetiredArchiveRecord;
  /**
   * A consolidate PROMOTION proposal's source memory ref: set
   * at mint by `emitPromotionProposal`. On accept, `promoteProposal` retires
   * this memory (and its `.derived` twin) through the same archive path, so
   * an accepted promotion leaves no memory/knowledge duplicate
   * behind — whether a person accepts it or triage auto-promotion does.
   */
  promotionSource?: string;
  /**
   * Body content hash (`contentHash(_, "body")`) of `promotionSource` at
   * mint time. Accept re-reads the source and only archives it
   * when the hash still matches — an edit made after the promotion was
   * queued survives, not silently discarded into the archive. Absent on a
   * proposal minted before this field existed; those never archive their
   * source (no hash to verify freshness against).
   */
  promotionSourceHash?: string;
  /**
   * A pending retire proposal's recorded accept intent, set
   * right before the first file move and cleared once accept finishes.
   * Still present means a prior accept attempt crashed after recording it
   * but before finishing — the next accept resumes from it idempotently
   * rather than re-deriving `backupContent` from whatever is on disk now.
   */
  retireAcceptIntent?: RetireAcceptIntent;
}

/**
 * When a pending proposal's wait for review began: its last reopen (#997), else
 * its creation. Every age-based sweep — retention expiry, and `--older-than` on
 * bulk accept/reject and on `drain` — counts from here, so a proposal just put
 * back in the queue is not swept as if it had been waiting since it was first
 * created (a scheduled `drain --older-than 7 --promote` would otherwise take
 * it at once).
 */
export function proposalWaitingSince(proposal: Pick<Proposal, "createdAt" | "reviewHistory">): string {
  return proposal.reviewHistory?.at(-1)?.reopenedAt ?? proposal.createdAt;
}

/** A pending or accepted proposal whose primary change deletes its target (a consolidate retire proposal). */
export function isRetireProposal(proposal: Pick<Proposal, "changes">): boolean {
  return proposal.changes[0]?.op === "delete";
}

/** A consolidate promotion: a memory proposed as a new knowledge note. */
function isPromotionProposal(proposal: Pick<Proposal, "source" | "promotionSource">): boolean {
  return proposal.source === "consolidate" && proposal.promotionSource !== undefined;
}

/** What a proposal does, from what the row stores: a retirement, a promotion, a feedback fix, or any other write. */
export type ProposalChangeKind = "retire" | "promotion" | "feedback-fix" | "write";

export function proposalChangeKind(
  proposal: Pick<Proposal, "changes" | "source" | "promotionSource" | "feedback">,
): ProposalChangeKind {
  if (isRetireProposal(proposal)) return "retire";
  if (isPromotionProposal(proposal)) return "promotion";
  return proposal.feedback === undefined ? "write" : "feedback-fix";
}

/** A promote refused because the target changed after mint (STALE, R20) — not a merit judgement. */
export const STALE_TARGET_GATE_REASON = "stale-target";
/** The gate on a retire proposal the triage drain may accept unattended: a staged pair-judged retirement. */
export const PAIR_PASS_GATE = "consolidate-pair";
export const EXPIRED_GATE_REASON = "expired";
export const ASSET_MISSING_GATE_REASON = "asset-missing";

const PROCEDURAL_GATE_REASONS: ReadonlySet<string> = new Set([
  STALE_TARGET_GATE_REASON,
  EXPIRED_GATE_REASON,
  ASSET_MISSING_GATE_REASON,
]);

/** A change a person made themselves and that applied at once: the typed fix of `akm feedback`, or an archive by hand. */
export function isOwnChange(proposal: Pick<Proposal, "gateDecision">): boolean {
  return ["manual-fix", "manual-retire"].includes(proposal.gateDecision?.reason ?? "");
}

/**
 * A rejection nobody judged on its content (stale target, expiry, orphan
 * purge). The "previously rejected" prompt context and the accept-rate metric
 * leave these out. Expiries archived before the gate reason existed are known
 * by their review reason.
 */
export function isProceduralRejection(proposal: {
  gateDecision?: { outcome: string; reason: string };
  review?: { reason?: string };
}): boolean {
  if (proposal.gateDecision?.outcome === "auto-rejected" && PROCEDURAL_GATE_REASONS.has(proposal.gateDecision.reason)) {
    return true;
  }
  return proposal.review?.reason?.startsWith("expired:") === true;
}

export interface ProposalValidationFinding {
  kind: string;
  message: string;
  /** `warn` is shown but does not block acceptance. */
  severity?: "warn";
}

export interface ProposalValidationReport {
  ok: boolean;
  findings: ProposalValidationFinding[];
}

export interface ProposalValidationContext {
  parsedRef?: AssetRef;
  stop?: boolean;
  /** The source asset, for the improve-stage guards; absent at accept, where they no-op. */
  source?: {
    content?: string;
    frontmatter?: Record<string, unknown>;
  };
}

export interface ProposalValidator {
  name: string;
  appliesTo(proposal: Proposal, ctx: ProposalValidationContext): boolean;
  validate(proposal: Proposal, ctx: ProposalValidationContext): ProposalValidationFinding[];
}
