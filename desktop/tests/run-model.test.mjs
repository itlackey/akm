// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  improveView,
  reasonWords,
  refName,
  runRows,
  statusOutcome,
  taskView,
  workflowView,
} from "../src/lib/run-model.ts";
import { taskTimeline, workflowTimeline } from "../src/lib/run-timeline.ts";

const minute = 60_000;
const at = (offset) => new Date(Date.parse("2026-11-12T12:00:00.000Z") + offset * minute).toISOString();

test("a run with no recorded end never counts as completed", () => {
  assert.equal(statusOutcome("completed"), "completed");
  assert.equal(statusOutcome("failed"), "failed");
  assert.equal(statusOutcome("active"), "running");
  assert.equal(statusOutcome("blocked"), "waiting");
  for (const status of ["interrupted", "", "something-new"]) assert.equal(statusOutcome(status), "unknown");
});

test("the list has the runs of every kind, newest first, with the reason of a failed one", () => {
  const task = (taskId, status, startedAt, detail = null, durationMs = 5) => ({
    taskId,
    status,
    startedAt,
    finishedAt: null,
    durationMs,
    trigger: null,
    targetKind: null,
    targetRef: null,
    detail,
  });
  const improve = (id, ok, startedAt, error = null, over = {}) => ({
    id,
    startedAt,
    completedAt: null,
    ok,
    durationMs: 9,
    strategy: "default",
    scope: { mode: "all", value: null },
    terminated: false,
    error,
    changes: null,
    ...over,
  });
  const workflow = (id, title, status, startedAt, over = {}) => ({
    id,
    title,
    workflowRef: "a//workflows/w",
    status,
    createdAt: startedAt,
    completedAt: at(9),
    failureReason: null,
    ...over,
  });
  const rows = runRows({
    tasks: [
      task("sync", "failed", at(1), { reason: "timeout", exitCode: 1 }),
      task("report", "failed", at(2), { reason: "agent_failed", error: "Refused.\n  at line 2" }),
      task("nightly", "interrupted", at(3), null, null),
      task("weekly", "failed", at(4), { runId: "w1" }),
      task("lost", "failed", at(5)),
    ],
    workflows: [
      workflow("w1", "", "completed", at(6)),
      workflow("w2", "Index", "failed", at(5.5), { failureReason: "provider_error" }),
    ],
    improve: [
      improve("i1", null, at(8)),
      improve("i2", false, at(7), "Model timed out", { changes: 2 }),
      improve("i3", true, at(0.5), null, { changes: 1, strategy: "nightly-deep" }),
      improve("i4", true, at(0.4), null, { changes: 0 }),
    ],
  });
  assert.deepEqual(
    rows.map((row) => [row.name, row.kind, row.outcome, row.more]),
    [
      ["Improve run", "improve", "unknown", ""],
      ["Improve run", "improve", "failed", "Model timed out"],
      ["a//workflows/w", "workflow", "completed", ""],
      ["Index", "workflow", "failed", "The model provider returned an error"],
      ["lost", "task", "failed", ""],
      ["weekly", "task", "failed", "The workflow it ran failed"],
      ["nightly", "task", "unknown", ""],
      ["report", "task", "failed", "Refused."],
      ["sync", "task", "failed", "It took longer than allowed"],
      // What sets one improve run apart from the next.
      ["Improve run", "improve", "completed", "Changed 1 asset, Nightly deep plan"],
      ["Improve run", "improve", "completed", "Changed nothing"],
    ],
  );
  assert.equal(rows[2].durationMs, 3 * minute);
  // Nothing measured is null, which the list leaves empty; it is never zero.
  assert.equal(rows[6].durationMs, null);
  assert.equal(rows.at(-3).href, `/activity/run?${new URLSearchParams({ task: "sync", at: at(1) })}`);
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

const taskRun = (over) => ({
  status: "failed",
  startedAt: at(0),
  durationMs: 1000,
  trigger: "schedule",
  targetKind: "command",
  targetRef: null,
  engine: null,
  bundle: null,
  detail: null,
  steps: null,
  ...over,
});

test("a task run says what failed in words, with akm's own text and a next step", () => {
  const timeout = taskView("sync", taskRun({ detail: { reason: "timeout", error: "No answer", exitCode: 1 } }));
  assert.equal(timeout.failure.title, "It took longer than allowed");
  assert.equal(timeout.failure.text, "No answer. It ended with exit code 1. The time limit is set in the task.");
  assert.equal(timeout.failure.href, undefined);
  assert.equal(timeout.by, "Started by its schedule");
  const agent = taskView("sync", taskRun({ detail: { reason: "agent_failed", error: "Refused." } }));
  assert.deepEqual([agent.failure.href, agent.failure.action], ["/settings/connections", "Open Connections"]);
  const step = (name, status, over = {}) => ({ name, kind: "run", status, durationMs: 1, attempts: 1, ...over });
  const steps = [
    step("build", "completed"),
    step("test", "failed", { reason: "non_zero_exit" }),
    step("send", "skipped"),
  ];
  const stepped = taskView("sync", taskRun({ detail: { reason: "step_failed", error: "3 tests failed" }, steps }));
  assert.deepEqual(stepped.failure, {
    title: "Failed at step 2, test",
    text: "A program ended with an error.",
    said: "3 tests failed",
  });
  assert.equal(taskView("sync", taskRun({ detail: null })).failure.title, "No reason was recorded");
  assert.equal(taskView("sync", taskRun({ status: "completed" })).failure, null);
  assert.equal(taskView("sync", taskRun({ status: "active" })).failure, null);
  assert.equal(taskView("sync", taskRun({ status: "interrupted" })).failure.title, "It ended without a result");
  assert.deepEqual(
    taskTimeline(steps).rows.map((row) => [row.label, row.outcome, row.word, row.note, row.durationMs]),
    [
      ["1. build", "completed", "", "", 1],
      ["2. test", "failed", "", "A program ended with an error", 1],
      ["3. send", null, "Skipped", "", null],
    ],
  );
  // A reason newer than Desktop is shown as akm wrote it.
  assert.equal(reasonWords("some_new_reason"), "Some new reason");
});

const improveRun = (over) => ({
  id: "i1",
  startedAt: at(0),
  completedAt: at(1),
  ok: false,
  durationMs: 1000,
  strategy: "default",
  scope: { mode: "all", value: null },
  terminated: null,
  errors: { count: 0, shown: [] },
  usage: [],
  triage: null,
  ...over,
});
const usage = (over) => ({
  process: "reflect",
  engine: "lab",
  model: "m",
  calls: 5,
  failures: 0,
  usageCalls: 5,
  totalTokens: 5000,
  ...over,
});

test("an improve run says which assets failed, or what stopped it, and tokens nobody reported are no data", () => {
  const failed = improveView(
    improveRun({
      errors: { count: 1, shown: [{ ref: "a//knowledge/restore-laptop", error: "Model timed out" }] },
      usage: [
        usage({ failures: 3, usageCalls: 3 }),
        usage({ process: "new-part", calls: 2, failures: 2, usageCalls: 0 }),
      ],
    }),
  );
  assert.equal(failed.failure.title, "Restore laptop could not be improved");
  assert.equal(failed.failure.text, "Model timed out. 5 of 7 model calls failed.");
  assert.equal(failed.failure.action, "Open Connections");
  assert.deepEqual(
    failed.usage.map((row) => [row.name, row.more, row.tokens]),
    [
      ["Suggesting edits", ["lab, m", "3 of 5 calls reported tokens"], "5,000"],
      ["New part", ["lab, m"], "No data"],
    ],
  );
  // Several are listed on the page, so the heading counts them. An old run wrote an asset as "type:name".
  const several = improveView(
    improveRun({ errors: { count: 2, shown: [{ ref: "a//knowledge/x", error: "Model timed out" }] } }),
  );
  assert.deepEqual([several.failure.title, several.failure.text], ["2 assets could not be improved", ""]);
  assert.equal(refName("memory:restore-laptop"), "Restore laptop");
  // A total recorded without the number of reports is only itself; an old row with neither has nothing to show.
  assert.deepEqual(
    improveView(
      improveRun({ ok: true, usage: [usage({ usageCalls: null }), usage({ usageCalls: null, totalTokens: 0 })] }),
    ).usage.map((row) => row.tokens),
    ["5,000", "No data"],
  );
  const stopped = improveView(improveRun({ terminated: { reason: "SIGTERM", errorMessage: null } }));
  assert.deepEqual(stopped.failure, {
    title: "It was stopped before it finished",
    text: "The reason recorded is SIGTERM.",
  });
  assert.equal(improveView(improveRun({ ok: null })).failure.title, "It ended without a result");
  assert.equal(improveView(improveRun({ ok: true })).failure, null);
});

const attempt = (n, status, tokens, failureReason, from, to) => ({
  attempt: n,
  phase: "unit",
  status,
  startedAt: at(from),
  finishedAt: to === null ? null : at(to),
  tokens,
  failureReason,
});
const trace = (status, units, steps = [["build", "failed"]]) => ({
  run: {
    id: "w1",
    status,
    workflowTitle: "W",
    workflowRef: "a//workflows/w",
    createdAt: at(0),
    completedAt: null,
    agentHarness: null,
  },
  steps: steps.map(([id, stepStatus], index) => ({
    id,
    title: id === "build" ? "Build" : id,
    status: stepStatus,
    sequenceIndex: index,
    completedAt: null,
  })),
  units,
  children: [],
});
const unit = (id, engine, status, attempts, over = {}) => ({
  unitId: id,
  nodeId: id,
  stepId: "build",
  phase: "unit",
  status,
  engine,
  tokens: null,
  startedAt: null,
  finishedAt: null,
  failureReason: null,
  diagnostic: null,
  attempts,
  ...over,
});

test("a workflow run says at which step it failed and why, and sums tokens per agent", () => {
  const view = workflowView(
    trace("failed", [
      unit(
        "b",
        "cloud",
        "failed",
        [attempt(1, "failed", 300, "provider_error", 5, 8), attempt(2, "failed", null, null, 8, 9)],
        { failureReason: "provider_error", diagnostic: "HTTP 500" },
      ),
      unit("a", "lab", "completed", [
        attempt(1, "failed", 100, "timeout", 0, 2),
        attempt(2, "completed", 700, null, 2, 4),
      ]),
    ]),
  );
  assert.deepEqual(view.failure, {
    title: "Failed at step 1, Build",
    text: "The model provider returned an error. 1 of the 2 parts of this step failed. It was tried 2 times.",
    said: "HTTP 500",
    href: "/settings/connections",
    action: "Open Connections",
  });
  assert.deepEqual(
    view.usage.map((row) => [row.name, row.more, row.calls, row.failures, row.tokens]),
    [
      ["lab", [], 2, 1, "800"],
      ["cloud", ["1 of 2 calls reported tokens"], 2, 2, "300"],
    ],
  );
});

test("a workflow run with no failed unit says so, an old unit stands for one attempt, a blocked run waits", () => {
  const view = workflowView(trace("failed", [unit("a", "lab", "completed", [])], [["build", "completed"]]));
  assert.equal(view.failure.title, "No failed step was recorded");
  assert.deepEqual(
    view.usage.map((row) => [row.calls, row.tokens]),
    [[1, "No data"]],
  );
  const blocked = workflowView(trace("blocked", [], [["build", "blocked"]]));
  assert.equal(blocked.outcome, "waiting");
  assert.equal(blocked.failure.title, "Waiting at step 1, Build");
  assert.match(blocked.failure.said, /^akm workflow resume w1 /);
  assert.equal(workflowView(trace("completed", [])).failure, null);
});

test("the timeline: a row per step, its parts below it, a bar per attempt on the clock of the run", () => {
  const { rows, spanMs } = workflowTimeline(
    trace(
      "active",
      [
        unit("collect", null, "completed", [attempt(1, "completed", 1, null, 0, 10)], { stepId: "collect" }),
        unit("build", null, "running", [
          attempt(1, "failed", 1, "timeout", 10, 40),
          attempt(2, "running", null, null, 42, null),
        ]),
        unit("build·gate", null, "completed", [attempt(1, "completed", 1, null, 50, 55)], {
          phase: "gate",
          nodeId: "build",
        }),
      ],
      [
        ["collect", "completed"],
        ["build", "pending"],
        ["send", "pending"],
      ],
    ),
    Date.parse(at(60)),
  );
  assert.equal(spanMs, 60 * minute);
  assert.deepEqual(
    rows.map((row) => [row.label, row.part, row.outcome, row.word, row.note]),
    [
      ["1. collect", false, "completed", "", ""],
      // akm calls a step pending until it ends: one with work under way is running.
      ["2. Build", false, "running", "", "1 of 2 parts done"],
      ["build", true, "running", "", "2 attempts"],
      ["Check of build", true, "completed", "", ""],
      ["3. send", false, null, "Not started", ""],
    ],
  );
  // An attempt that is still running ends now; a step with parts has one bar, from the first start to the last end.
  assert.deepEqual(
    rows[2].bars.map((bar) => [bar.from, bar.length, bar.outcome, bar.title]),
    [
      [16.7, 50, "failed", "Attempt 1. It took longer than allowed. 30 min"],
      [70, 30, "running", "Attempt 2. 18 min"],
    ],
  );
  assert.deepEqual(
    rows[1].bars.map((bar) => [bar.from, bar.length, bar.outcome]),
    [[16.7, 83.3, "running"]],
  );
  assert.equal(rows[1].durationMs, 50 * minute);
  assert.deepEqual([rows[4].bars, rows[4].durationMs], [[], null]);
  // A step and a part of it can have one name: the rows still have keys of their own.
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

test("the timeline: units that name no known step keep the status they report, and no start means no bars", () => {
  const { rows, spanMs } = workflowTimeline(
    trace(
      "failed",
      ["failed", "blocked", "completed"].map((status) => unit(status, null, status, [], { stepId: null })),
      [],
    ),
  );
  assert.equal(spanMs, null);
  assert.deepEqual(
    rows.map((row) => [row.label, row.outcome, row.durationMs, row.bars.length]),
    [
      ["failed", "failed", null, 0],
      ["blocked", "waiting", null, 0],
      ["completed", "completed", null, 0],
    ],
  );
});
