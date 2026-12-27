// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { movedActivity, runsHref } from "../src/lib/activity-address.ts";
import { healthGroups, healthProblems } from "../src/lib/health-model.ts";
import { changesVerdict, searchVerdict } from "../src/lib/insights-model.ts";
import { pageHead, pageTitle } from "../src/lib/page-title.ts";
import { configurationChanges } from "../src/lib/settings-presenter.ts";

test("a configuration change says what to set and what to go back to the default", () => {
  assert.deepEqual(
    configurationChanges(
      [
        { key: "search.defaultExcludeTypes", label: "Hide", kind: "list" },
        { key: "defaultWriteTarget", label: "Target" },
      ],
      { "search.defaultExcludeTypes": "", defaultWriteTarget: "personal" },
      { "search.defaultExcludeTypes": "memory, script", defaultWriteTarget: "" },
    ),
    { set: { "search.defaultExcludeTypes": '["memory","script"]' }, unset: ["defaultWriteTarget"] },
  );
});

const check = (name, status, over = {}) => ({
  name,
  kind: "deterministic",
  status,
  message: `${name} said this`,
  confidence: "high",
  ...over,
});
const failedRun = (name, startedAt) => ({
  key: name,
  kind: "task",
  name,
  outcome: "failed",
  startedAt,
  durationMs: null,
  why: "",
  href: "/activity/run",
});

test("health: failures before warnings, and failed runs are said once, by the list of runs", () => {
  const health = {
    status: "fail",
    hardChecks: [check("disk", "warn"), check("schema", "fail"), check("fine", "pass")],
    advisories: [check("task-fail-rate", "warn")],
  };
  const now = Date.parse("2026-11-12T12:00:00.000Z");
  const runs = [failedRun("sync", "2026-11-12T10:00:00.000Z"), failedRun("report", "2026-11-11T10:00:00.000Z")];
  const problems = healthProblems(health, [...runs, { ...runs[0], outcome: "completed" }], now);
  assert.deepEqual(
    problems.map((problem) => [problem.tone, problem.checks.map((one) => one.name)]),
    [
      ["fail", ["schema"]],
      ["fail", ["task-fail-rate"]],
      ["warn", ["disk"]],
    ],
  );
  assert.equal(problems[1].title, "2 runs failed this week");
  assert.equal(problems[1].detail, "The latest is sync, 2 hours ago.");
  assert.equal(problems[1].href, "/activity/runs?result=failed");
  // With no failed run, or none that could be read, akm's own check says what it found.
  for (const read of [[], null])
    assert.deepEqual(
      healthProblems(health, read, now).map((problem) => problem.checks[0].name),
      ["schema", "disk", "task-fail-rate"],
    );
});

test("health: a check with no verdict goes by akm's reason, never by its message, and never counts as passing", () => {
  const unknown = (reason, message = "") => check(`${reason} one`, "unknown", { reason, message });
  const groups = healthGroups({
    status: "ok",
    hardChecks: [check("fine", "pass"), unknown("off"), unknown("not-probed")],
    advisories: [unknown("blocked", "Nothing to report yet."), unknown("idle", "Could not reach the source.")],
  });
  assert.deepEqual(
    groups.map((group) => [group.label, group.checks.map((one) => one.name)]),
    [
      ["1 passing", ["fine"]],
      ["1 not checked", ["not-probed one"]],
      ["1 could not be checked", ["blocked one"]],
      ["1 turned off", ["off one"]],
      ["1 with nothing to check yet", ["idle one"]],
    ],
  );
});

test("insights: the share of searches that found something, against the same time before", () => {
  const of = (searches, foundNothing) => ({ searches, foundNothing });
  assert.equal(searchVerdict(of(0, 0), of(20, 3), "30d"), null);
  // `twice` covers both periods: 60 searches in all, 20 of them before, of which 10 found nothing.
  assert.deepEqual(searchVerdict(of(40, 4), of(60, 14), "30d"), {
    share: "90%",
    counted: "36 of 40 searches in the last 30 days.",
    compared: "Better than in the 30 days before (50%).",
  });
  assert.equal(searchVerdict(of(40, 20), of(60, 22), "7d").compared, "Worse than in the 7 days before (90%).");
  assert.equal(searchVerdict(of(40, 4), of(60, 6), "7d").compared, "About the same as in the 7 days before (90%).");
  assert.equal(
    searchVerdict(of(40, 4), of(43, 4), "7d").compared,
    "There are too few searches to compare with the 7 days before.",
  );
  assert.equal(searchVerdict(of(40, 4), null, "90d").compared, "");
});

test("insights: accepted changes that stayed, and nothing to judge is not a perfect score", () => {
  const summary = (kept, reverted, checked = 5) => ({
    kept,
    reverted,
    flags: 0,
    tokens: 0,
    tokenCoverage: null,
    checked,
  });
  assert.equal(changesVerdict(summary(0, 0, 0), "30d"), null);
  assert.deepEqual(changesVerdict(summary(0, 0), "30d"), {
    share: "",
    text: "No suggested change was accepted in the last 30 days.",
  });
  assert.deepEqual(changesVerdict(summary(11, 1), "30d"), {
    share: "92%",
    text: "11 of 12 accepted changes in the last 30 days. 1 was reverted.",
  });
});

test("an address of Activity from before the five tabs leads to what it named", () => {
  const moved = (address) => movedActivity(new URL(address, "http://desktop.test"));
  assert.equal(moved("/activity/overview"), "/activity/health");
  assert.equal(moved("/activity/overview?view=health&anchor=health-check-state-db"), "/activity/health?check=state-db");
  assert.equal(moved("/activity/overview?view=runs&window=30d&anchor=automation"), "/activity/runs?window=30d");
  assert.equal(moved("/activity/overview?view=runs&anchor=run-history"), "/activity/runs");
  assert.equal(moved("/activity/overview?view=runs&run=w%2F1"), "/activity/run?workflow=w%2F1");
  assert.equal(moved("/activity/overview?view=runs&improve=i1"), "/activity/run?improve=i1");
  assert.equal(
    moved("/activity/overview?view=runs&task=sync&at=2026-11-12T12%3A00%3A00.000Z"),
    "/activity/run?task=sync&at=2026-11-12T12%3A00%3A00.000Z",
  );
  assert.equal(moved("/activity/overview?view=runs&task=nope"), "/activity/runs?q=nope");
  for (const view of ["usage", "retrieval", "misses"])
    assert.equal(moved(`/activity/overview?view=${view}&window=90d`), "/activity/insights?window=90d");
  assert.equal(moved("/activity/improve?since=365d&anchor=impact-drill"), "/activity/insights");
  // A value nobody offers is not carried on, and a current address stays.
  assert.equal(moved("/activity/overview?view=runs&window=1000y"), "/activity/runs");
  for (const current of ["health", "runs", "run", "insights", "replay", "history"])
    assert.equal(moved(`/activity/${current}?view=runs`), null);
  assert.equal(runsHref({ window: "7d", kind: "", result: "failed", q: "a b" }), "/activity/runs?result=failed&q=a+b");
});

test("every view has a document title of its own, most specific part first", () => {
  const title = (address, opened) => pageTitle(new URL(address, "http://desktop.test"), opened);
  assert.equal(title("/"), "Home · AKM Desktop");
  assert.equal(title("/setup"), "Set up · AKM Desktop");
  assert.equal(title("/library/search"), "Search · Library · AKM Desktop");
  assert.equal(title("/library/search?tab=misses"), "Searches with no results · Library · AKM Desktop");
  assert.equal(
    title("/library/search?ref=personal%2F%2Fknowledge%2Frestore-laptop"),
    "Restore laptop · Library · AKM Desktop",
  );
  assert.equal(
    title("/library/asset?ref=personal%2F%2Fknowledge%2Frestore-laptop"),
    "Restore laptop · Library · AKM Desktop",
  );
  // A view of an asset is another page to a screen reader, so it is named first.
  assert.equal(
    title("/library/search?ref=personal%2F%2Fknowledge%2Frestore-laptop&view=history"),
    "History, Restore laptop · Library · AKM Desktop",
  );
  assert.equal(title("/library/files?bundle=personal&path=knowledge"), "Files · Library · AKM Desktop");
  assert.equal(
    title("/library/files?bundle=personal&path=notes&file=notes%2Ftodo.txt&open=1"),
    "todo.txt · Library · AKM Desktop",
  );
  assert.equal(title("/library/search?compare=a%2F%2Fx&compare=b%2F%2Fy"), "Compare assets · Library · AKM Desktop");
  assert.equal(
    title("/library/edit?ref=personal%2F%2Fknowledge%2Frestore-laptop"),
    "Edit Restore laptop · Library · AKM Desktop",
  );
  assert.equal(title("/library/new-sensitive?kind=secret"), "New secret · Library · AKM Desktop");
  assert.equal(title("/review"), "Waiting · Review · AKM Desktop");
  assert.equal(title("/review?status=recent"), "Recent decisions · Review · AKM Desktop");
  assert.equal(title("/review/8f0c"), "Suggested change · Review · AKM Desktop");
  assert.equal(title("/activity/health"), "Health · Activity · AKM Desktop");
  assert.equal(title("/activity/runs?result=failed"), "Runs · Activity · AKM Desktop");
  assert.equal(title("/activity/run?task=sync&at=2026-11-12"), "sync · Activity · AKM Desktop");
  assert.equal(title("/activity/run?workflow=w1"), "Workflow run · Activity · AKM Desktop");
  assert.equal(title("/activity/run?improve=i1"), "Improve run · Activity · AKM Desktop");
  assert.equal(title("/activity/insights"), "Insights · Activity · AKM Desktop");
  assert.equal(title("/activity/replay"), "Replay · Activity · AKM Desktop");
  assert.equal(title("/activity/history"), "Source history · Activity · AKM Desktop");
  assert.equal(title("/settings/bundles"), "Bundles · Settings · AKM Desktop");
  assert.equal(title("/settings/config"), "Configuration · Settings · AKM Desktop");
  assert.equal(title("/settings/bundles?manage=personal"), "personal · Settings · AKM Desktop");
  assert.equal(title("/settings/bundles?add"), "Add a bundle · Settings · AKM Desktop");
  assert.equal(title("/settings/connections?name=lab"), "lab · Settings · AKM Desktop");
  assert.equal(title("/settings/connections?name=lab&edit"), "Edit lab · Settings · AKM Desktop");
  assert.equal(title("/settings/connections?add"), "Add a connection · Settings · AKM Desktop");
  assert.equal(title("/projects"), "Projects · AKM Desktop");
  assert.equal(title("/projects/docs"), "docs · Projects · AKM Desktop");
  assert.equal(title("/projects/docs/edit"), "Edit docs · Projects · AKM Desktop");
  // An address holds a ref or an id; once the page has read the thing, its own name is in the title.
  assert.equal(title("/review/8f0c", "Restore a laptop"), "Restore a laptop · Review · AKM Desktop");
  assert.equal(title("/activity/run?workflow=w1", "Release"), "Release · Activity · AKM Desktop");
  assert.equal(
    title("/library/edit?ref=personal%2F%2Fknowledge%2Frestore-laptop", "Restore a laptop"),
    "Edit Restore a laptop · Library · AKM Desktop",
  );
  assert.equal(title("/review", "Restore a laptop"), "Waiting · Review · AKM Desktop");
});

test("the header that stands before a page is there names its section and open tab, or one opened thing", () => {
  const head = (address) => pageHead(new URL(address, "http://desktop.test"));
  const tab = (address) => [head(address).title, head(address).current];
  assert.deepEqual(head("/"), { title: "Home" });
  assert.deepEqual(head("/setup"), { title: "Set up akm" });
  assert.deepEqual(head("/projects"), { title: "Projects" });
  assert.deepEqual(tab("/library/edit?ref=a%2F%2Fnotes%2Fx"), ["Library", "Files"]);
  assert.deepEqual(tab("/library/map"), ["Library", "Map"]);
  assert.deepEqual(tab("/library/search?q=restore"), ["Library", "Search"]);
  assert.deepEqual(tab("/review?status=recent"), ["Review", "Recent decisions"]);
  assert.deepEqual(tab("/review"), ["Review", "Waiting"]);
  assert.deepEqual(tab("/activity/history"), ["Activity", "Source history"]);
  assert.deepEqual(tab("/settings/connections?name=lab"), ["Settings", "Connections"]);
  assert.deepEqual(head("/activity/run?task=sync"), {
    title: "sync",
    crumbs: [{ label: "Runs", href: "/activity/runs" }],
  });
  assert.equal(head("/library/search?ref=a%2F%2Fnotes%2Frestore-laptop").title, "Restore laptop");
  assert.deepEqual(
    head("/projects/docs/edit").crumbs.map((crumb) => crumb.href),
    ["/projects", "/projects/docs"],
  );
});
