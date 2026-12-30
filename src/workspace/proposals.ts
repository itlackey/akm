// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Proposals: the review queue, one proposal with its capped diff, the decisions, and the recent changes. */

import { diffLoadedProposal, type ProposalDiff } from "../commands/proposal/accept";
import { formatNewAssetDiff, formatRetireDiff, formatUnifiedDiff } from "../commands/proposal/diff-format";
import {
  akmProposalAccept,
  akmProposalAcceptMany,
  akmProposalReject,
  akmProposalReopen,
  akmProposalRevert,
  type ProposalAcceptResult,
} from "../commands/proposal/proposal";
import { getStateProposal, listStateProposals } from "../commands/proposal/read-records";
import { resolveProposalIdIn } from "../commands/proposal/repository";
import { isStaleProposal } from "../commands/proposal/revert";
import { proposalContainsSensitiveContent } from "../commands/proposal/sensitive-content";
import { validateProposal } from "../commands/proposal/validators/proposals";
import { typeForStashDir } from "../core/asset/asset-placement";
import { parseBundleRef } from "../core/asset/asset-ref";
import { parseFrontmatter } from "../core/asset/frontmatter";
import { entryTitle, type IndexDocument } from "../core/asset/index-document";
import { parseMarkdownToc } from "../core/asset/markdown";
import { stateBundleId } from "../core/bundle-at-dir";
import { resolveStashDir } from "../core/common";
import { loadConfig } from "../core/config/config";
import { AkmError, ConfigError, NotFoundError, UsageError } from "../core/errors";
import { resolveWriteTarget } from "../core/write-source";
import { readUsableIndex } from "../indexer/index-readiness";
import {
  isOwnChange,
  isRetireProposal,
  type Proposal,
  proposalPreviewContent,
  proposalWaitingSince,
} from "../proposals/proposal-types";
import { readRecentCommits } from "../sources/providers/git-read";
import { findEntryIdByRef, getEntriesByIds } from "../storage/repositories/index-entries-repository";
import { classifyOutcome, decidedAt, weekOf } from "./derive";
import { frontmatter } from "./frontmatter";
import { interactive } from "./lease";
import { PROPOSAL_AGE_BANDS, proposalAgeBand, proposalBacklog } from "./metrics";
import { capSide, clampLimit, stateDbUnavailable, withReadonlyStateDb } from "./readers";

const MAX_REJECT_REASON = 2000;
const MAX_BATCH_IDS = 200;

export interface ListInput {
  /** `pending` (default) or `recent` (accepted, rejected or reverted). */
  status?: string;
  source?: string;
  age?: string;
  /** The proposals decided in one ISO week (`YYYY-MM-DD`, a Monday). */
  week?: string;
  /** One outcome class: judge, you, unknown, rejected or reverted. */
  class?: string;
  limit?: number;
}

/** The indexed assets of these refs, by ref. */
export function indexedAssets(refs: readonly string[]): Map<string, IndexDocument> {
  const assets = new Map<string, IndexDocument>();
  try {
    readUsableIndex((db) => {
      const found = new Map<number, string>();
      for (const ref of refs) {
        const id = parseBundleRef(ref).bundle === undefined ? undefined : findEntryIdByRef(db, ref);
        if (id !== undefined) found.set(id, ref);
      }
      for (const row of getEntriesByIds(db, [...found.keys()])) assets.set(found.get(row.id)!, row.entry);
    }, undefined);
  } catch (error) {
    // An index this akm cannot open only costs the names: the queue and the result of a decision come from state.db.
    if (!(error instanceof ConfigError)) throw error;
  }
  return assets;
}

/** The title in the text a proposal holds: frontmatter `title`, else the first top-level heading. */
function proposedTitle(proposal: Proposal): string | null {
  // A retirement proposes no text; its accept kept the text it archived.
  const text = isRetireProposal(proposal) ? (proposal.backupContent ?? "") : proposalPreviewContent(proposal);
  const { title } = parseFrontmatter(text).data;
  if (typeof title === "string" && title) return title;
  return parseMarkdownToc(text).headings.find((heading) => heading.level === 1)?.text ?? null;
}

/**
 * What the proposal's asset calls itself and its type. The index names an asset as Search does; the proposal's own text
 * names one that is not there: a new asset, or an archived one. `read` gives the proposal with its text.
 */
function assetName(proposal: Proposal, indexed: IndexDocument | undefined, read = () => proposal) {
  const head = parseBundleRef(proposal.ref).conceptId.split("/")[0] ?? "";
  return {
    title: proposalContainsSensitiveContent(proposal)
      ? null
      : ((indexed && entryTitle(indexed)) ?? proposedTitle(read())),
    type: indexed?.type ?? typeForStashDir(head) ?? null,
  };
}

function summary(proposal: Proposal, name = assetName(proposal, indexedAssets([proposal.ref]).get(proposal.ref))) {
  const retirement = proposal.retirement;
  return {
    id: proposal.id,
    source: proposal.source,
    ownChange: isOwnChange(proposal),
    ref: proposal.ref,
    ...name,
    status: proposal.status,
    createdAt: proposal.createdAt,
    updatedAt: proposal.updatedAt,
    waitingSince: proposalWaitingSince(proposal),
    // A reverted proposal is dated by its accept, as the impact figures are.
    decidedAt: proposal.status === "pending" ? null : decidedAt(proposal),
    confidence: proposal.confidence ?? null,
    gateDecision: proposal.gateDecision ?? null,
    review: proposal.review ?? null,
    isRetire: isRetireProposal(proposal),
    // An accepted change can be undone when accept kept a backup of what it replaced; a created asset has none.
    revertable: proposal.status === "accepted" && typeof proposal.backupContent === "string",
    // Who decided: the judge ("triage"), a person, or unknown for a decision recorded before decidedBy existed.
    decider: proposal.review?.decidedBy ?? null,
    retirement: retirement
      ? {
          retiredRef: retirement.retiredRef,
          successorRef: retirement.successorRef,
          reason: retirement.reason,
          judgeLabel: retirement.judgeLabel,
          judgeReason: retirement.judgeReason,
          cosine: retirement.cosine,
          onlyInRetired: retirement.onlyInRetired ?? [],
          onlyInSuccessor: retirement.onlyInSuccessor ?? [],
          continuityRisk: retirement.continuityRisk ?? null,
        }
      : null,
  };
}

const RECENT_STATUSES = new Set(["accepted", "rejected", "reverted"]);

export function list(input: ListInput = {}) {
  const status = input.status || "pending";
  if (status !== "pending" && status !== "recent") {
    throw new UsageError(`Invalid status "${status}". Expected pending or recent.`, "INVALID_FLAG_VALUE");
  }
  const limit = clampLimit(input.limit, 100);
  const source = input.source || "";
  const age = input.age || "";
  if (age && !PROPOSAL_AGE_BANDS.some((band) => band === age)) {
    throw new UsageError("Invalid proposal age band.", "INVALID_FLAG_VALUE");
  }
  // Drill-down from a chart: the proposals decided in one ISO week (`week=YYYY-MM-DD`, a Monday) or of one outcome class.
  const week = input.week || "";
  if (week && !/^\d{4}-\d{2}-\d{2}$/.test(week)) throw new UsageError("Invalid week.", "INVALID_FLAG_VALUE");
  const outcome = input.class || "";
  if (outcome && !["judge", "you", "unknown", "rejected", "reverted"].includes(outcome))
    throw new UsageError("Invalid outcome class.", "INVALID_FLAG_VALUE");
  const now = Date.now();
  return (
    withReadonlyStateDb((db) => {
      // A list shows summaries, so the proposed content is not read, but for the title of an asset that is not indexed.
      const all = listStateProposals(db, {
        bundleId: stateBundleId(resolveStashDir()),
        withContent: false,
        ...(status === "pending" ? { status } : {}),
      });
      const picked =
        status === "pending"
          ? all.sort((a, b) => Date.parse(proposalWaitingSince(a)) - Date.parse(proposalWaitingSince(b)))
          : all
              .filter((p) => RECENT_STATUSES.has(p.status))
              .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
      const bySource: Record<string, number> = {};
      for (const proposal of picked) bySource[proposal.source] = (bySource[proposal.source] ?? 0) + 1;
      const filtered = picked.filter(
        (p) =>
          (!source || p.source === source) &&
          (!age || proposalAgeBand(p, now) === age) &&
          (!week || weekOf(decidedAt(p)) === week) &&
          (!outcome || classifyOutcome(p) === outcome),
      );
      const shown = filtered.slice(0, limit);
      const assets = indexedAssets(shown.map((p) => p.ref));
      return {
        available: true as const,
        status,
        totalCount: filtered.length,
        fullCount: picked.length,
        bySource,
        backlog: proposalBacklog(picked, now),
        proposals: shown.map((p) =>
          summary(
            p,
            assetName(p, assets.get(p.ref), () => getStateProposal(db, p.id) ?? p),
          ),
        ),
      };
    }, null) ?? stateDbUnavailable()
  );
}

/**
 * What an accept changed, from the backup and the content it recorded. The file holds the accepted text now, so a
 * comparison with the file would show no change. `existing` is `null` where the change created the asset (`isNew`), and
 * where an old record kept no backup.
 */
function acceptedDiff(proposal: Proposal): ProposalDiff {
  const existing = proposal.backupContent ?? null;
  if (isRetireProposal(proposal)) {
    const unified = formatRetireDiff(proposal.ref, existing, proposal.retirement?.successorRef);
    return { existing, proposed: "", unified, isNew: false };
  }
  const proposed = proposalPreviewContent(proposal);
  return {
    existing,
    proposed,
    unified:
      existing === null
        ? formatNewAssetDiff(proposal.ref, proposed)
        : formatUnifiedDiff(existing, proposed, proposal.ref),
    isNew: existing === null && proposal.changes[0]?.op === "create",
  };
}

/**
 * The frontmatter of an asset that a change adds or archives, for a reader that shows its one version as a document;
 * null for a file that is not Markdown, and where its bundle cannot say.
 */
function documentFrontmatter(ref: string, targetPath: string | null, content: string | null) {
  if (content === null || (targetPath !== null && !targetPath.endsWith(".md"))) return null;
  const { bundle = "", conceptId } = parseBundleRef(ref);
  try {
    const { bodyStart, entries } = frontmatter({ bundle, path: `${conceptId}.md`, content });
    return { bodyStart, entries };
  } catch (error) {
    if (error instanceof AkmError) return null;
    throw error;
  }
}

/**
 * The diff for the detail view: akm's unified text plus both sides, so the client can line them up itself.
 * `before`/`after` come from the same read as `unified`: the asset and the proposal ({@link diffLoadedProposal}), or
 * what was recorded once it was accepted ({@link acceptedDiff}). They are `null` for a retire
 * proposal (the file leaves, nothing is proposed) and, with `redacted`, for an env or secret target.
 */
function proposalDiffView(proposal: Proposal, sensitive: boolean) {
  const accepted = proposal.status === "accepted" || proposal.status === "reverted";
  const result = accepted ? acceptedDiff(proposal) : diffLoadedProposal(loadConfig(), proposal);
  const base = { isNew: result.isNew, targetPath: result.targetPath ?? null };
  if (sensitive) {
    return {
      unified: "Env and secret values are never shown in the UI.",
      ...base,
      before: null,
      after: null,
      truncated: false,
      redacted: true,
      document: null,
    };
  }
  if (isRetireProposal(proposal)) {
    const document = documentFrontmatter(proposal.ref, base.targetPath, result.existing);
    return { unified: result.unified, ...base, before: null, after: null, truncated: false, redacted: false, document };
  }
  const before = capSide(result.existing);
  const after = capSide(result.proposed);
  return {
    unified: result.unified,
    ...base,
    before: before.text,
    after: after.text,
    truncated: before.truncated || after.truncated,
    redacted: false,
    document:
      base.isNew && !after.truncated ? documentFrontmatter(proposal.ref, base.targetPath, result.proposed) : null,
  };
}

export function get(input: { id: string }) {
  const { id } = input;
  const detail = withReadonlyStateDb((db) => {
    const proposal = resolveProposalIdIn(db, resolveStashDir(), id);
    const sensitive = proposalContainsSensitiveContent(proposal);
    let diff: ReturnType<typeof proposalDiffView> | null = null;
    let diffError: string | null = null;
    let stale = false;
    try {
      diff = proposalDiffView(proposal, sensitive);
      stale = isStaleProposal(loadConfig(), proposal);
    } catch (error) {
      diffError = error instanceof Error ? error.message : String(error);
    }
    // Content lives in the diff, the backup of an accepted change included; the accept intent is internal.
    const { backupContent: _backup, retireAcceptIntent: _intent, payload, changes, retirement, ...rest } = proposal;
    const successor = retirement && indexedAssets([retirement.successorRef]).get(retirement.successorRef);
    return {
      proposal: {
        ...summary(proposal),
        ...rest,
        stale,
        retirement: retirement ? { ...retirement, successorTitle: (successor && entryTitle(successor)) ?? null } : null,
        payload: { frontmatter: sensitive ? null : (payload.frontmatter ?? null) },
        changes: changes.map((change) => ({ op: change.op, ref: change.ref })),
      },
      validation: sensitive ? null : validateProposal(proposal),
      diff,
      diffError,
    };
  }, null);
  if (!detail) throw new NotFoundError(`Proposal "${id}" not found: state.db is not available.`, "PROPOSAL_NOT_FOUND");
  return detail;
}

export async function recentChanges(input: { limit?: number; bundle?: string } = {}) {
  const limit = clampLimit(input.limit);
  const target = resolveWriteTarget(loadConfig(), input.bundle || undefined, { requireWritable: false });
  const root = target.source.path;
  const read = root === undefined ? null : await readRecentCommits(root, limit);
  return {
    bundle: target.source.name,
    ...(root === undefined ? {} : { path: root }),
    git: read !== null,
    commits: read?.commits ?? [],
    ...(read?.error ? { error: read.error } : {}),
  };
}

// ── Decisions ────────────────────────────────────────────────────────────────

function acceptedView(result: ProposalAcceptResult) {
  return { ...result, proposal: summary(result.proposal) };
}

function rejectReason(reason: unknown): string {
  if (typeof reason !== "string" || reason.trim() === "") {
    throw new UsageError('A rejection needs a reason: {"reason": "..."}.', "MISSING_REQUIRED_ARGUMENT");
  }
  const trimmed = reason.trim();
  if (trimmed.length > MAX_REJECT_REASON) {
    throw new UsageError(`The reason is too long (${trimmed.length} characters; at most ${MAX_REJECT_REASON}).`);
  }
  return trimmed;
}

function batchIds(ids: unknown): string[] {
  if (!Array.isArray(ids) || ids.length === 0 || ids.length > MAX_BATCH_IDS) {
    throw new UsageError(`"ids" must be a list of 1 to ${MAX_BATCH_IDS} proposal ids.`, "MISSING_REQUIRED_ARGUMENT");
  }
  for (const id of ids) {
    if (typeof id !== "string" || id.trim() === "" || id.length > 200) {
      throw new UsageError('Every entry of "ids" must be a non-empty proposal id string.');
    }
  }
  return [...new Set((ids as string[]).map((id) => id.trim()))];
}

/** Accept one proposal exactly as `akm proposal accept` does; the result carries the commit it made, or why none. */
export async function accept(input: { id: string }) {
  return interactive("ui-proposal-accept", async () => acceptedView(await akmProposalAccept({ id: input.id })));
}

export async function reject(input: { id: string; reason: string }) {
  const reason = rejectReason(input.reason);
  return interactive("ui-proposal-reject", async () => {
    const result = await akmProposalReject({ id: input.id, reason });
    return { ...result, proposal: summary(result.proposal) };
  });
}

export async function revert(input: { id: string }) {
  return interactive("ui-proposal-revert", async () => {
    const result = await akmProposalRevert({ id: input.id });
    return { ...result, proposal: summary(result.proposal) };
  });
}

export async function reopen(input: { id: string }) {
  return interactive("ui-proposal-reopen", async () => {
    const [result] = await akmProposalReopen({ ids: [input.id] });
    if (!result) throw new UsageError("The proposal was not reopened.");
    return { ...result, proposal: summary(result.proposal) };
  });
}

/** One shared reason; each proposal is decided on its own, so one failure leaves the rest rejected. */
export async function rejectMany(input: { ids: string[]; reason: string }) {
  const ids = batchIds(input.ids);
  const reason = rejectReason(input.reason);
  return interactive("ui-proposal-reject", async () => {
    const results: Array<
      | { ok: true; id: string; ref: string; proposal: ReturnType<typeof summary> }
      | { ok: false; id: string; error: string; code: string }
    > = [];
    for (const id of ids) {
      try {
        const result = await akmProposalReject({ id, reason });
        results.push({ ok: true, id: result.id, ref: result.ref, proposal: summary(result.proposal) });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        results.push({
          ok: false,
          id,
          error: message,
          code: error instanceof AkmError ? error.code : "INTERNAL_ERROR",
        });
      }
    }
    const rejected = results.filter((r) => r.ok).length;
    return { rejected, failed: results.length - rejected, results };
  });
}

export async function acceptMany(input: { ids: string[] }) {
  const ids = batchIds(input.ids);
  return interactive("ui-proposal-accept", async () => {
    const results = await akmProposalAcceptMany({ ids });
    const accepted = results.filter((r): r is ProposalAcceptResult => r.ok);
    return {
      accepted: accepted.length,
      failed: results.length - accepted.length,
      results: results.map((r) => (r.ok ? acceptedView(r) : { ...r, code: r.code ?? "ACCEPT_FAILED" })),
    };
  });
}
