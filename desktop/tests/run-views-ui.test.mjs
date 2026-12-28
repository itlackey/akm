// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { after, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, launchFixture, oldStateDatabase, open, runViewIds } from "./support.mjs";

// The tests that only read share a workspace with those seeded the same way; each starts its own browser.
const shared = new Map();
function workspace(options) {
  const key = JSON.stringify(options);
  if (!shared.has(key)) shared.set(key, launchFixture(options));
  return shared.get(key);
}
after(async () => {
  for (const started of shared.values()) await (await started.catch(() => null))?.stop();
});

// One list of every run, and one page for each of the three kinds: how it ended, what failed in words, then the rest.
test("the list of runs and the page of a run say what failed, and guess no link between an improve run and a task run", {
  timeout: 240000,
}, async (t) => {
  const server = await workspace({ metrics: true, runViews: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const list = page.getByRole("table", { name: "Runs, newest first" });
  const failure = page.getByRole("region", { name: "What failed" });

  await t.test("the list counts a run with no recorded end apart from the completed ones", async () => {
    await open(page, server, "/activity/runs");
    const results = page.getByRole("group", { name: "Result" });
    await expect(results.getByRole("button", { name: /^Completed \d+$/ })).toBeVisible();
    await expect(results.getByRole("button", { name: /^Failed \d+$/ })).toBeVisible();
    await expect(results.getByRole("button", { name: /^Running \d+$/ })).toBeVisible();
    await expect(list.getByRole("row", { name: /^Digest / })).toContainText("Running");
    await expect(list.getByRole("row", { name: /^akm-improve-frequent .*Failed/s })).toContainText(
      "Synthetic: the connection refused the request",
    );
  });

  await t.test("something failed: two clicks from Health to what failed, in words, and what to do", async () => {
    await open(page, server, "/activity/health");
    await page.getByRole("link", { name: "See failed runs" }).click();
    await expect(page.getByRole("button", { name: /^Failed \d+$/ })).toHaveAttribute("aria-pressed", "true");
    await expect(list.getByText("Completed", { exact: true })).toHaveCount(0);
    await expect(list.getByRole("row", { name: /^Nightly index / })).toContainText(
      "The model provider returned an error",
    );
    await list.getByRole("link", { name: "Nightly index" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Nightly index" })).toBeVisible();
    await expect(failure).toContainText("Failed at step 2, Build the index");
    await expect(failure).toContainText("The model provider returned an error. It was tried 2 times.");
    await expect(failure.getByRole("link", { name: "Open Connections" })).toBeVisible();
    const steps = page.getByRole("table", { name: "Steps, in order" });
    await expect(steps.getByRole("row", { name: /Scan sources/ })).toContainText("Completed");
    await expect(steps.getByRole("row", { name: /Build the index/ })).toContainText("Failed");
    const usage = page.getByRole("table", { name: "Model use" });
    await expect(usage.getByRole("row", { name: /lab/ })).toContainText("1,200");
    await expect(usage.getByRole("row", { name: /cloud/ })).toContainText("800");
    // Back leads to the list as it was, on the run it came from.
    await page.getByRole("link", { name: "Runs" }).click();
    await expect(page).toHaveURL(/\/activity\/runs\?result=failed$/);
    await expect(list.getByRole("link", { name: "Nightly index" })).toBeFocused();
  });

  await t.test("a failed improve run shows its failing calls and offers no guessed task run", async () => {
    await open(page, server, `/activity/run?improve=${runViewIds.failedImprove}`);
    await expect(failure).toContainText("Synthetic could not be improved");
    await expect(failure).toContainText("Synthetic: model timed out");
    const calls = page.getByRole("table", { name: "Model use" });
    const reflect = calls.getByRole("row", { name: /^Suggesting edits/ });
    await expect(reflect.getByRole("cell", { name: "3", exact: true })).toBeVisible();
    await expect(reflect).toContainText("lab");
    await expect(reflect).toContainText("synthetic-model");
    await expect(reflect.getByRole("cell", { name: "5,000", exact: true })).toBeVisible();
    await expect(reflect).toContainText("3 of 5 calls reported tokens");
    await expect(calls.getByRole("row", { name: /^Merging memories/ })).toContainText("No data");
    const main = page.getByRole("main");
    // A task run that started within minutes of it (the fixture has one) is not offered as its cause.
    await expect(main.getByRole("link", { name: /akm-improve-frequent/ })).toHaveCount(0);
    await expect(main).not.toContainText("Synthetic: the connection refused the request");
    await page.getByText("Raw record", { exact: true }).click();
    await expect(main).toContainText("no_signal");
  });

  await t.test("an improve run without a usage report says so instead of showing zero", async () => {
    await open(page, server, `/activity/run?improve=${runViewIds.oldImprove}`);
    await expect(page.getByText("No model details for this run.")).toBeVisible();
    await expect(page.getByRole("table")).toHaveCount(0);
    await expect(failure).toHaveCount(0);
  });

  await t.test(
    "an address from before the run pages opens the run, however old, and says that it was stopped",
    async () => {
      await open(
        page,
        server,
        `/activity/overview?view=runs&improve=${runViewIds.terminatedImprove}&anchor=improve-run`,
      );
      await expect(page).toHaveURL(new RegExp(`/activity/run\\?improve=${runViewIds.terminatedImprove}$`));
      await expect(failure).toContainText("It was stopped before it finished");
      await expect(failure).toContainText("Synthetic: stopped by the scheduler timeout");
      await page.getByText("Raw record", { exact: true }).click();
      await expect(page.getByRole("main")).toContainText("SIGTERM");
    },
  );

  await t.test("a run akm does not know says so and has a way back; it is never guessed", async () => {
    for (const address of [
      "workflow=no-such-run",
      "improve=no-such-run",
      "task=nope&at=2026-01-01T00%3A00%3A00.000Z",
    ]) {
      await open(page, server, `/activity/run?${address}`);
      await expect(page.getByText("akm has no record of this run.")).toBeVisible();
      await expect(page.getByRole("alert")).toHaveCount(0);
    }
    await page.getByRole("link", { name: "See the runs of this task" }).click();
    await expect(page.getByText("No run is called “nope” in the last 90 days.")).toBeVisible();
    await page.getByRole("button", { name: "Show all runs" }).click();
    await expect(list).toBeVisible();
    await expect(page.getByLabel("Filter by name")).toHaveValue("");
  });

  await t.test("a task run that never recorded an end is not completed", async () => {
    await open(page, server, "/activity/runs?q=nightly-digest");
    await list.getByRole("link", { name: "nightly-digest" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "nightly-digest" })).toBeVisible();
    await expect(page.getByText(/^. ?(Running|No result)$/)).toBeVisible();
    await expect(page.getByRole("main")).not.toContainText("Completed");
  });

  await t.test("a task run that ran a workflow links to it by run id, and links no improve run", async () => {
    await open(page, server, "/activity/runs?q=weekly-review&result=failed");
    await list.getByRole("link", { name: "weekly-review" }).click();
    await expect(failure).toContainText("The workflow it ran failed");
    await failure.getByRole("link", { name: "Open the workflow run" }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Nightly index" })).toBeVisible();
    await open(page, server, "/activity/runs?q=akm-improve-frequent&result=failed");
    await list.getByRole("link", { name: "akm-improve-frequent" }).click();
    await expect(failure).toContainText("The agent ended with an error");
    await expect(failure).toContainText("Synthetic: the connection refused the request");
    await expect(failure).toContainText("exit code 1");
    await expect(page.getByRole("link", { name: runViewIds.failedImprove })).toHaveCount(0);
    // Its output comes from the task log, and the fixture has none.
    await expect(page.getByText("No output was kept for this run.")).toBeVisible();
    // What to change is one click away: the connection, the task and what the task runs.
    await expect(failure.getByRole("link")).toHaveText(["Open Connections", "Find the task", "Open the agent"]);
    await page.route("**/api/tasks/history?*", async (route) => {
      const json = await (await route.fetch()).json();
      for (const run of json.data.runs) run.bundle = "personal";
      await route.fulfill({ json });
    });
    await page.reload();
    // The asset's page leads back to this run.
    const run = page.url();
    await failure.getByRole("link", { name: "Open the task" }).click();
    await expect(page).toHaveURL(/\/library\/asset\?ref=personal%2F%2Ftasks%2Fakm-improve-frequent&/);
    await page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link", { name: "Runs", exact: true }).click();
    await expect(page).toHaveURL(run);
    await expect(failure).toBeVisible();
    await page.unrouteAll({ behavior: "wait" });
  });

  await t.test("a workflow run still active is running, and shows no failure", async () => {
    await open(page, server, `/activity/run?workflow=${runViewIds.activeWorkflow}`);
    await expect(page.getByRole("heading", { level: 1, name: "Digest" })).toBeVisible();
    await expect(page.getByText(/^. ?Running$/).first()).toBeVisible();
    await expect(failure).toHaveCount(0);
  });

  assert.deepEqual(errors, []);
});

// The list says how much it holds, its filters are in the address, and nothing of it is lost by opening a run.
test("the list of runs: filters in the address, more on request, and Back to the same place", {
  timeout: 240000,
}, async (t) => {
  const server = await workspace({ metrics: true, runViews: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const at = (index) => new Date(Date.now() - (index + 1) * 60_000).toISOString();
  await page.route("**/api/tasks/runs*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.runs = Array.from({ length: 120 }, (_, index) => ({
      taskId: `task-${index}`,
      status: index % 10 === 0 ? "failed" : "completed",
      startedAt: at(index),
      finishedAt: at(index),
      durationMs: 1000,
      trigger: "schedule",
      targetKind: "command",
      targetRef: null,
      detail: null,
    }));
    await route.fulfill({ response, json: body });
  });
  const list = page.getByRole("table", { name: "Runs, newest first" });
  await open(page, server, "/activity/runs?kind=task");
  await expect(list.getByRole("row")).toHaveCount(51);
  await expect(page.getByText("Showing 50 of 120 runs")).toBeVisible();
  await page.getByRole("button", { name: "Show more" }).click();
  await expect(list.getByRole("row")).toHaveCount(101);
  await list.getByRole("link", { name: "task-83", exact: true }).click();
  await expect(page.getByRole("heading", { level: 1, name: "task-83" })).toBeVisible();
  await page.goBack();
  await expect(list.getByRole("row")).toHaveCount(101);
  await expect(list.getByRole("link", { name: "task-83", exact: true })).toBeFocused();
  await expect(list.getByRole("link", { name: "task-83", exact: true })).toBeInViewport();

  await page.getByRole("button", { name: "Failed 12" }).click();
  await page.getByLabel("Filter by name").fill("TASK-1");
  await expect(page).toHaveURL(/\/activity\/runs\?kind=task&result=failed&q=TASK-1$/);
  await expect(list.getByRole("row")).toHaveCount(4);
  await page.reload();
  await expect(list.getByRole("row")).toHaveCount(4);
  await expect(page.getByLabel("Filter by name")).toHaveValue("TASK-1");
  await expect(page.getByRole("button", { name: "Failed 3" })).toHaveAttribute("aria-pressed", "true");
});

test("every Activity view fits a phone, and a run and why it failed can be read there", {
  timeout: 240000,
}, async (t) => {
  const server = await workspace({ metrics: true, runViews: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  for (const width of [390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    for (const address of [
      "/activity/health",
      "/activity/runs",
      "/activity/insights",
      "/activity/history",
      `/activity/run?workflow=${runViewIds.failedWorkflow}`,
      `/activity/run?improve=${runViewIds.failedImprove}`,
    ]) {
      await open(page, server, address);
      await page.waitForLoadState("networkidle");
      const [scroll, client] = await page.evaluate(() => [
        document.documentElement.scrollWidth,
        document.documentElement.clientWidth,
      ]);
      assert.ok(scroll <= client, `${address} is ${scroll}px wide at ${client}px`);
    }
    await open(page, server, "/activity/runs?result=failed&kind=task");
    const why = page.locator("tbody th").getByText("Synthetic: the connection refused the request");
    await expect(why).toBeVisible();
    const box = await why.boundingBox();
    assert.ok(box && box.width > width / 3, `the reason has ${box?.width}px at ${width}px`);
    await page.close();
  }
  // On a tablet, and on a laptop with the text twice as large, the run has more room than any other column.
  for (const [width, size] of [
    [768, "100%"],
    [1280, "200%"],
  ]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    await open(page, server, "/activity/runs");
    await page.addStyleTag({ content: `html { font-size: ${size} }` });
    const columns = page.getByRole("table", { name: "Runs, newest first" }).getByRole("columnheader");
    await expect(columns).toHaveCount(size === "100%" ? 5 : 2);
    const widths = await columns.evaluateAll((all) => all.map((one) => one.getBoundingClientRect().width));
    assert.ok(widths[0] > 1.5 * Math.max(...widths.slice(1)), `${width}px at ${size}: ${widths.map(Math.round)}`);
    await page.close();
  }
});

// A state.db that cannot be read is not an empty one: every view read from it gives akm's reason.
test("with a state.db akm must migrate first, Runs and Insights say so, not that nothing failed", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: oldStateDatabase });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const reason = "akm's records are from an older version and need an update first.";

  await open(page, server, "/activity/runs");
  await expect(page.getByRole("alert").filter({ hasText: "Runs could not load" })).toContainText(reason);
  await expect(page.getByRole("main")).not.toContainText("Nothing ran");

  await open(page, server, "/activity/insights");
  await expect(page.getByRole("alert").filter({ hasText: "The searches could not load" })).toContainText(reason);
  await expect(page.getByRole("main")).not.toContainText("No searches");
});

const week = (offset) => new Date(Date.UTC(2026, 8, 7 + offset * 7)).toISOString().slice(0, 10);

test("Insights opens with an answer, draws no chart from a few weeks, and marks a week that is not whole", {
  timeout: 240000,
}, async (t) => {
  const server = await workspace({ metrics: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  let weekly = [{ week: week(0), n: 4, x: 1, rate: 0.25, partial: true }];
  await page.route("**/api/retrieval*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    body.data.weekly = weekly;
    await route.fulfill({ response, json: body });
  });
  await page.route("**/api/search/misses*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    const twice = route.request().url().includes("since=60d");
    Object.assign(body.data, twice ? { searches: 60, foundNothing: 34 } : { searches: 40, foundNothing: 24 });
    await route.fulfill({ response, json: body });
  });
  await open(page, server, "/activity/insights");
  const answer = page.getByRole("region", { name: "Is search finding what you need?" });
  await expect(answer).toContainText(/40%\s*of searches found something/);
  await expect(answer).toContainText("16 of 40 searches in the last 30 days. Worse than in the 30 days before (50%).");
  const chart = answer.getByRole("img", { name: /by week/ });
  await expect(chart).toHaveCount(0);
  await expect(answer).not.toContainText("Usual");

  weekly = Array.from({ length: 6 }, (_, index) => ({
    week: week(index),
    n: index === 2 ? 0 : 10,
    x: index === 2 ? 0 : 4,
    rate: index === 2 ? null : 0.4,
    partial: index === 5,
  }));
  await page.getByRole("button", { name: "Refresh" }).click();
  await expect(chart).toBeVisible();
  await answer.getByRole("button", { name: "Table" }).click();
  const rows = answer.getByRole("table", { name: "Searches that found something, by week" }).getByRole("row");
  await expect(rows).toHaveCount(7);
  // A week with no searches has no share: it is not a week in which nothing was found.
  await expect(rows.nth(3)).toContainText("No data");
  await expect(rows.nth(6)).toContainText("(not a whole week)");
  await expect(rows.nth(6)).toContainText("60%");
});

test("Insights lists the searches with no results with how often, and leads to all of them", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => akm(fixture, ["search", "zzqx unmatched phrase"]),
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await open(page, server, "/activity/insights");
  const answer = page.getByRole("region", { name: "Is search finding what you need?" });
  await expect(answer).toContainText("0 of 1 search in the last 30 days.");
  await expect(answer.getByRole("row", { name: /zzqx unmatched phrase/ })).toContainText("1");
});

// akm says where its usage figures start: a change with no bad rating before that is not a change that did well.
test("Insights says which accepted changes caused problems and where the ratings start", {
  timeout: 240000,
}, async (t) => {
  const server = await workspace({ metrics: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  await page.route("**/api/improve/impact*", async (route) => {
    const response = await route.fetch();
    const body = await response.json();
    Object.assign(body.data, {
      usageComplete: false,
      usageSince: "2026-08-20T12:00:00.000Z",
      summary: { ...body.data.summary, kept: 11, reverted: 1, checked: 12 },
      harm: [
        {
          kind: "reverted",
          ref: "stash//knowledge/old-change",
          title: "The old change",
          proposalId: "p1",
          at: "2026-08-25T00:00:00.000Z",
        },
        { kind: "flag-after-change", ref: "stash//skills/other", at: "2026-08-24T00:00:00.000Z" },
      ],
    });
    await route.fulfill({ response, json: body });
  });
  await open(page, server, "/activity/insights?window=90d");
  const changes = page.getByRole("region", { name: "Are accepted changes holding up?" });
  await expect(changes).toContainText("11 of 12 accepted changes in the last 90 days. 1 was reverted.");
  await expect(changes).toContainText("Ratings are recorded from Aug 20");
  await expect(changes.getByRole("row", { name: /^Other/ })).toContainText("Rated badly after the change");
  const link = changes.getByRole("link", { name: "The old change" });
  assert.match(
    await link.getAttribute("href"),
    /\/review\/p1\?status=recent&returnTo=%2Factivity%2Finsights%3Fwindow%3D90d$/,
  );
});

// Replay plays the person's events unless asked for everyone's, and says which it shows: the figures change with the
// choice, and a curate is counted as a curate, not as a search.
test("Replay: You and Everyone show different figures under their own labels", { timeout: 240000 }, async (t) => {
  const server = await workspace({ metrics: true });
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
  const now = Date.now();
  const at = (minutesAgo) => new Date(now - minutesAgo * 60_000).toISOString();
  const row = (id, minutes, eventType, source, extra = {}) => ({
    id,
    at: at(minutes),
    eventType,
    source,
    byPerson: source === "user",
    ...extra,
  });
  await page.route("**/api/events?since=24h", (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          available: true,
          truncated: false,
          window: { since: at(24 * 60), until: at(0) },
          events: [
            row(1, 50, "search", "user", { query: "backup", resultCount: 2 }),
            row(2, 40, "search", "user", { query: "nothing here", resultCount: 0 }),
            row(3, 30, "search", "improve", { query: "agent one", resultCount: 1 }),
            row(4, 20, "search", "improve", { query: "agent two", resultCount: 0 }),
            row(5, 10, "curate", "improve", { query: "agent curate", resultCount: 1 }),
          ],
        },
      },
    }),
  );
  await open(page, server, "/activity/replay");
  const replay = page.getByRole("region", { name: "Activity replay", exact: true });
  // The panel counts the period's searches beside the ones that found nothing; a curate is not a search.
  const searches = replay.getByRole("heading", { name: /^Searches with no results/ });
  await expect(searches).toContainText("1 of 2");
  await replay.getByLabel("Events by").selectOption({ label: "All events" });
  await expect(searches).toContainText("2 of 4");
  await replay.getByLabel("Events by").selectOption({ label: "My events" });
  await expect(searches).toContainText("1 of 2");
});
