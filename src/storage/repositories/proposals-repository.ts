// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * Repository for the state.db `proposals` table. Extracted verbatim from
 * core/state-db.ts — queries and row-mapping unchanged, only relocated behind
 * the repository boundary. Re-exported by core/state-db.ts so existing importers
 * resolve.
 *
 * @module proposals-repository
 */

import { bundleRefToString, heldAssetRef, isBundleSlug, parseBundleRef } from "../../core/asset/asset-ref";
import { toErrorMessage } from "../../core/common";
import { warnOnce } from "../../core/warn";
import {
  convertLegacyProposalMetadata,
  type FindLegacyProposalBundle,
  isLegacyProposalRef,
  warnLegacyProposalRecords,
} from "../../proposals/legacy-records";
import type { Proposal, ProposalChange, ProposalGateDecisionOutcome } from "../../proposals/proposal-types";
import type { Database, SqlValue } from "../database";
import { escapeLikePattern } from "../like-pattern";

/**
 * Persisted shape of one `ProposalChange` inside `metadata_json.changes`.
 *
 * The FIRST entry's `content` is implied by the dedicated `content` column — storing it again would double every
 * row. Non-primary entries (multi-asset proposals) carry their own `content`.
 */
interface StoredChange {
  ref: string;
  op: ProposalChange["op"];
  content?: string;
}

/** Serialize `Proposal.changes` for `metadata_json` (see {@link StoredChange}). */
function changesToStored(changes: ProposalChange[]): StoredChange[] {
  return changes.map((c, i) => ({
    ref: c.ref,
    op: c.op,
    ...(i > 0 && c.content !== undefined ? { content: c.content } : {}),
  }));
}

/**
 * Reconstruct `Proposal.changes` from `metadata_json.changes` + the `content`
 * column.
 *
 * Read-time compatibility shim (#858/#859): proposals created before this
 * field existed have no `changes` key in `metadata_json` at all (~89% of the
 * archived accepted/rejected rows on real installs) and that history cannot
 * be reconstructed from `content` alone. Treat a completely absent `changes`
 * key as a known legacy gap — return an empty change list rather than
 * throwing — so these rows still round-trip as real proposals (and count
 * toward accepted/rejected totals) instead of being dropped or crashing
 * every reader. A `changes` value that *is* present but malformed (wrong
 * type, invalid entries) is still corruption and throws, same as before; the
 * write path (`proposalToRowValues`) still refuses to persist an empty or
 * missing change list for new proposals, so this leniency only ever applies
 * to pre-existing rows.
 */
function storedToChanges(stored: unknown, content: string): ProposalChange[] {
  if (stored === undefined) {
    return [];
  }
  if (!Array.isArray(stored) || stored.length === 0) {
    throw new Error("Proposal metadata is missing changes.");
  }
  return stored.map((value, i) => {
    if (typeof value !== "object" || value === null) throw new Error("Proposal metadata has invalid changes.");
    const c = value as { ref?: unknown; op?: unknown; content?: unknown };
    if (
      typeof c.ref !== "string" ||
      (c.op !== "create" && c.op !== "update" && c.op !== "delete") ||
      (c.content !== undefined && typeof c.content !== "string") ||
      (c.op === "delete" && c.content !== undefined) ||
      (i > 0 && c.op !== "delete" && typeof c.content !== "string")
    ) {
      throw new Error("Proposal metadata has invalid changes.");
    }
    return {
      ref: c.ref,
      op: c.op,
      ...(i === 0 ? (c.op === "delete" ? {} : { content }) : c.content !== undefined ? { content: c.content } : {}),
    };
  });
}

function currentProposalRef(ref: string, requireQualified = false): string {
  let parsed: ReturnType<typeof parseBundleRef>;
  try {
    parsed = parseBundleRef(ref);
  } catch (error) {
    throw new Error(`Proposal row has an invalid current ref: ${ref}`, { cause: error });
  }
  if (parsed.fragment !== undefined) throw new Error(`Proposal row ref contains a fragment: ${ref}`);
  // Kept as written: a legacy ref has no current form to be canonical against (#1513).
  if (isLegacyProposalRef(ref)) return ref;
  if (requireQualified && parsed.bundle === undefined) throw new Error(`Proposal ref is not bundle-qualified: ${ref}`);
  const canonical = bundleRefToString(parsed);
  if (canonical !== ref) throw new Error(`Proposal row ref is not canonical: ${ref}`);
  return canonical;
}

function currentProposalTarget(value: unknown): NonNullable<Proposal["proposedTarget"]> {
  if (typeof value !== "object" || value === null) throw new Error("Proposal metadata has an invalid proposedTarget.");
  const target = value as { source?: unknown };
  if (typeof target.source !== "string" || !isBundleSlug(target.source)) {
    throw new Error("Proposal metadata has an invalid proposedTarget.");
  }
  return { source: target.source };
}

function invalidPresentField(name: string): never {
  throw new Error(`Proposal metadata has an invalid ${name}.`);
}

const GATE_OUTCOMES: Record<ProposalGateDecisionOutcome, true> = {
  "auto-accepted": true,
  deferred: true,
  staged: true,
  "auto-rejected": true,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** One undone rejection in `metadata_json.reviewHistory` (see `ProposalReviewHistoryEntry`): only the fields readers rely on are checked. */
function isReviewHistoryEntry(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const { review, gateDecision, reopenedAt, reopenReason } = value;
  return (
    typeof reopenedAt === "string" &&
    (reopenReason === undefined || typeof reopenReason === "string") &&
    (review === undefined ||
      (isRecord(review) && typeof review.outcome === "string" && typeof review.decidedAt === "string")) &&
    (gateDecision === undefined || isRecord(gateDecision))
  );
}

function validatePresentMetadata(meta: Record<string, unknown>): void {
  const stringFields = ["sourceRun", "beforeHash", "beforeHashNormalized", "backupContent", "acceptedAt"] as const;
  for (const field of stringFields) {
    if (Object.hasOwn(meta, field) && typeof meta[field] !== "string") invalidPresentField(field);
  }
  if (
    Object.hasOwn(meta, "confidence") &&
    (typeof meta.confidence !== "number" ||
      !Number.isFinite(meta.confidence) ||
      meta.confidence < 0 ||
      meta.confidence > 1)
  ) {
    invalidPresentField("confidence");
  }
  if (Object.hasOwn(meta, "review")) {
    const review = meta.review as Record<string, unknown> | null;
    if (
      typeof review !== "object" ||
      review === null ||
      (review.outcome !== "accepted" && review.outcome !== "rejected") ||
      typeof review.decidedAt !== "string" ||
      (review.reason !== undefined && typeof review.reason !== "string") ||
      (review.decidedBy !== undefined && typeof review.decidedBy !== "string")
    ) {
      invalidPresentField("review");
    }
  }
  if (Object.hasOwn(meta, "reviewHistory")) {
    const history = meta.reviewHistory;
    if (!Array.isArray(history) || history.some((entry) => !isReviewHistoryEntry(entry))) {
      invalidPresentField("reviewHistory");
    }
  }
  if (Object.hasOwn(meta, "gateDecision")) {
    const gate = meta.gateDecision as Record<string, unknown> | null;
    if (
      typeof gate !== "object" ||
      gate === null ||
      typeof gate.outcome !== "string" ||
      !Object.hasOwn(GATE_OUTCOMES, gate.outcome) ||
      typeof gate.reason !== "string" ||
      typeof gate.decidedAt !== "string" ||
      (gate.measured !== undefined && (typeof gate.measured !== "number" || !Number.isFinite(gate.measured))) ||
      (gate.contentHash !== undefined && typeof gate.contentHash !== "string") ||
      (gate.gate !== undefined && typeof gate.gate !== "string")
    ) {
      invalidPresentField("gateDecision");
    }
    if (gate.thresholds !== undefined) {
      const thresholds = gate.thresholds as Record<string, unknown> | null;
      if (
        typeof thresholds !== "object" ||
        thresholds === null ||
        [thresholds.maxDiffLines, thresholds.minContentLines].some(
          (value) => value !== undefined && (typeof value !== "number" || !Number.isFinite(value)),
        )
      ) {
        invalidPresentField("gateDecision");
      }
    }
  }
  if (Object.hasOwn(meta, "feedback")) {
    const fix = meta.feedback;
    if (!isRecord(fix) || typeof fix.reason !== "string" || typeof fix.source !== "string") {
      invalidPresentField("feedback");
    }
  }
  if (Object.hasOwn(meta, "acceptedTarget")) {
    const target = meta.acceptedTarget as Record<string, unknown> | null;
    if (
      typeof target !== "object" ||
      target === null ||
      typeof target.bundle !== "string" ||
      !isBundleSlug(target.bundle) ||
      typeof target.ref !== "string" ||
      typeof target.contentHash !== "string"
    ) {
      invalidPresentField("acceptedTarget");
    }
  }
  if (Object.hasOwn(meta, "eligibilitySource") && typeof meta.eligibilitySource !== "string") {
    invalidPresentField("eligibilitySource");
  }
  if (Object.hasOwn(meta, "promotionSource") && typeof meta.promotionSource !== "string") {
    invalidPresentField("promotionSource");
  }
  if (Object.hasOwn(meta, "promotionSourceHash") && typeof meta.promotionSourceHash !== "string") {
    invalidPresentField("promotionSourceHash");
  }
  if (Object.hasOwn(meta, "retirement")) {
    const retirement = meta.retirement as Record<string, unknown> | null;
    if (
      typeof retirement !== "object" ||
      retirement === null ||
      typeof retirement.retiredRef !== "string" ||
      typeof retirement.successorRef !== "string" ||
      typeof retirement.cosine !== "number" ||
      !Number.isFinite(retirement.cosine) ||
      (retirement.judgeLabel !== "duplicate" &&
        retirement.judgeLabel !== "subsumed" &&
        retirement.judgeLabel !== "supersedes") ||
      typeof retirement.judgeReason !== "string" ||
      typeof retirement.retiredContentHash !== "string" ||
      typeof retirement.successorContentHash !== "string" ||
      (retirement.reason !== "duplicate" && retirement.reason !== "subsumed" && retirement.reason !== "superseded")
    ) {
      invalidPresentField("retirement");
    }
  }
  if (Object.hasOwn(meta, "retiredArchive")) {
    const archive = meta.retiredArchive as Record<string, unknown> | null;
    if (
      typeof archive !== "object" ||
      archive === null ||
      !Array.isArray(archive.retired) ||
      archive.retired.length === 0 ||
      archive.retired.some(
        (entry) =>
          !isRecord(entry) ||
          typeof entry.ref !== "string" ||
          entry.ref.length === 0 ||
          typeof entry.handle !== "string" ||
          entry.handle.length === 0,
      )
    ) {
      invalidPresentField("retiredArchive");
    }
  }
  if (Object.hasOwn(meta, "retireAcceptIntent")) {
    const intent = meta.retireAcceptIntent as Record<string, unknown> | null;
    if (typeof intent !== "object" || intent === null || typeof intent.backupContent !== "string") {
      invalidPresentField("retireAcceptIntent");
    }
  }
}

/**
 * Raw SQLite row shape for the `proposals` table.
 *
 * Maps to the shared {@link Proposal} interface.
 * Fields without dedicated columns, including durable revert ownership state,
 * are stored in `metadata_json`; callers that need them should
 * `JSON.parse(row.metadata_json)` (or use {@link proposalRowToProposal}).
 */
export interface ProposalRow {
  id: string;
  bundle_id: string;
  ref: string;
  status: string;
  source: string;
  created_at: string;
  updated_at: string;
  content: string;
  frontmatter_json: string | null;
  metadata_json: string;
}

/**
 * Convert a raw `ProposalRow` to the public `Proposal` shape.
 */
export function proposalRowToProposal(row: ProposalRow, loadLegacyBundles: () => FindLegacyProposalBundle): Proposal {
  if (!["pending", "accepted", "rejected", "reverted"].includes(row.status)) {
    throw new Error(`Proposal row has invalid status: ${row.status}`);
  }
  let frontmatter: Record<string, unknown> | undefined;
  if (row.frontmatter_json !== null) {
    try {
      const parsed: unknown = JSON.parse(row.frontmatter_json);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("Proposal frontmatter_json must contain an object.");
      }
      frontmatter = parsed as Record<string, unknown>;
    } catch (error) {
      throw new Error("Proposal row has invalid frontmatter_json.", { cause: error });
    }
  }

  let meta: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(row.metadata_json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("Proposal metadata_json must contain an object.");
    }
    meta = parsed as Record<string, unknown>;
  } catch (error) {
    throw new Error("Proposal row has invalid metadata_json.", { cause: error });
  }
  // A record an older akm wrote names files: it is read as the current shape, and a command says so once (§0.2 P5).
  // TODO(0.11:reader-conversions): a record that names files is converted in memory; `akm migrate apply` rewrites it
  // (proposalRecords). In 0.11 the repository refuses it, naming `akm migrate apply`.
  const converted = convertLegacyProposalMetadata(meta, row.ref, loadLegacyBundles);
  if (converted.legacy) warnLegacyProposalRecords();
  meta = converted.meta;
  validatePresentMetadata(meta);

  const changes = storedToChanges(meta.changes, row.content);
  // #859: absent proposedTarget (~93% of the real archive's accepted/rejected
  // rows) is envelope metadata that predates this field, not corruption — an
  // already-decided proposal is counted/displayed, never re-applied, so
  // decode tolerates its absence the same way it already tolerates absent
  // `changes`. A *present but malformed* value is still corruption and
  // throws via currentProposalTarget, same as before.
  const proposedTarget = meta.proposedTarget !== undefined ? currentProposalTarget(meta.proposedTarget) : undefined;
  return {
    id: row.id,
    ref: currentProposalRef(row.ref),
    status: row.status as Proposal["status"],
    source: row.source,
    ...(typeof meta.sourceRun === "string" ? { sourceRun: meta.sourceRun } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    payload: {
      content: row.content,
      ...(frontmatter !== undefined ? { frontmatter } : {}),
    },
    changes,
    ...(proposedTarget !== undefined ? { proposedTarget } : {}),
    ...(typeof meta.beforeHash === "string" ? { beforeHash: meta.beforeHash } : {}),
    ...(typeof meta.beforeHashNormalized === "string" ? { beforeHashNormalized: meta.beforeHashNormalized } : {}),
    ...(typeof meta.acceptedAt === "string" ? { acceptedAt: meta.acceptedAt } : {}),
    ...(meta.review !== undefined ? { review: meta.review as Proposal["review"] } : {}),
    ...(meta.reviewHistory !== undefined ? { reviewHistory: meta.reviewHistory as Proposal["reviewHistory"] } : {}),
    ...(typeof meta.confidence === "number" ? { confidence: meta.confidence } : {}),
    ...(meta.gateDecision !== undefined ? { gateDecision: meta.gateDecision as Proposal["gateDecision"] } : {}),
    ...(meta.feedback !== undefined ? { feedback: meta.feedback as Proposal["feedback"] } : {}),
    ...(typeof meta.backupContent === "string" ? { backupContent: meta.backupContent } : {}),
    ...(meta.acceptedTarget !== undefined ? { acceptedTarget: meta.acceptedTarget as Proposal["acceptedTarget"] } : {}),
    ...(typeof meta.eligibilitySource === "string"
      ? { eligibilitySource: meta.eligibilitySource as Proposal["eligibilitySource"] }
      : {}),
    ...(typeof meta.promotionSource === "string" ? { promotionSource: meta.promotionSource } : {}),
    ...(typeof meta.promotionSourceHash === "string" ? { promotionSourceHash: meta.promotionSourceHash } : {}),
    ...(meta.retirement !== undefined ? { retirement: meta.retirement as Proposal["retirement"] } : {}),
    ...(meta.retiredArchive !== undefined ? { retiredArchive: meta.retiredArchive as Proposal["retiredArchive"] } : {}),
    ...(meta.retireAcceptIntent !== undefined
      ? { retireAcceptIntent: meta.retireAcceptIntent as Proposal["retireAcceptIntent"] }
      : {}),
  };
}

/**
 * Convert a public `Proposal` to column values ready for an INSERT/UPDATE.
 * The `bundle_id` comes from the call site (proposals.ts has it in scope).
 */
export function proposalToRowValues(proposal: Proposal, bundleId: string): Omit<ProposalRow, "id"> & { id: string } {
  // Fields that have no dedicated column live in metadata_json.
  const metaObj: Record<string, unknown> = {};
  // #859: `changes` and `proposedTarget` are only enforced as REQUIRED when
  // minting/updating a `pending` proposal — the one status createProposal
  // ever writes, and the one status every real accept/reject transition
  // writes FROM (a pending row always carries the full envelope; see
  // storedToChanges / currentProposalTarget doc comments). Writing a
  // non-pending status (accepted/rejected/reverted) is always a status
  // TRANSITION of an already-persisted proposal, spread-copied from the row
  // this same repository just decoded — for a legacy archived row that
  // never had `changes`/`proposedTarget` to begin with (the pre-envelope
  // shape), re-persisting it unchanged (e.g. `proposal revert` on an old
  // accepted row) must not be blocked by a requirement the row never met.
  // This does NOT weaken validation of a genuinely new proposal: every
  // pending-status write still requires the full envelope, exactly as
  // before.
  if (proposal.status === "pending") {
    if (!Array.isArray(proposal.changes) || proposal.changes.length === 0) {
      throw new Error(`Proposal ${proposal.id} has no file changes.`);
    }
    if (proposal.proposedTarget === undefined) {
      throw new Error(`Proposal ${proposal.id} is missing proposedTarget.`);
    }
  }
  if (
    proposal.changes.some(
      (change) =>
        typeof change.ref !== "string" ||
        change.ref.length === 0 ||
        !["create", "update", "delete"].includes(change.op) ||
        (change.op === "delete" ? change.content !== undefined : typeof change.content !== "string"),
    )
  ) {
    throw new Error(`Proposal ${proposal.id} has invalid file changes.`);
  }
  // An absent key is the legacy shape `storedToChanges` tolerates; an empty array is corruption it refuses.
  if (proposal.changes.length > 0) metaObj.changes = changesToStored(proposal.changes);
  if (proposal.proposedTarget !== undefined) metaObj.proposedTarget = currentProposalTarget(proposal.proposedTarget);
  if (proposal.beforeHash !== undefined) metaObj.beforeHash = proposal.beforeHash;
  if (proposal.beforeHashNormalized !== undefined) metaObj.beforeHashNormalized = proposal.beforeHashNormalized;
  if (proposal.sourceRun !== undefined) metaObj.sourceRun = proposal.sourceRun;
  if (proposal.acceptedAt !== undefined) metaObj.acceptedAt = proposal.acceptedAt;
  if (proposal.review !== undefined) metaObj.review = proposal.review;
  if (proposal.reviewHistory !== undefined) metaObj.reviewHistory = proposal.reviewHistory;
  if (proposal.confidence !== undefined) metaObj.confidence = proposal.confidence;
  if (proposal.gateDecision !== undefined) metaObj.gateDecision = proposal.gateDecision;
  if (proposal.feedback !== undefined) metaObj.feedback = proposal.feedback;
  if (proposal.backupContent !== undefined) metaObj.backupContent = proposal.backupContent;
  if (proposal.acceptedTarget !== undefined) metaObj.acceptedTarget = proposal.acceptedTarget;
  if (proposal.eligibilitySource !== undefined) metaObj.eligibilitySource = proposal.eligibilitySource;
  if (proposal.promotionSource !== undefined) metaObj.promotionSource = proposal.promotionSource;
  if (proposal.promotionSourceHash !== undefined) metaObj.promotionSourceHash = proposal.promotionSourceHash;
  if (proposal.retirement !== undefined) metaObj.retirement = proposal.retirement;
  if (proposal.retiredArchive !== undefined) metaObj.retiredArchive = proposal.retiredArchive;
  if (proposal.retireAcceptIntent !== undefined) metaObj.retireAcceptIntent = proposal.retireAcceptIntent;
  validatePresentMetadata(metaObj);

  return {
    id: proposal.id,
    bundle_id: bundleId,
    ref: currentProposalRef(proposal.ref, true),
    status: proposal.status,
    source: proposal.source,
    created_at: proposal.createdAt,
    updated_at: proposal.updatedAt,
    content: proposal.payload.content,
    frontmatter_json: proposal.payload.frontmatter ? JSON.stringify(proposal.payload.frontmatter) : null,
    metadata_json: JSON.stringify(metaObj),
  };
}

/**
 * Upsert a proposal row. Called by the proposal write path when state.db is
 * the active backend.
 */
export function upsertProposal(db: Database, proposal: Proposal, bundleId: string): void {
  const v = proposalToRowValues(proposal, bundleId);
  db.prepare(`
    INSERT INTO proposals
      (id, bundle_id, ref, status, source, created_at, updated_at, content, frontmatter_json, metadata_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      bundle_id        = excluded.bundle_id,
      ref              = excluded.ref,
      status           = excluded.status,
      source           = excluded.source,
      updated_at       = excluded.updated_at,
      content          = excluded.content,
      frontmatter_json = excluded.frontmatter_json,
      metadata_json    = excluded.metadata_json
  `).run(
    v.id,
    v.bundle_id,
    v.ref,
    v.status,
    v.source,
    v.created_at,
    v.updated_at,
    v.content,
    v.frontmatter_json,
    v.metadata_json,
  );
}

export interface ListStateProposalsOptions {
  bundleId?: string;
  status?: string;
  ref?: string;
  /**
   * Read the proposed content and frontmatter. A list that only shows summaries sets this to `false`, so a queue of
   * hundreds of large proposals is not read in full for every request; the content comes back empty.
   */
  withContent?: boolean;
}

/**
 * List proposals, optionally filtered by bundleId, status, and/or ref.
 *
 * Results are ordered by `created_at ASC` (matching the historical
 * `listProposals()` sort), with `rowid` as a deterministic tiebreak so two
 * proposals created in the same millisecond list in insertion order.
 */
export function listStateProposals(
  db: Database,
  loadLegacyBundles: () => FindLegacyProposalBundle,
  options: ListStateProposalsOptions = {},
): Proposal[] {
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (options.bundleId) {
    conditions.push("bundle_id = ?");
    params.push(options.bundleId);
  }
  if (options.status) {
    conditions.push("status = ?");
    params.push(options.status);
  }
  if (options.ref) {
    conditions.push("ref = ?");
    params.push(options.ref);
  }
  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  const rows = db
    .prepare(
      `SELECT id, bundle_id, ref, status, source, created_at, updated_at,
              ${options.withContent === false ? "'' AS content, '{}' AS frontmatter_json" : "content, frontmatter_json"}, metadata_json
       FROM proposals ${where} ORDER BY created_at ASC, rowid ASC`,
    )
    .all(...(params as SqlValue[])) as ProposalRow[];
  // Per-row skip-and-warn (#858/#859): a single row that fails to parse
  // (invalid ref/status/metadata shape — genuine corruption, distinct from
  // the tolerated legacy-missing-`changes` case in `storedToChanges` above)
  // must not abort the entire list. Every caller of this function reads a
  // multi-row archive; one bad row hiding the rest behind a thrown error is
  // strictly worse than surfacing the well-formed rows plus a warning.
  const proposals: Proposal[] = [];
  for (const row of rows) {
    try {
      proposals.push(proposalRowToProposal(row, loadLegacyBundles));
    } catch (error) {
      // Once per row per process (#898): health alone reads this table several
      // times per invocation.
      const message = toErrorMessage(error);
      warnOnce(
        `unparseable-proposal-row:${row.id}`,
        `[akm] Skipping unparseable proposal row (id=${row.id}, ref=${row.ref}): ${message}`,
      );
    }
  }
  return proposals;
}

/**
 * Look up a single proposal by id, optionally scoped to one stash root.
 * Returns undefined when not found.
 */
export function getStateProposal(
  db: Database,
  loadLegacyBundles: () => FindLegacyProposalBundle,
  id: string,
  bundleId?: string,
): Proposal | undefined {
  const sql = `SELECT id, bundle_id, ref, status, source, created_at, updated_at,
              content, frontmatter_json, metadata_json
       FROM proposals WHERE id = ?${bundleId ? " AND bundle_id = ?" : ""}`;
  const row = (bundleId ? db.prepare(sql).get(id, bundleId) : db.prepare(sql).get(id)) as ProposalRow | undefined;
  return row ? proposalRowToProposal(row, loadLegacyBundles) : undefined;
}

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

/** `(ref, source)` of every proposal, any status, in one stash: no payload is read. */
export function listProposalRefSources(db: Database, bundleId: string): Array<{ ref: string; source: string }> {
  return db.prepare("SELECT ref, source FROM proposals WHERE bundle_id = ?").all(bundleId) as Array<{
    ref: string;
    source: string;
  }>;
}

/**
 * Find PENDING proposal ids in one stash whose id starts with `idPrefix`.
 * Backs the UUID-prefix form of `akm proposal show/accept/... <prefix>` —
 * prefix resolution is deliberately scoped to the live (pending) queue,
 * mirroring the historical behaviour of scanning only the live directory.
 *
 * `%` / `_` / `\` in the prefix are escaped so the LIKE pattern is literal.
 */
export function listStateProposalIdsByPrefix(db: Database, bundleId: string, idPrefix: string): string[] {
  const escaped = escapeLikePattern(idPrefix);
  const rows = db
    .prepare(
      `SELECT id FROM proposals
       WHERE bundle_id = ? AND status = 'pending' AND id LIKE ? ESCAPE '\\'
       ORDER BY id ASC`,
    )
    .all(bundleId, `${escaped}%`) as Array<{ id: string }>;
  return rows.map((r) => r.id);
}

/** Proposals whose proposed or accepted write target names `bundleId`. */
function proposalTargetCount(db: Database, bundleId: string): number {
  return (
    db
      .prepare(
        `SELECT COUNT(*) AS n FROM proposals
         WHERE json_extract(metadata_json, '$.proposedTarget.source') = ?
            OR json_extract(metadata_json, '$.acceptedTarget.bundle') = ?
            OR json_extract(metadata_json, '$.acceptedTarget.source') = ?`,
      )
      .get(bundleId, bundleId, bundleId) as { n: number }
  ).n;
}

/**
 * Preview counterpart of {@link renameProposalsBundleRef} for `akm bundle
 * rename --dry-run`: the same two `WHERE` predicates, read-only.
 */
export function countProposalsForBundleRename(db: Database, oldBundleId: string): { refs: number; targets: number } {
  const prefix = `${oldBundleId}//`;
  const refs = (
    db.prepare(`SELECT COUNT(*) AS n FROM proposals WHERE substr(ref, 1, length(?)) = ?`).get(prefix, prefix) as {
      n: number;
    }
  ).n;
  return { refs, targets: proposalTargetCount(db, oldBundleId) };
}

/**
 * Rewrite every proposal that names `oldBundleId` from `akm bundle rename`
 * (D6): the fully-qualified `ref` column (`<bundle>//conceptId` — an
 * unqualified legacy `ref` resolves against `defaultBundle` at use time and
 * never names a bundle explicitly, so it is left alone), and
 * `metadata_json.proposedTarget.source`, which names the write-target bundle
 * a still-pending proposal would apply to (`resolveRecordedProposalTarget`,
 * `commands/proposal/repository.ts`). Returns how many rows of each were
 * rewritten.
 */
export function renameProposalsBundleRef(
  db: Database,
  oldBundleId: string,
  newBundleId: string,
): { refs: number; targets: number } {
  const prefix = `${oldBundleId}//`;
  return db.transaction(() => {
    const refs = Number(
      db
        .prepare(`UPDATE proposals SET ref = ? || substr(ref, length(?) + 1) WHERE substr(ref, 1, length(?)) = ?`)
        .run(newBundleId, oldBundleId, prefix, prefix).changes,
    );
    // The write-target bundle a pending proposal would apply to, and the one an accepted proposal
    // is bound to (revert refuses a target whose bundle name differs).
    const targets = proposalTargetCount(db, oldBundleId);
    // (`acceptedTarget.source` is the shape an older akm wrote, still read until `akm migrate apply` rewrites it.)
    for (const field of ["proposedTarget.source", "acceptedTarget.bundle", "acceptedTarget.source"]) {
      db.prepare(
        `UPDATE proposals SET metadata_json = json_set(metadata_json, '$.${field}', ?)
         WHERE json_extract(metadata_json, '$.${field}') = ?`,
      ).run(newBundleId, oldBundleId);
    }
    // The refs a proposal's changes and accepted target carry name the bundle too.
    const holders = db
      .prepare(`SELECT id, metadata_json FROM proposals WHERE instr(metadata_json, ?) > 0`)
      .all(`"${prefix}`) as Array<{ id: string; metadata_json: string }>;
    const rename = (ref: unknown): unknown =>
      typeof ref === "string" && ref.startsWith(prefix) ? heldAssetRef(newBundleId, ref.slice(prefix.length)) : ref;
    for (const holder of holders) {
      const meta = JSON.parse(holder.metadata_json) as Record<string, unknown>;
      if (Array.isArray(meta.changes)) {
        meta.changes = meta.changes.map((change: Record<string, unknown>) =>
          typeof change === "object" && change !== null ? { ...change, ref: rename(change.ref) } : change,
        );
      }
      const accepted = meta.acceptedTarget as Record<string, unknown> | undefined;
      if (typeof accepted === "object" && accepted !== null && "ref" in accepted) {
        meta.acceptedTarget = { ...accepted, ref: rename(accepted.ref) };
      }
      const archive = meta.retiredArchive as Record<string, unknown> | undefined;
      if (isRecord(archive) && Array.isArray(archive.retired)) {
        meta.retiredArchive = {
          ...archive,
          retired: archive.retired.map((entry) => (isRecord(entry) ? { ...entry, ref: rename(entry.ref) } : entry)),
        };
      }
      db.prepare("UPDATE proposals SET metadata_json = ? WHERE id = ?").run(JSON.stringify(meta), holder.id);
    }
    return { refs, targets };
  })();
}
