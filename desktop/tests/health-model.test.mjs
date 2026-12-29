// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import {
  attentionTitle,
  healthGroups,
  healthProblems,
  lastAnswer,
  lastRunOf,
  notRun,
  withLastRun,
} from "../src/lib/health-model.ts";
import { checkLabel, checkSaid, healthCheckAnchor, pruneSummary } from "../src/lib/health-words.ts";

const now = Date.parse("2026-11-12T12:00:00.000Z");
const check = (name, status, over = {}) => ({
  name,
  kind: "deterministic",
  status,
  message: `${name} said this`,
  confidence: "high",
  ...over,
});
const run = (name, startedAt, outcome = "failed", kind = "task") => ({
  key: name,
  kind,
  name,
  outcome,
  startedAt,
  durationMs: null,
  more: "",
  href: "/activity/run",
});

test("Home and Health have one list: failures before warnings, and every kind of failed run as one row", () => {
  const health = {
    status: "fail",
    hardChecks: [check("disk", "warn"), check("schema", "fail"), check("fine", "pass")],
    advisories: [check("task-fail-rate", "warn")],
  };
  const runs = [
    run("sync", "2026-11-12T10:00:00.000Z"),
    run("Nightly index", "2026-11-11T10:00:00.000Z", "failed", "workflow"),
    run("Improve run", "2026-11-10T10:00:00.000Z", "failed", "improve"),
    run("report", "2026-11-10T09:00:00.000Z", "completed"),
    run("lost", "2026-11-10T08:00:00.000Z", "unknown"),
  ];
  const problems = healthProblems(health, runs, now);
  assert.deepEqual(
    problems.map((problem) => [problem.tone, problem.checks]),
    [
      ["fail", ["schema"]],
      ["fail", ["task-fail-rate"]],
      ["warn", ["disk"]],
    ],
  );
  assert.equal(problems[1].title, "3 runs failed in the last 7 days");
  assert.equal(problems[1].detail, "The latest is sync, 2 hours ago.");
  assert.equal(problems[1].href, "/activity/runs?result=failed");
  assert.equal(attentionTitle(problems.length), "3 things need attention");
  // With no failed run, or none that could be read, akm's own check says what it found.
  for (const read of [[], null])
    assert.deepEqual(
      healthProblems(health, read, now).map((problem) => problem.checks[0]),
      ["schema", "disk", "task-fail-rate"],
    );
  // Without the checks the runs still say what failed.
  assert.equal(healthProblems(null, runs, now).length, 1);
  assert.deepEqual(healthProblems(null, null, now), []);
  assert.equal(healthCheckAnchor("source/access"), "health-check-source%2Faccess");
});
test("a check with no verdict goes by akm's reason, never by its message, and never counts as passing", () => {
  const unknown = (reason, message = "") => check(`${reason} one`, "unknown", { reason, message });
  const health = {
    status: "ok",
    hardChecks: [
      check("fine", "pass"),
      check("semantic-search", "pass", { evidence: { mode: "off" } }),
      unknown("off"),
      unknown("not-probed"),
      { ...unknown("not-probed"), name: "state-db-round-trip" },
    ],
    advisories: [unknown("blocked", "Nothing to report yet."), unknown("idle", "Could not reach the source.")],
  };
  assert.deepEqual(
    healthGroups(health).map((group) => [group.label, group.checks.map((one) => one.name)]),
    [
      ["1 passing", ["fine"]],
      ["1 not checked", ["not-probed one"]],
      ["1 could not be checked", ["blocked one"]],
      ["2 turned off", ["semantic-search", "off one"]],
      ["1 with nothing to check yet", ["idle one"]],
      // Desktop never runs it, so it must not wait for Run all checks.
      ["1 checked only in a terminal", ["state-db-round-trip"]],
    ],
  );
  assert.equal(notRun(health), 1);
  assert.equal(notRun(null), 0);
});

const connection = (over = {}) => ({ type: "connection", name: "lab", endpoint: "http://a/v1", key: "none", ...over });
const connections = (rows, status = "pass") => check("connections-and-harnesses", status, { evidence: { rows } });
const read = (rows, advisories = []) => ({
  status: "ok",
  hardChecks: [],
  advisories: [connections(rows), ...advisories],
});
const said = (rows) => checkSaid({ name: "connections-and-harnesses", message: "As akm says it", evidence: { rows } });

test("what a run of all checks found stays, with its time, until something it was about changes", () => {
  const version = (over) => check("cli-version", "unknown", { reason: "not-probed", ...over });
  const ran = read(
    [connection({ reachable: false, error: "bad port" }), connection({ name: "fast", reachable: true })],
    [
      version({ status: "warn", reason: undefined, evidence: { installedVersion: "1.0" } }),
      check("disk", "warn"),
      check("state-db-integrity", "fail"),
    ],
  );
  const last = JSON.parse(JSON.stringify(lastRunOf(ran, "2026-11-12T10:00:00.000Z")));
  // Only what a plain read cannot decide is kept.
  assert.deepEqual(
    last.checks.map((one) => one.name),
    ["connections-and-harnesses", "cli-version", "state-db-integrity"],
  );
  const plain = read(
    [connection(), connection({ name: "fast" }), connection({ name: "new" })],
    [
      version({ evidence: { installedVersion: "1.0" } }),
      check("state-db-integrity", "unknown", { reason: "not-probed" }),
    ],
  );
  const [checked, akm, scanned] = withLastRun(plain, last).advisories;
  assert.equal(checked.status, "warn");
  assert.deepEqual(
    checked.evidence.rows.map((row) => row.reachable),
    [false, true, undefined],
  );
  assert.equal(akm.status, "warn");
  assert.equal(scanned.status, "fail");
  assert.deepEqual(lastAnswer(last, "lab", "http://a/v1"), {
    reachable: false,
    error: "bad port",
    checkedAt: "2026-11-12T10:00:00.000Z",
  });
  // Another address, or another akm: the old answer says nothing about it.
  assert.equal(lastAnswer(last, "lab", "http://b/v1"), null);
  assert.equal(lastAnswer(null, "lab", "http://a/v1"), null);
  const moved = read([connection({ endpoint: "http://b/v1" })], [version({ evidence: { installedVersion: "1.1" } })]);
  assert.deepEqual(withLastRun(moved, last), moved);
  assert.equal(withLastRun(plain, null), plain);
});
test("a health check is titled by what it looks at, not its id; an unknown id is spaced out (F16)", () => {
  assert.equal(checkLabel("cli-version"), "akm version");
  assert.equal(checkLabel("state-db-round-trip"), "State database write and read");
  assert.equal(checkLabel("opencode-v2-plugin-version"), "OpenCode 2 plugin");
  assert.equal(checkLabel("codex-plugin-version"), "Codex plugin");
  assert.equal(checkLabel("some-new-check"), "Some new check");
});
test("a check that warns says what is wrong and what to do, and leads to exactly that", () => {
  const stuck = (...days) =>
    checkSaid({
      name: "active-runs",
      message: "1 active task run(s) whose akm process is gone: nightly-digest (started 4321m ago).",
      evidence: {
        stuckActiveTasks: days.map((day) => ({ taskId: "nightly-digest", ageMs: day * 86_400_000 + 60_000 })),
      },
    })[0];
  assert.equal(stuck(3).title, "A task run ended with no result");
  assert.equal(stuck(3).detail, "nightly-digest started 3 days ago and is no longer running.");
  assert.equal(stuck(3).href, "/activity/runs?kind=task&result=unknown");
  // The list reaches back to the oldest of them, and a task is named once.
  assert.equal(stuck(3, 12).title, "2 task runs ended with no result");
  assert.equal(stuck(3, 12).detail, "nightly-digest is no longer running.");
  assert.equal(stuck(3, 12).href, "/activity/runs?window=30d&kind=task&result=unknown");
  const workflows = (...files) =>
    checkSaid({
      name: "workflow-files",
      message: "",
      evidence: { bundles: [{ bundle: "/b", id: "personal", files }], files, blockedRuns: [] },
    })[0];
  // What waits in a bundle's Git has the words and the place where it is done; what blocks one keeps akm's reason.
  const git = (...findings) => checkSaid({ name: "bundle-checkouts", message: "", evidence: { findings } });
  assert.deepEqual(
    git(
      "notes: 1 commit(s) not on origin/main",
      "team: on branch x, but the bundle follows main",
      "notes: 2 file(s) not committed",
    ).map(({ title, detail, href }) => [title, detail, href]),
    [
      [
        "notes has 1 commit to push and 2 files to commit",
        "This work is only on this computer.",
        "/library/files?bundle=notes&path=",
      ],
      [
        "Bundle team is not in step with Git",
        "on branch x, but the bundle follows main.",
        "/settings/bundles?manage=team",
      ],
    ],
  );
  // The index leaves out a workflow it cannot read, so Search would not show it: the link opens the file, or its folder.
  assert.equal(
    workflows("/b/workflows/x/release.md").href,
    "/library/files?bundle=personal&path=workflows%2Fx&file=workflows%2Fx%2Frelease.md&open=1",
  );
  assert.equal(
    workflows("/b/workflows/a.md", "/b/workflows/b.md").href,
    "/library/files?bundle=personal&path=workflows",
  );
  assert.doesNotMatch(workflows("/b/workflows/a.md").detail, /akm migrate/);
});
test("every connection and agent that needs care is a problem of its own, before and after it was asked", () => {
  const rows = [
    connection({ name: "main", key: "env-unset" }),
    connection({ name: "other", key: "env-set", reachable: true }),
    { type: "harness", name: "codex", platform: "codex", installed: true },
  ];
  assert.deepEqual(said(rows), [
    {
      title: "Connection main has no key",
      detail: "The variable that holds its key is not set.",
      href: "/settings/connections?name=main",
      action: "Open Connections",
    },
  ]);
  const asked = said([
    connection({ name: "main", key: "env-unset", reachable: false, error: "fetch failed (bad port)" }),
    connection({
      name: "lab",
      reachable: false,
      error: "x",
      checkedAt: new Date(Date.now() - 3 * 86_400_000).toISOString(),
    }),
    { type: "harness", name: "codex", platform: "codex", installed: false },
    { type: "harness", name: "claude", platform: "claude", installed: true, error: "exit 1" },
  ]);
  assert.deepEqual(
    asked.map((one) => one.title),
    [
      "Connection main does not answer",
      "Connection lab does not answer",
      "Codex was not found on this computer",
      "Claude Code does not start",
    ],
  );
  assert.equal(
    asked[0].detail,
    "Check its address, and that it runs. The variable that holds its key is not set either.",
  );
  assert.equal(asked[1].detail, "Check its address, and that it runs. Checked 3 days ago.");
  assert.equal(asked[1].href, "/settings/connections?name=lab");
  // akm's own words stay under Technical details.
  assert.doesNotMatch(JSON.stringify(asked), /harness|fetch failed|bad port/);
});
test("work whose settings lead nowhere is said once for each fault", () => {
  const work = (process, problem) => ({ type: "process", process, problem });
  const none = 'two connections exist and none is named "default"';
  assert.deepEqual(
    said([work("improve", none), work("judges", none), work("extract", "unknown connection x"), work("agents")]).map(
      (one) => [one.title, one.action],
    ),
    [
      ["No default connection or agent", "Open Connections"],
      ["Learning from sessions cannot run", "Open Configuration"],
    ],
  );
});
test("work that names a connection which does not exist says which one, and leads to where another is chosen", () => {
  const gone = 'Connection "lab" is not configured. Configured connections: default.';
  const found = (...rows) => said(rows.map(([process, problem = gone]) => ({ type: "process", process, problem })));
  const [all] = found(["improve"], ["judges"], ["extract"], ["enrich"]);
  assert.equal(all.title, "Improve uses the connection lab, which does not exist");
  assert.equal(
    all.detail,
    "Checking suggested changes, learning from sessions and describing new memories use it too. They fail until you choose another.",
  );
  assert.deepEqual([all.href, all.action], ["/settings/config?section=learning-settings", "Choose another"]);
  // One part of improve runs can name a connection of its own.
  const [one] = found(["judges"]);
  assert.equal(one.title, "Checking suggested changes uses the connection lab, which does not exist");
  assert.equal(one.detail, "It fails until you choose another.");
  // The config has it and akm cannot use it: that it does not exist would be wrong.
  const unusable =
    'Connection "lab" is not configured. config.json has a connection by that name that akm ignores, because it has no endpoint.';
  assert.equal(found(["improve", unusable])[0].title, "Improve cannot run");
});
test("a case Desktop has no words for is shown as akm wrote it", () => {
  const message = "Local embeddings ran on onnx-wasm.";
  for (const check of [
    { name: "some-new-check", message },
    { name: "active-runs", message },
    { name: "connections-and-harnesses", message, evidence: { rows: [{ type: "harness", problem: "?" }] } },
    { name: "semantic-search", message, evidence: { status: "ready-js", entryCount: 5, embeddingCount: 5 } },
  ])
    assert.deepEqual(checkSaid(check), [{ title: checkLabel(check.name), detail: message }]);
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
