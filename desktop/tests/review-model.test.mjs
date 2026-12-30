// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  acceptWarnings,
  activityReturn,
  batchOutcome,
  changeSource,
  clip,
  conceptLocation,
  nextAfterDecision,
  outcomeLine,
  outOfDate,
  proposalHref,
  proposalReason,
  queueState,
  rejectionError,
  rejectionReason,
  settleDecision,
  withoutDecided,
} from "../src/lib/review-model.ts";
import { buildDiff } from "../src/lib/ui/diff.js";
import { diffSection } from "../src/lib/ui/diff-view.js";

test("review helpers preserve route filters and bound composed rejection reasons", () => {
  const params = new URLSearchParams("source=reflect&age=older&id=ignored");
  const href = proposalHref("id/with space", params);
  assert.equal(href, "/review/id%2Fwith%20space?source=reflect&age=older");
  assert.equal(rejectionReason("Stale", "  verify target  "), "Stale: verify target");
  assert.equal(rejectionError("Stale", ""), null);
  assert.equal(rejectionError("", "Not the port we use."), null);
  assert.deepEqual(rejectionError("", " "), { field: "choice", text: "Choose a reason, or write one below." });
  assert.equal(rejectionError("Other", "").field, "details");
  assert.match(rejectionError("Wrong", "a".repeat(2000)).text, /2,000/);
  // An accept says nothing about Git unless the commit it should have made failed; a batch says each thing once.
  const saved = { ok: true, commit: { committed: true, sha: "1234567890" } };
  assert.deepEqual(acceptWarnings([saved, { ok: true, commit: { committed: false, reason: "not-git" } }]), []);
  const failed = {
    ok: true,
    warnings: ["Clean-up failed."],
    commit: { committed: false, reason: "failed", error: "disk full" },
  };
  assert.deepEqual(acceptWarnings([failed, saved, failed]), [
    "Clean-up failed.",
    "Not saved to Git history: disk full.",
  ]);
  assert.equal(proposalReason({ id: "p", gateDecision: { outcome: "deferred", reason: "distill-review" } }), "");
  assert.equal(
    proposalReason({
      id: "p",
      gateDecision: { outcome: "deferred", reason: "distill-review", judgeReason: "Weakest: grounding." },
    }),
    "Weakest: grounding.",
  );
  assert.equal(
    proposalReason({ id: "p", reason: "Own reason.", gateDecision: { outcome: "x", judgeReason: "Judge." } }),
    "Own reason.",
  );
  assert.equal(activityReturn("/activity/insights?window=90d"), "/activity/insights?window=90d");
  assert.equal(activityReturn("https://example.com"), null);
  assert.equal(activityReturn("/activity/insights-not-a-route"), null);
  assert.equal(activityReturn("/library/search"), null);
});

test("upstream diff retains alignment, changed-word marks, escaping and safety fallbacks", () => {
  const before = Array.from({ length: 30 }, (_, i) => `Evidence line ${i}: preserve source`).join("\n");
  const after = before.replace("line 15: preserve", "line 15: verify");
  const model = buildDiff(before, after);
  assert.equal(model.added, 1);
  assert.equal(model.removed, 1);
  assert.ok(model.parts.some((p) => p.type === "gap"));
  assert.ok(model.rows.some((r) => r.left?.marks?.some(([, changed]) => changed)));
  const view = diffSection({ before, after, unified: "", truncated: false });
  assert.deepEqual([view.compared, view.added, view.removed], [true, 1, 1]);
  assert.match(view.markup.text, /class="dcol inline"/);
  assert.doesNotMatch(view.markup.text, /class="sbs"/);
  assert.match(view.markup.text, /data-gap/);
  // Side by side, both versions lie on the same rows: the heading, then one row for each line or closed run.
  const sides = diffSection({ before, after }, { before: "Before", after: "After" }, "side").markup.text;
  assert.match(sides, /class="sbs" style="--rows: 10"/);
  assert.match(sides, /aria-label="Before"[\s\S]*aria-label="After"/);
  assert.equal(sides.split('class="drow').length - 1, 18);
  // A run of unchanged lines the reader opened stays open in either layout.
  const opened = diffSection({ before, after }, undefined, "side", new Set([0])).markup.text;
  assert.match(opened, /Evidence line 0:/);
  const added = diffSection({ before: null, after: "# New asset" });
  assert.deepEqual([added.compared, added.added, added.removed], [false, 1, 0]);
  assert.match(added.markup.text, /class="dcol inline"/);
  // An asset that is archived leaves as it is: its lines with their numbers, without the header lines of a patch.
  const leaves = diffSection({
    before: null,
    after: null,
    unified: "--- p//k/a (existing)\n+++ /dev/null (retired: archived)\n@@ 1,3 0,0 @@\n----\n-title: A\n-<b>",
  });
  assert.deepEqual([leaves.compared, leaves.added, leaves.removed], [false, 0, 3]);
  assert.doesNotMatch(leaves.markup.text, /dev\/null|@@|<b>/);
  assert.match(leaves.markup.text, /class="ln">1<\/span>.*class="code">---</);
  const malicious = diffSection({
    before: "same <script>bad()</script>",
    after: "same <img onerror=bad()>",
    unified: "",
  });
  assert.doesNotMatch(malicious.markup.text, /<script>|<img /);
  const redacted = diffSection({
    before: "PRIVATE-SOURCE",
    after: "PRIVATE-SOURCE",
    redacted: true,
    unified: "Sensitive source hidden.",
  });
  assert.doesNotMatch(redacted.markup.text, /PRIVATE-SOURCE/);
  const truncated = diffSection({
    before: "INCOMPLETE-SIDE",
    after: "INCOMPLETE-SIDE",
    truncated: true,
    unified: "@@ safe summary @@",
  });
  assert.doesNotMatch(truncated.markup.text, /INCOMPLETE-SIDE/);
  assert.match(truncated.markup.text, /plain diff is shown/);
});

test("in prose an edited line is one line with its words struck out and put in; a rewritten one is the old and the new", () => {
  const section = (before, after, prose = true) =>
    diffSection({ before, after }, undefined, "inline", new Set(), prose).markup.text;
  const edit = ["Readers open the page and see the plan.", "Readers open the page and see the <b>new plan."];
  const one = section(...edit);
  assert.equal(one.split('class="drow').length - 1, 1);
  assert.match(one, /class="drow mod"/);
  assert.match(one, /<ins><span class="sr-only">Added: <\/span>[^<]*&lt;b&gt;new/);
  // Taking the marks out gives each version back, whatever was struck out or put in.
  const plain = (text) =>
    text.replace(/<span class="(?:ln|sign|sr-only)"[^>]*>[^<]*<\/span>/g, "").replace(/<[^>]*>/g, "");
  for (const [before, after] of [
    edit,
    ["The key is kept for a day; known fault.", "The key is kept for two days. The fault is fixed."],
    ["a b c d e f g h", "a x c d e f y h"],
  ]) {
    const markup = section(before, after);
    if (!markup.includes("drow mod")) continue;
    assert.equal(plain(markup.replace(/<ins>.*?<\/ins>/g, "")).trim(), before);
    assert.equal(
      plain(markup.replace(/<del>.*?<\/del>/g, "")).trim(),
      after.replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    );
  }
  assert.doesNotMatch(section("Nothing here is like it.", "Completely other words."), /drow mod/);
  assert.doesNotMatch(section(...edit, false), /drow mod/);
});

test("queue locations say type and bundle as Library does, and tell same-named concepts apart by folder", () => {
  assert.equal(conceptLocation("personal//knowledge/recovery", "knowledge"), "Knowledge in personal");
  assert.equal(conceptLocation("personal//memories/recovery", "memory"), "Memory in personal");
  assert.equal(
    conceptLocation("personal//knowledge/laptops/recovery", "knowledge"),
    "Knowledge in personal, knowledge/laptops",
  );
  // Without a type from akm, the ref's folder says it.
  assert.equal(conceptLocation("personal//knowledge/recovery"), "Knowledge in personal");
  assert.equal(conceptLocation("personal//recovery"), "personal");
  assert.equal(conceptLocation("knowledge/recovery"), "Knowledge");
});

test("the source of a change is said in words, and one Desktop does not know stays readable", () => {
  assert.equal(changeSource({ source: "propose" }), "Suggested by an agent");
  assert.equal(changeSource({ source: "consolidate-pair", ownChange: false }), "Duplicate found in an improve run");
  assert.equal(changeSource({ source: "distill_quality_rejected" }), "Distill quality rejected");
  // What a person did themselves is never put down to an agent.
  assert.equal(changeSource({ source: "propose", ownChange: true }), "Archived by hand");
  assert.equal(changeSource({ source: "feedback", ownChange: true }), "Corrected by hand");
});

test("a rejection is said on one line, whoever wrote its reason", () => {
  assert.equal(outcomeLine("accepted", ""), "Accepted");
  assert.equal(outcomeLine("rejected", ""), "Rejected");
  assert.equal(outcomeLine("rejected", "Stale"), "Rejected, stale");
  assert.equal(outcomeLine("rejected", "Wrong: the port is 5433"), "Rejected, wrong: the port is 5433");
  assert.equal(outcomeLine("rejected", "Other: PG 15 only"), "Rejected: PG 15 only");
  assert.equal(outcomeLine("rejected", "PG 15 only"), "Rejected: PG 15 only");
});

test("a change that is out of date says why, and whether editing the asset is a way on", () => {
  const change = (over, diff = {}) =>
    outOfDate({ proposal: { stale: true, changes: [{ op: "update" }], ...over }, diff });
  assert.equal(change({ stale: false }), null);
  assert.match(change({}).why, /^The asset was changed after/);
  assert.equal(change({}).edit, true);
  assert.match(change({ changes: [{ op: "create" }] }).why, /^An asset with this name was added after/);
  assert.deepEqual(change({}, { isNew: true }).edit, false);
  assert.match(change({ isRetire: true, changes: [{ op: "delete" }] }).why, /^The asset, or the one that replaces it,/);
});

test("after a decision the next proposal is the next remaining one in queue order", () => {
  const order = ["a", "b", "c", "d"];
  assert.equal(nextAfterDecision(order, ["b"], "b", ["a", "c", "d"]), "c");
  assert.equal(nextAfterDecision(order, ["b", "c"], "b", ["a", "d"]), "d", "a decided or vanished proposal is skipped");
  assert.equal(nextAfterDecision(order, ["b"], "b", ["a", "d"]), "d", "one another reviewer decided is skipped");
  assert.equal(
    nextAfterDecision(order, ["d"], "d", ["a", "b", "c"]),
    "a",
    "at the end the queue wraps to its first remaining proposal",
  );
  assert.equal(nextAfterDecision(order, ["a", "b", "c", "d"], "d", []), "", "nothing remains");
  assert.equal(
    nextAfterDecision(["a"], ["a"], "a", ["z"]),
    "z",
    "a refill beyond the shown proposals continues the queue",
  );
  assert.equal(nextAfterDecision(order, ["c"], "c", ["a", "b", "d", "e"]), "d", "the shown order wins over a refill");
  assert.equal(
    nextAfterDecision(["a", "b"], ["b"], "b", ["a", "x"]),
    "x",
    "the end of the shown window goes on into the refill",
  );
  assert.equal(
    nextAfterDecision(order, ["q"], "q", ["a", "b"]),
    "a",
    "a decided proposal that was not shown starts over",
  );
});

test("a decision removes proposals and moves the counts with them", () => {
  const queue = {
    proposals: [
      { id: "a", source: "reflect" },
      { id: "b", source: "reflect" },
      { id: "c", source: "extract" },
    ],
    totalCount: 5,
    fullCount: 9,
    bySource: { reflect: 4, extract: 5 },
  };
  const next = withoutDecided(queue, ["b", "c", "unknown"]);
  assert.deepEqual(
    next.proposals.map((p) => p.id),
    ["a"],
  );
  assert.deepEqual([next.totalCount, next.fullCount, next.bySource], [3, 7, { reflect: 3, extract: 4 }]);
  assert.equal(queue.proposals.length, 3, "the original is not changed");
  assert.equal(withoutDecided({ proposals: [], totalCount: 0, bySource: {} }, ["x"]).fullCount, undefined);
});

test("a queue is finished only when nothing matches; an empty fetch with matches left is a refill", () => {
  assert.equal(queueState({ proposals: [{ id: "a" }], totalCount: 1 }), "open");
  assert.equal(queueState({ proposals: [{ id: "a" }], totalCount: 450 }), "open");
  assert.equal(queueState({ proposals: [], totalCount: 250 }), "refill");
  assert.equal(queueState({ proposals: [], totalCount: 0 }), "finished");
});

test("a failed write and a successful write with a failed refresh are told apart", async () => {
  // The error comes back whole: its code decides what the reviewer is told.
  const refused = new Error("Proposal changed");
  const failed = await settleDecision(
    () => Promise.reject(refused),
    () => assert.fail("no refresh after a failed write"),
  );
  assert.equal(failed.status, "failed");
  assert.equal(failed.error, refused);
  const refreshFailed = await settleDecision(
    async () => ({ ref: "x" }),
    () => Promise.reject(new Error("offline")),
  );
  assert.deepEqual(refreshFailed, { status: "decided", result: { ref: "x" }, refreshError: "offline" });
  assert.deepEqual(
    await settleDecision(
      async () => 1,
      async () => {},
    ),
    { status: "decided", result: 1 },
  );
});

test("a batch keeps its failures selected and inspectable, and an unreported id is a failure", () => {
  const outcome = batchOutcome(["a", "b", "c", "d"], {
    results: [
      { id: "a", ok: true },
      { id: "b", ok: false, error: "Not pending", code: "PROPOSAL_NOT_PENDING" },
      { id: "c", ok: true },
    ],
  });
  assert.deepEqual(outcome.done, ["a", "c"]);
  assert.deepEqual(outcome.selected, ["b", "d"]);
  assert.deepEqual(outcome.failed, [
    { id: "b", error: "Not pending", code: "PROPOSAL_NOT_PENDING" },
    { id: "d", error: "akm did not report a result for this change." },
  ]);
  assert.deepEqual(batchOutcome(["a"], {}).selected, ["a"]);
});

test("long text is cut with an ellipsis", () => {
  assert.equal(clip("short", 60), "short");
  assert.equal(clip("a".repeat(70), 60).length, 60);
  assert.ok(clip("a".repeat(70), 60).endsWith("…"));
});
