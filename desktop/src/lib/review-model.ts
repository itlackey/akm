// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import type { PostResult } from "./client";
import { nameTitle, typeTitle } from "./format.ts";
import type { Proposal, ProposalDetail, ProposalQueue } from "./types";

export type ReviewQueue = ProposalQueue;
export type ReviewProposal = Proposal | ProposalDetail["proposal"];
export const ageBands = {
  underDay: "Under 1 day",
  underWeek: "1 to 7 days",
  older: "Over 7 days",
  unknown: "Not recorded",
};
export const rejectionChoices = ["Wrong", "Stale", "Duplicate", "Style", "Other"];
/** The outcome classes a chart in Activity links to. */
export const outcomeClasses: Record<string, string> = {
  judge: "Accepted by the judge",
  you: "Accepted by you",
  unknown: "Accepted, decider not recorded",
  rejected: "Rejected",
  reverted: "Reverted",
};
/** The two parts of a ref: "personal//knowledge/laptops/recovery" is that asset in the bundle `personal`. */
export function refParts(ref: string): { asset: string; bundle: string } {
  const at = ref.indexOf("//");
  return at < 0 ? { asset: ref, bundle: "" } : { asset: ref.slice(at + 2), bundle: ref.slice(0, at) };
}
/** What an asset is and where, as Library says it: "Knowledge in personal", then its folder where that says more. */
export function conceptLocation(ref: string, type?: string | null): string {
  const { asset, bundle } = refParts(ref);
  const folders = asset.split("/").slice(0, -1);
  const kind = typeTitle(type || (folders[0] ?? ""));
  return [[kind, bundle].filter(Boolean).join(" in "), folders.length > 1 ? folders.join("/") : ""]
    .filter(Boolean)
    .join(", ");
}
/** How a change came to be, from the word akm keeps for it. A word Desktop does not know stays as it is. */
export function changeSource({ source, ownChange }: { source: string; ownChange?: boolean }): string {
  // What a person did themselves has the source word of a suggestion.
  if (ownChange) return source === "feedback" ? "Corrected by hand" : "Archived by hand";
  return changeSources[source] ?? nameTitle(source);
}
const changeSources: Record<string, string> = {
  propose: "Suggested by an agent",
  extract: "Found in an agent session",
  feedback: "Correction from feedback",
  reflect: "Rewritten in an improve run",
  distill: "Learned in an improve run",
  consolidate: "Drawn from a memory in an improve run",
  "consolidate-pair": "Duplicate found in an improve run",
  "schema-repair": "Repaired in an improve run",
};
/** What became of a decided change, on one line: "Accepted", "Rejected, stale", "Rejected, wrong: the port is 5433". */
export function outcomeLine(status: string, reason: string): string {
  if (status !== "rejected" || !reason) return changeStatus(status);
  const choice = rejectionChoices.find((one) => reason === one || reason.startsWith(`${one}: `));
  const details = choice ? reason.slice(choice.length + 2) : reason;
  return [`Rejected${choice && choice !== "Other" ? `, ${choice.toLowerCase()}` : ""}`, details]
    .filter(Boolean)
    .join(": ");
}
/**
 * Why akm does not accept a change that is out of date, and whether editing the asset is a way on; null when it is not
 * out of date.
 */
export function outOfDate({ proposal, diff }: ProposalDetail): { why: string; edit: boolean } | null {
  if (!proposal.stale) return null;
  const since = "after this change was suggested, so akm does not accept it.";
  if (proposal.isRetire) return { why: `The asset, or the one that replaces it, was changed ${since}`, edit: false };
  if (diff?.isNew) return { why: `The asset was removed ${since}`, edit: false };
  const added = proposal.changes[0]?.op === "create";
  return { why: `${added ? "An asset with this name was added" : "The asset was changed"} ${since}`, edit: true };
}
export function rejectionReason(choice: string, details: string): string {
  return [choice, details.trim()].filter(Boolean).join(": ");
}
/** What a rejection still needs, and at which field; null when it has a reason. */
export function rejectionError(choice: string, details: string): { field: "choice" | "details"; text: string } | null {
  if (!choice && !details.trim()) return { field: "choice", text: "Choose a reason, or write one below." };
  if (choice === "Other" && !details.trim()) return { field: "details", text: "Write the reason." };
  if (rejectionReason(choice, details).length > 2000)
    return { field: "details", text: "The reason can be at most 2,000 characters." };
  return null;
}
/** It is in Recent decisions; a change that waits is in the other tab. */
export const isDecided = ({ proposal }: ProposalDetail) => proposal.status !== "pending";
/** What Review's `load` depends on, to run it again where the address stays: `invalidate(REVIEW)`. */
export const REVIEW = "akm:review";
/** What the address can narrow the list by. */
export const LIST_FILTERS = ["source", "age", "week", "class"];
export const proposalPath = (id: string) => `/proposals/${encodeURIComponent(id)}` as const;
export function proposalHref(id: string, query: URLSearchParams): string {
  const params = new URLSearchParams(query);
  params.delete("id");
  return `/review${id ? `/${encodeURIComponent(id)}` : ""}${params.size ? `?${params}` : ""}`;
}
/** The page in Activity that a chart's link came from, when the address names one. */
export function activityReturn(value: string | null): string | null {
  return value && /^\/activity\/insights(?:\?|$)/.test(value) ? value : null;
}
export function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}
export function rows(value: unknown): Record<string, unknown>[] {
  return Array.isArray(value) ? value.map(record) : [];
}
export function text(value: unknown, fallback = "Not recorded"): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : fallback;
}
/** Why a proposal was made, as far as it is on record: its own reason, a retirement's judge reason, or the quality judge's sentence. */
export function proposalReason(p: ReviewProposal): string {
  const retirement = record(p.retirement);
  return (
    text(record(p).reason, "") ||
    (p.retirement ? text(retirement.judgeReason, "") : "") ||
    (p.gateDecision?.judgeReason ?? "")
  );
}
/** What to say when an accept was not saved to Git history although it should have been; "" otherwise. */
export function commitFailure(value: unknown): string {
  const commit = record(value);
  return commit.committed === false && commit.reason === "failed"
    ? `Not saved to Git history: ${text(commit.error, "the commit failed")}.`
    : "";
}
/** What a reviewer has to know about accepted changes beyond that they were accepted, each said once. */
export function acceptWarnings(receipts: unknown[]): string[] {
  const said = receipts.map(record).flatMap((receipt) => {
    const warnings = Array.isArray(receipt.warnings) ? receipt.warnings.map((warning) => text(warning, "")) : [];
    return [...warnings, commitFailure(receipt.commit)];
  });
  return [...new Set(said.filter(Boolean))];
}
/** What each status is called. */
export const changeStatus = (status: string): string =>
  ({ pending: "Waiting", accepted: "Accepted", rejected: "Rejected", reverted: "Reverted" })[status] ?? status;
/** The text cut to `max` characters with an ellipsis when it is longer. */
export function clip(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max - 1).trimEnd()}…` : value;
}

// ── Deciding and moving on ───────────────────────────────────────────────────────────────────────────────────────

/** What a decision attempt came to: nothing written, or written (with the refresh that followed, which may have failed). */
export type DecisionOutcome<T> =
  | { status: "failed"; error: unknown }
  | { status: "decided"; result: T; refreshError?: string };

/**
 * Run a decision's write, then the refresh of what it changed. A write that fails changed nothing: the caller keeps the
 * proposal and the reviewer's input. A write that succeeded and a refresh that failed is a recorded decision: the caller
 * must not invite the same decision again.
 */
export async function settleDecision<T>(
  write: () => Promise<T>,
  refresh: (result: T) => Promise<void>,
): Promise<DecisionOutcome<T>> {
  let result: T;
  try {
    result = await write();
  } catch (error) {
    return { status: "failed", error };
  }
  try {
    await refresh(result);
    return { status: "decided", result };
  } catch (e) {
    return { status: "decided", result, refreshError: errorMessage(e) };
  }
}
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The proposal to review after `from` was decided, in the queue's own order. `order` is the ids as shown before the
 * decision, `decided` the ids that left the pending queue, `reloaded` the queue as fetched afterwards (the fetch is
 * limited, so it can hold proposals `order` never showed). First choice is the next proposal after `from` that is
 * still pending; past the end of what was shown, the first proposal the reload added; then, wrapping, the first
 * remaining one of `order`. "" means no proposal remains in this queue.
 */
export function nextAfterDecision(
  order: string[],
  decided: Iterable<string>,
  from: string,
  reloaded: string[],
): string {
  const gone = new Set(decided);
  const still = new Set(reloaded);
  const left = (id: string) => !gone.has(id) && still.has(id);
  const at = order.indexOf(from);
  const after = order.slice(at + 1).find(left);
  if (after) return after;
  const shown = new Set(order);
  const added = reloaded.find((id) => !shown.has(id) && !gone.has(id));
  if (added) return added;
  return order.slice(0, Math.max(at, 0)).find(left) ?? reloaded.find((id) => !gone.has(id)) ?? "";
}

/**
 * `queue` without the decided proposals, its counts moved with them, so rows, counts and progress change in one step
 * before the reload confirms them.
 */
export function withoutDecided(queue: ReviewQueue, decided: Iterable<string>): ReviewQueue {
  const gone = new Set(decided);
  const removed = queue.proposals.filter((p) => gone.has(p.id));
  const bySource = { ...queue.bySource };
  for (const p of removed) bySource[p.source] = Math.max(0, (bySource[p.source] ?? 0) - 1);
  return {
    ...queue,
    proposals: queue.proposals.filter((p) => !gone.has(p.id)),
    totalCount: Math.max(0, queue.totalCount - removed.length),
    ...(queue.fullCount === undefined ? {} : { fullCount: Math.max(0, queue.fullCount - removed.length) }),
    bySource,
  };
}

/**
 * The queue is finished only when no pending proposal matches the filters. A fetch holds at most its limit, so an empty
 * list with a positive `totalCount` is a queue to refill, not a finished one.
 */
export function queueState(queue: Pick<ProposalQueue, "proposals" | "totalCount">): "finished" | "refill" | "open" {
  if (queue.proposals.length > 0) return "open";
  return queue.totalCount > 0 ? "refill" : "finished";
}

/** What a batch left: the ids it decided, the failures with their reasons, and the selection that remains (the failures). */
export interface BatchOutcome {
  done: string[];
  failed: Array<{ id: string; error: string; code?: string }>;
  selected: string[];
}
/** An id the result does not mention was not reported decided, so it stays selected as a failure. */
export function batchOutcome(
  ids: string[],
  result: Pick<PostResult<"/proposals/accept" | "/proposals/reject">, "results">,
): BatchOutcome {
  const byId = new Map((result.results ?? []).map((r) => [r.id, r]));
  const done: string[] = [];
  const failed: BatchOutcome["failed"] = [];
  for (const id of ids) {
    const r = byId.get(id);
    if (r?.ok) done.push(id);
    else {
      failed.push({
        id,
        error: r?.error ?? "akm did not report a result for this change.",
        ...(r?.code ? { code: r.code } : {}),
      });
    }
  }
  return { done, failed, selected: failed.map((f) => f.id) };
}

/** How a toast names what was done: "restore laptop accepted". */
export const decided = { accept: "accepted", reject: "rejected", revert: "reverted", reopen: "waiting again" };
export type Decision = keyof typeof decided;
