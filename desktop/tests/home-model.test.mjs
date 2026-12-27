// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  checkLabel,
  checkSaid,
  healthCheckAnchor,
  homeConcerns,
  homeCoverage,
  pruneSummary,
  taskOutcomes,
} from "../src/lib/home-model.ts";

const overview = () => ({
  health: { status: "pass", hardChecks: [], advisories: [] },
  metrics: { tasks: { runs: 18, failed: 12 } },
  improveRuns: [{ ok: true }, { ok: false }, { ok: null }],
  taskFailures: [],
});
const pulse = () => ({
  tiles: { runs: { tasks: { ok: 4, total: 18 }, failedTasks: [{ taskId: "a" }, { taskId: "b" }, { taskId: "c" }] } },
  attention: { failedRuns: { tasks: 12, improve: 2 } },
});

test("Home shows actual task failure totals, not the three-row preview, and ignores unknown improve outcomes", () => {
  const data = overview();
  data.health.hardChecks.push({ name: "state-store", status: "fail", message: "Unavailable" });
  data.health.advisories.push({ name: "source/access", status: "warn", message: "Missing directory" });
  const concerns = homeConcerns(data);
  assert.deepEqual(
    concerns.map((row) => row.key),
    ["state-store", "task-runs", "improve-runs", "source/access"],
  );
  assert.equal(concerns[1].title, "12 task runs failed");
  assert.equal(concerns[2].title, "1 improve run failed");
  assert.match(concerns[2].description, /^Of the latest 3\.$/);
  assert.match(concerns[1].href, /window=7d/);
  assert.equal(new URLSearchParams(concerns[3].href.split("?")[1]).get("anchor"), healthCheckAnchor("source/access"));
});
test("a health check is titled by what it looks at, not its id; an unknown id is spaced out (F16)", () => {
  assert.equal(checkLabel("cli-version"), "akm version");
  assert.equal(checkLabel("state-db-round-trip"), "State database write and read");
  assert.equal(checkLabel("opencode-v2-plugin-version"), "OpenCode 2 plugin");
  assert.equal(checkLabel("codex-plugin-version"), "Codex plugin");
  assert.equal(checkLabel("some-new-check"), "Some new check");
  const data = overview();
  data.health.advisories.push({ name: "cli-version", status: "warn", message: "v2 is available" });
  assert.equal(homeConcerns(data).find((row) => row.key === "cli-version").title, "akm version");
});
test("Home keeps other task outcomes separate from failures and refuses unavailable or inconsistent data", () => {
  assert.deepEqual(taskOutcomes(overview(), pulse()), { completed: 4, failed: 12, other: 2, total: 18 });
  assert.equal(taskOutcomes({ ...overview(), taskFailures: null }, pulse()), null);
  assert.equal(taskOutcomes({ ...overview(), errors: { state: "Read failed" } }, pulse()), null);
  const inconsistent = pulse();
  inconsistent.tiles.runs.tasks.total = 2;
  assert.equal(taskOutcomes(overview(), inconsistent), null);
  assert.equal(taskOutcomes(overview(), null), null);
  assert.equal(taskOutcomes(null, pulse()), null);
});
test("Unavailable is not all-clear; measured zero stays zero; proposals are not health concerns", () => {
  assert.ok(homeCoverage(null, null).includes("Health checks"));
  const data = overview();
  data.metrics.tasks.failed = 0;
  data.improveRuns = [];
  const weekly = pulse();
  weekly.tiles.runs.tasks = { ok: 0, total: 0 };
  weekly.attention.failedRuns.tasks = 0;
  weekly.attention.pending = { count: 40 };
  assert.deepEqual(taskOutcomes(data, weekly), { completed: 0, failed: 0, other: 0, total: 0 });
  assert.deepEqual(homeCoverage(data, weekly), []);
  assert.deepEqual(homeConcerns(data), []);
  assert.deepEqual(homeConcerns(null), []);
});

test("a check that warns says what is wrong and what to do; akm's own message stays with it", () => {
  const stopped = checkSaid({
    name: "active-runs",
    message: "1 active task run(s) whose akm process is gone: nightly-digest (started 4321m ago).",
    evidence: { stuckActiveTasks: [{ taskId: "nightly-digest", ageMs: 4321 * 60_000 }] },
  });
  assert.equal(stopped.title, "A task run ended with no result");
  assert.equal(stopped.detail, "nightly-digest started 3 days ago and is no longer running.");
  assert.match(stopped.original, /^1 active task run\(s\)/);

  const rows = [
    { type: "connection", name: "main", key: "env-unset" },
    { type: "connection", name: "other", key: "env-set", reachable: true },
    { type: "harness", platform: "codex", installed: true },
  ];
  const connection = { name: "connections-and-harnesses", message: "As akm says it" };
  const key = checkSaid({ ...connection, evidence: { rows } });
  assert.equal(key.title, "Connection main has no key");
  assert.equal(key.href, "/settings/connections?name=main");
  rows[2].installed = false;
  assert.equal(checkSaid({ ...connection, evidence: { rows } }).title, "2 connections or agents need attention");
});
test("a case Desktop has no words for is shown as akm wrote it", () => {
  const message = "Local embeddings ran on onnx-wasm.";
  for (const check of [
    { name: "some-new-check", message },
    { name: "active-runs", message },
    { name: "connections-and-harnesses", message, evidence: { rows: [{ type: "harness", problem: "?" }] } },
    { name: "semantic-search", message, evidence: { status: "ready-js", entryCount: 5, embeddingCount: 5 } },
  ])
    assert.deepEqual(checkSaid(check), { title: checkLabel(check.name), detail: message });
});
test("a prune is said in counts, size and folders", () => {
  const result = { dryRun: true, olderThan: "30d", count: 3, bytes: 3_000_000_000, folders: [] };
  assert.equal(
    pruneSummary({
      ...result,
      folders: [
        { folder: "tasks", count: 2, bytes: 1, kept: 1 },
        { folder: "asset-engine-keys", count: 1, bytes: 1, kept: 1 },
      ],
    }),
    "3 backups, 2.8 GB (tasks 2, asset-engine-keys 1)",
  );
  assert.equal(pruneSummary({ ...result, count: 1, bytes: 0 }), "1 backup, 0 B");
});
