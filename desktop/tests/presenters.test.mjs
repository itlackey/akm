// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { movedActivity, runsHref } from "../src/lib/activity-address.ts";
import { draftChange, heldSettings, textOf } from "../src/lib/all-settings-model.ts";
import { changesVerdict, searchVerdict } from "../src/lib/insights-model.ts";
import { ownPage, pageHead, pageTitle, wayBack } from "../src/lib/page-title.ts";
import { configurationChanges, configurationGroups } from "../src/lib/settings-presenter.ts";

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

test("the connection of improve runs is chosen in Configuration, and one that does not exist is marked", () => {
  const learning = (improve, names = ["default", "shared"]) =>
    configurationGroups(
      {
        config: { improve, harnesses: { helper: { platform: "claude" } } },
        connections: names.map((name) => ({ name })),
        defaultConnection: names[0] ?? null,
        entries: Object.entries(improve.processes?.distill ?? {}).map(([key]) => ({
          path: `improve.processes.distill.${key}`,
        })),
      },
      { bundles: [] },
    ).find((group) => group.id === "learning-settings").fields;
  const [plain, ...none] = learning({ connection: "shared" });
  assert.deepEqual(
    [plain.key, plain.label, plain.problem],
    ["improve.connection", "Connection for improve runs", undefined],
  );
  assert.deepEqual(plain.options, [
    ["", "Automatic (default)"],
    ["default", "default"],
    ["shared", "shared"],
  ]);
  assert.deepEqual(none, []);
  // Without a connection of their own, improve runs go to the agent that setup chose.
  assert.deepEqual(learning({ harness: "helper" })[0].options[0], ["", "Automatic (Claude Code)"]);

  const [gone, step] = learning({ connection: "lab", processes: { distill: { connection: "old", model: "fast" } } });
  assert.equal(gone.problem, "The connection “lab” does not exist. Choose another.");
  assert.deepEqual([gone.options[1], gone.disabledOptions], [["lab", "lab (does not exist)"], ["lab"]]);
  assert.deepEqual(
    [step.key, step.label, step.options[0][1], step.disabledOptions],
    [
      "improve.processes.distill.connection",
      "Connection for the distill step of improve runs",
      "The same as improve runs",
      ["old"],
    ],
  );
  assert.equal(
    learning({ connection: "lab" }, [])[0].problem,
    "The connection “lab” does not exist. Add a connection first.",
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
    title("/library/asset?ref=personal%2F%2Fknowledge%2Frestore-laptop&view=edit"),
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
  assert.equal(title("/settings/connections?add"), "Add a connection · Settings · AKM Desktop");
  assert.equal(title("/projects"), "Projects · AKM Desktop");
  assert.equal(title("/projects/docs"), "docs · Projects · AKM Desktop");
  // An address holds a ref or an id; once the page has read the thing, its own name is in the title.
  assert.equal(title("/review/8f0c", "Restore a laptop"), "Restore a laptop · Review · AKM Desktop");
  assert.equal(title("/activity/run?workflow=w1", "Release"), "Release · Activity · AKM Desktop");
  assert.equal(
    title("/library/asset?ref=personal%2F%2Fknowledge%2Frestore-laptop&view=edit", "Restore a laptop"),
    "Edit Restore a laptop · Library · AKM Desktop",
  );
  assert.equal(title("/review", "Restore a laptop"), "Waiting · Review · AKM Desktop");
});

test("the header that stands before a page is there names its section and open tab, or one opened thing", () => {
  const head = (address) => pageHead(new URL(address, "http://desktop.test"));
  const tab = (address) => [head(address).title, head(address).current];
  assert.deepEqual(head("/"), { title: "Home", titleHidden: true });
  assert.deepEqual(head("/setup"), { title: "Set up akm" });
  assert.deepEqual(head("/projects"), { title: "Projects" });
  assert.deepEqual(head("/library/asset?ref=a%2F%2Fnotes%2Fx&view=edit"), {
    title: "x",
    compact: true,
    crumbs: [{ label: "Search", href: "/library/search" }],
  });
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
  // An open project stands beside the list of them, under the section's own title.
  assert.deepEqual(head("/projects/docs/edit"), { title: "Projects" });
});

test("the way back from an asset has the name and the address of the page it was opened from", () => {
  const asset = (returnTo) =>
    `/library/asset?${new URLSearchParams({ ref: "a//notes/x", ...(returnTo && { returnTo }) })}`;
  const back = (address) => Object.values(wayBack(new URL(address, "http://desktop.test")));
  for (const [from, label] of [
    ["/review/759db4e6", "Review"],
    ["/review/759db4e6?status=recent", "Review"],
    ["/library/map?view=use&asset=a%2F%2Fnotes%2Fx", "Map"],
    ["/library/files?bundle=a&path=notes", "Files"],
    ["/activity/replay?at=5", "Replay"],
    ["/activity/run?task=sync&at=5", "Runs"],
    ["/activity/insights?window=90d", "Insights"],
    ["/setup", "Set up"],
  ]) {
    assert.deepEqual(back(asset(from)), [label, from]);
    // The header has the same way back before the page is there.
    assert.deepEqual(pageHead(new URL(asset(from), "http://desktop.test")).crumbs, [{ label, href: from }]);
  }
  // Results are named only after a search. The search itself reads its words and filters from the address.
  assert.deepEqual(back("/library/search?q=restore&ref=a%2F%2Fnotes%2Fx"), ["Search results", ""]);
  assert.deepEqual(back(asset("/library/search?q=restore")), ["Search results", ""]);
  assert.deepEqual(back(asset()), ["Search", ""]);
  for (const elsewhere of [
    "https://evil.example/library/map",
    "//evil.example/library/map",
    "/\\evil.example/library/map",
    "/.//evil.example/library/map",
    "/library/..//evil.example",
    "javascript:alert(1)",
    "/no-such-page",
    "library/map",
  ]) {
    assert.equal(ownPage(elsewhere), "", elsewhere);
    assert.deepEqual(back(asset(elsewhere)), ["Search", ""], elsewhere);
  }
});

test("all settings: what is set reads back as it was, and what akm cannot change by its key is fixed", () => {
  const known = new Map(
    ["list", "json", "number"]
      .flatMap((kind) => [[`a.${kind}`, { key: `a.${kind}`, kind }]])
      .concat([
        ["b.list", { key: "b.list", kind: "list" }],
        ["harnesses.default.bin", { key: "harnesses.default.bin", kind: "text" }],
      ]),
  );
  const entry = (path, value, source = "file", more = {}) => ({ path, value, source, ...more });
  const rows = heldSettings(
    {
      entries: [
        entry("configVersion", "0.9.0"),
        entry("semanticSearchMode", "off", "default"),
        entry("empty", {}),
        entry("bundles.team.path", "/team"),
        entry("harnesses.default.bin", "x"),
        entry("a.list", ["one", "two"]),
        entry("b.list", ["-c", "x,y"]),
        entry("a.json", { url: "https://registry.example" }, "file", { hidden: true }),
        entry("models.fast-1.5", "m"),
      ],
    },
    known,
  );
  assert.deepEqual(
    rows.map(({ setting, text, state }) => [setting.key, text, state]),
    [
      ["a.json", "", "hidden"],
      ["a.list", "one, two", null],
      ["b.list", '["-c","x,y"]', null],
      ["models.fast-1.5", "m", "fixed"],
      ["harnesses.default.bin", "x", null],
    ],
  );
  const sent = (kind, text) => draftChange({ key: "a", kind }, text);
  assert.equal(sent("list", "one, two"), '["one","two"]');
  assert.equal(sent("list", '["-c","x,y"]'), '["-c","x,y"]');
  assert.equal(sent("list", ""), "[]", "a list may be empty");
  assert.equal(sent("list", textOf(["rules/a, b"], "list")), '["rules/a, b"]', "a name may have a comma");
  assert.equal(sent("number", " 5 "), "5");
  assert.equal(sent("text", "passage: "), "passage: ", "the spaces of a text count");
});
