// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, answered, documentEditor, go, launchFixture, open, pick } from "./support.mjs";

// Wiring only: each section shows what its operations return, reaches them, and shows a refusal. What the operations
// decide (revisions, leases, staleness, write targets) is akm's and is tested there.
test("built desktop UI: each section's happy path and one refusal", { timeout: 240000 }, async (t) => {
  const server = await launchFixture({ proposals: true, metrics: true, similarity: true });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const screenshots = process.env.AKM_DESKTOP_SCREENSHOTS || path.join(server.root, "screenshots");
  await mkdir(screenshots, { recursive: true });
  const nav = (name) =>
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: new RegExp(`^${name}(?:\\s|$)`) });
  const editor = documentEditor(page);
  const searchBox = page.getByRole("searchbox", { name: "Search library" });
  const search = async (query) => {
    await searchBox.fill(query);
    const response = page.waitForResponse((r) => r.url().includes("/api/search?") && r.status() === 200);
    await page.getByRole("button", { name: "Search", exact: true }).click();
    await response;
  };
  const openResult = (text) =>
    page
      .getByRole("region", { name: "Search results" })
      .getByRole("link")
      .filter({ hasText: text.replaceAll("-", " ") })
      .first()
      .click();
  /** Answer the next call to `pattern` with an error, as the server would. */
  const refuse = (pattern, status, code, error) =>
    page.route(pattern, (route) => route.fulfill({ status, json: { ok: false, code, error } }), { times: 1 });

  await open(page, server);

  await t.test("Home: shows the workspace; a failed read is an error with a retry", async () => {
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
    await expect(page.locator(".host")).not.toBeEmpty();
    await page.screenshot({ path: path.join(screenshots, "home-desktop.png"), fullPage: true });
    await refuse("**/api/overview?*", 500, "INTERNAL_ERROR", "The overview failed.");
    await page.getByRole("button", { name: "Check health", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "The overview failed." })).toBeVisible();
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });

  await t.test(
    "Home: changes to review come first with the page's one filled button; an empty queue and an all-clear are plain",
    async () => {
      const main = page.locator("main");
      const heading = main.getByRole("heading", { level: 2 }).first();
      await expect(heading).toHaveText(/^\d+ suggested changes? to review$/);
      await expect(main.locator(".btn:not(.btn-secondary)")).toHaveText(["Review changes"]);
      await expect(main.getByText("Quick actions")).toHaveCount(0);
      // The whole row opens the change, not only its name.
      const row = main.locator(".home-changes li").first();
      await row.locator("time").click();
      await expect(page).toHaveURL(/\/review\/[^/]+$/);
      await go(page, "/");

      const healthy = async (route) => {
        const json = await (await route.fetch()).json();
        const { data } = json;
        const passing = (check) => ({ ...check, status: "pass", reason: undefined });
        data.health.hardChecks = data.health.hardChecks.map(passing);
        data.health.advisories = [{ name: "cli-version", status: "unknown", reason: "not-probed", message: "" }];
        data.metrics.tasks.failed = 0;
        data.improveRuns = [];
        await route.fulfill({ json });
      };
      await page.route("**/api/overview?*", healthy);
      await page.route("**/api/proposals?*", async (route) => {
        const json = await (await route.fetch()).json();
        await route.fulfill({ json: { ok: true, data: { ...json.data, totalCount: 0, fullCount: 0, proposals: [] } } });
      });
      await go(page, "/");
      await expect(main.locator(".home-clear")).toHaveText(
        /^Nothing needs attention\.\s+1 check has not run yet\.\s+Run all checks$/,
      );
      await expect(main.getByRole("heading", { level: 2 })).toHaveCount(0);
      // A queue that could not be read is not an empty one.
      await page.unroute("**/api/proposals?*");
      await page.route("**/api/proposals?*", (route) => route.abort());
      await main.getByRole("button", { name: "Check health", exact: true }).click();
      await expect(main).toContainText("Missing: suggested changes.");
      await expect(main.locator(".home-clear")).toHaveCount(0);
      await page.unroute("**/api/proposals?*");
      await page.unroute("**/api/overview?*", healthy);
    },
  );

  await t.test(
    "Library: related assets list a stored-embedding match with its score (before any edit re-indexes it)",
    async () => {
      await go(page, `/library/asset?ref=${encodeURIComponent(server.refs.document)}`);
      await page.getByRole("button", { name: "Related assets", exact: true }).click();
      await page.getByRole("button", { name: "Similar", exact: true }).click();
      await expect(page.locator(".related-list")).toContainText("Shared backup");
      await expect(page.locator(".score")).toContainText("0.99");
      await go(page, "/library/search");
    },
  );

  await t.test("Library: search, read, edit and save; a concurrent change keeps the draft", async () => {
    await nav("Library").click();
    await expect(page).toHaveURL(/\/library\/search/);
    await search("backup");
    await openResult("restore-laptop");
    await expect(page.locator(".markdown")).toContainText("Verify the checksum");
    await page.screenshot({ path: path.join(screenshots, "library-desktop.png"), fullPage: true });
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await editor.type("Human edit from the desktop.");
    const draft = `${server.content}\nHuman edit from the desktop.\n`;
    assert.equal(await editor.text(), draft);
    await writeFile(server.documentPath, `${server.content}\nConcurrent edit from another client.\n`);
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await expect(page.getByRole("heading", { name: "There is a newer version" })).toBeVisible();
    assert.equal(await editor.text(), draft);
    await expect(page.locator(".conflict")).toContainText("Concurrent edit from another client.");
    await editor.type("Concurrent edit from another client.");
    await page.route(
      "**/api/desktop/file/save",
      async (route) => {
        const response = await route.fetch();
        assert.equal(response.status(), 200);
        const receipt = await response.json();
        receipt.data.warnings = ["The index could not be refreshed."];
        await appendFile(server.documentPath, "\nLater edit from another client.\n");
        await route.fulfill({ response, json: receipt });
      },
      { times: 1 },
    );
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save my version", exact: true }).click(),
    ]);
    await expect(page.getByRole("alert")).toContainText("The index could not be refreshed.");
    await expect(page.getByRole("heading", { name: "There is a newer version" })).toHaveCount(0);
    await editor.type("Second edit after the warning.");
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await expect(page.getByRole("heading", { name: "There is a newer version" })).toBeVisible();
    await expect(page.locator(".conflict")).toContainText("Later edit from another client.");
    await editor.type("Later edit from another client.");
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save my version", exact: true }).click(),
    ]);
    await expect(page.locator(".document-body")).toContainText("Human edit from the desktop.");
    const saved = await readFile(server.documentPath, "utf8");
    assert.match(saved, /Concurrent edit from another client/);
    assert.match(saved, /Second edit after the warning/);
    assert.match(saved, /Later edit from another client/);
  });

  await t.test("Library: a read-only bundle's asset cannot be edited", async () => {
    await go(page, "/library/search");
    await search("vendor-backup");
    await openResult("vendor-backup");
    await expect(page.locator(".markdown")).toContainText("Use the vendor tool.");
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
  });

  await t.test("Library: create knowledge; copy a skill; a refused copy changes nothing", async () => {
    await nav("Library").click();
    await page.goto(`${server.origin}/library/files?bundle=personal&path=knowledge`);
    await page.getByRole("button", { name: "New knowledge", exact: true }).click();
    await page.getByRole("textbox", { name: "Name of the new knowledge", exact: true }).fill("desktop-created");
    await Promise.all([
      answered(page, "/api/documents/create-file"),
      page.getByRole("button", { name: "Create", exact: true }).click(),
    ]);
    await editor.paste("# Desktop created\n\nA synthetic note written by the UI through AKM.\n");
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
    assert.match(
      await readFile(path.join(server.root, "personal/knowledge/desktop-created.md"), "utf8"),
      /synthetic note written/,
    );
    const copyToShared = async () => {
      await page.getByRole("button", { name: "More", exact: true }).click();
      await page.getByRole("button", { name: "Copy to…", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Copy restore-laptop.md" });
      await dialog.getByRole("treeitem", { name: "shared", exact: true }).click();
      await Promise.all([
        answered(page, "/api/desktop/files/copy"),
        dialog.getByRole("button", { name: "Copy here", exact: true }).click(),
      ]);
      return dialog;
    };
    await page.goto(`${server.origin}/library/asset?ref=${encodeURIComponent(server.refs.document)}`);
    await copyToShared();
    await expect(page.getByRole("status").filter({ hasText: "restore-laptop.md copied to shared" })).toBeVisible();
    assert.match(
      await readFile(path.join(server.root, "shared/restore-laptop.md"), "utf8"),
      /personal\/\/knowledge\/restore-laptop/,
    );
    // A second copy to the same place is refused by akm; the dialog shows why and leaves the first copy alone.
    const again = await copyToShared();
    await expect(again.getByRole("alert")).toBeVisible();
  });

  await t.test("Library: a move is a rename on disk; the asset is the same asset in its new bundle", async () => {
    await page.goto(
      `${server.origin}/library/files?${new URLSearchParams({ bundle: "personal", path: "memories", file: "memories/backup-preference.md", ref: server.refs.memory, open: "1" })}`,
    );
    await page
      .getByRole("tree", { name: "Bundle files" })
      .getByRole("treeitem", { name: "backup-preference.md" })
      .focus();
    await page.keyboard.press("ContextMenu");
    await page.getByRole("menuitem", { name: /^Move to…/ }).click();
    const dialog = page.getByRole("dialog", { name: "Move backup-preference.md" });
    await dialog.getByRole("treeitem", { name: "shared", exact: true }).click();
    await dialog.getByRole("button", { name: "Move here", exact: true }).click();
    await expect(page).toHaveURL(/bundle=shared/);
    await expect(page.locator(".document-body")).toContainText("offline copy");
    assert.match(await readFile(path.join(server.root, "shared/backup-preference.md"), "utf8"), /offline copy/);
    await assert.rejects(stat(path.join(server.root, "personal/memories/backup-preference.md")), { code: "ENOENT" });
  });

  await t.test("Review: accept a proposal; a refused decision shows its reason and nothing changes", async () => {
    await nav("Review").click();
    await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
    await page
      .getByRole("region", { name: "Suggested changes" })
      .getByRole("link")
      .filter({ hasText: "review example" })
      .click();
    await page.getByRole("button", { name: "Reject…", exact: true }).click();
    await page.getByRole("textbox", { name: "Details" }).fill("Synthetic review: verify the evidence first.");
    await refuse("**/api/proposals/*/reject", 409, "PROPOSAL_NOT_PENDING", "This proposal is no longer pending.");
    await page.getByRole("button", { name: "Reject change", exact: true }).click();
    // A refused write is not recorded, nothing advances, and the reviewer's input stays.
    await expect(page.getByRole("alert").filter({ hasText: "The decision was not recorded." })).toContainText(
      "no longer pending",
    );
    await expect(page.getByRole("textbox", { name: "Details" })).toHaveValue(/verify the evidence/);
    await expect(page.getByRole("heading", { name: "review example", exact: true })).toBeVisible();
    await Promise.all([
      answered(page, /^\/api\/proposals\/[^/]+\/reject$/),
      page.getByRole("button", { name: "Reject change", exact: true }).click(),
    ]);
    // The next proposal opens by itself, and the Last line (no toast, no Dismiss step) says what was rejected, with Reopen….
    await expect(page.getByRole("heading", { name: "review example", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Selected change" }).getByRole("heading", { level: 2 }),
    ).toBeFocused();
    await expect(page.getByRole("region", { name: "Selected change" }).getByText(/^Last: Rejected/)).toBeVisible();
    await page
      .getByRole("region", { name: "Suggested changes" })
      .getByRole("link")
      .filter({ hasText: "recovery checklist" })
      .click();
    await page.screenshot({ path: path.join(screenshots, "review-desktop.png"), fullPage: true });
    await page.getByRole("button", { name: "Accept…", exact: true }).click();
    await Promise.all([
      answered(page, /^\/api\/proposals\/[^/]+\/accept$/),
      page.getByRole("button", { name: "Accept change", exact: true }).click(),
    ]);
    await expect(
      page.getByRole("region", { name: "Selected change" }).getByText(/^Last: Accepted “recovery checklist”/),
    ).toBeVisible();
    assert.match(
      await readFile(path.join(server.root, "personal/knowledge/recovery-checklist.md"), "utf8"),
      /Preserve the original backup/,
    );
    await expect(nav("Review")).not.toContainText("3");
  });

  await t.test("Activity: opens its views from recorded measurements; a failed read is shown", async () => {
    await nav("Activity").click();
    await expect(page.getByRole("heading", { name: "Health checks", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, "activity-desktop.png"), fullPage: true });
    await page.getByRole("link", { name: "Improve impact", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Is review keeping up?", exact: true })).toBeVisible();
    await refuse("**/api/improve/impact*", 500, "INTERNAL_ERROR", "Impact could not be read.");
    await page.reload();
    await expect(page.getByText("Impact could not be read.")).toBeVisible();
  });

  await t.test("Activity: a recorded task run and an improve run open in place; Back returns focus", async () => {
    await go(page, "/activity/overview?view=runs");
    await page.getByRole("button", { name: "synthetic-failure", exact: true }).click();
    const task = page.getByRole("region", { name: "Task run details", exact: true });
    await expect(task).toBeFocused();
    await expect(task).toContainText("Failed");
    await task.getByText("timeout", { exact: true }).click();
    await expect(task).toContainText("Synthetic timeout");
    // The chart of the latest improve runs opens first; its table lists each run with a button.
    await page
      .getByRole("region", { name: "Latest improve runs", exact: true })
      .getByRole("button", { name: "Table", exact: true })
      .click();
    const inspect = page.getByRole("button", { name: "Open run synthetic-improve", exact: true });
    await inspect.click();
    const run = page.getByRole("region", { name: "Improve run details", exact: true });
    await expect(
      run.getByRole("table", { name: "Model calls by process, agent or connection, and model" }),
    ).toContainText("reflect");
    await run.getByRole("button", { name: "Back to runs", exact: true }).click();
    await expect(inspect).toBeFocused();
  });

  await t.test("Activity: the run timeline draws the recorded runs and lists them as a table", async () => {
    await go(page, "/activity/overview?view=runs");
    const timeline = page.getByRole("region", { name: "Run timeline", exact: true });
    // One mark per recorded run: the failed task run, the improve run and the fixture's index build.
    await expect(timeline.locator("#activity-run-timeline svg")).toBeVisible();
    await timeline.getByRole("button", { name: "Table", exact: true }).click();
    const cells = (name) => timeline.getByRole("row", { name: new RegExp(`^${name}`) }).getByRole("cell");
    await expect(cells("synthetic-failure").nth(0)).toHaveText("1");
    await expect(cells("synthetic-failure").nth(1)).toHaveText("1");
    await expect(cells("Improve").nth(1)).toHaveText("0");
  });

  await t.test("Activity: a workflow run is listed and opens its trace", async () => {
    // A finished run with one step, written as akm's workflow engine journals it.
    const db = new DatabaseSync(path.join(server.root, "data", "state.db"));
    const at = new Date(Date.now() - 5 * 60000).toISOString();
    try {
      db.prepare(
        `INSERT INTO workflow_runs (id, workflow_ref, scope_key, workflow_entry_id, workflow_title, status, params_json,
           current_step_id, created_at, updated_at, completed_at, agent_harness)
         VALUES ('77777777-7777-4777-8777-777777777777', 'personal//workflows/release', 'dir:v1:x', NULL, 'Release check',
           'completed', '{}', NULL, ?, ?, ?, 'claude')`,
      ).run(at, at, at);
      db.prepare(
        `INSERT INTO workflow_run_steps (run_id, step_id, step_title, instructions, completion_json, sequence_index, status)
         VALUES ('77777777-7777-4777-8777-777777777777', 'collect', 'Collect changes', '', '[]', 0, 'completed')`,
      ).run();
    } finally {
      db.close();
    }
    // The page was already on Runs: Refresh reads the new run.
    await go(page, "/activity/overview?view=runs");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const runs = page.getByRole("table", { name: /^Workflow runs/ });
    await expect(runs).toContainText("Claude Code");
    await runs.getByRole("link", { name: "Release check", exact: true }).click();
    const trace = page.getByRole("region", { name: "Workflow run trace", exact: true });
    await expect(trace).toBeFocused();
    await expect(trace.getByRole("heading", { name: "Release check" })).toBeVisible();
    await expect(trace).toContainText("Collect changes");
    await expect(trace).toContainText("No steps have started yet.");
  });

  await t.test(
    "Library: the mind map shows the library's types and tags, and a chosen one's assets link to their pages",
    async () => {
      await go(page, "/library/map");
      await expect(page.getByRole("heading", { level: 1, name: "Library" })).toBeVisible();
      // The map keeps Library's tabs.
      await expect(page.getByRole("navigation", { name: "Library views" }).getByRole("link")).toHaveText([
        "Search",
        "Files",
        "Map",
      ]);
      const map = page.locator(".mind-map");
      await expect(map).toBeVisible();
      const figures = page.getByRole("complementary", { name: "Details" });
      const filters = page.locator(".show-menu");
      await expect(filters.locator("label", { hasText: /^Knowledge/ })).toHaveCount(1);
      // Env and secret files are never on the map.
      await expect(map.getByRole("button", { name: /^(env|secrets?)\b/i })).toHaveCount(0);
      await expect(filters).not.toContainText(/\b(env|secrets?)\b/i);
      // Choosing a type fills the column beside the map, and what a filter finds links to its page.
      await map.getByRole("button", { name: /^Knowledge: / }).click();
      await expect(figures.getByRole("heading", { level: 2 })).toHaveText("Knowledge");
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await pick(page, "Most read");
      await figures.locator(".read-row a").first().click();
      await expect(page).toHaveURL(/\/library\/search\?ref=/);
      await expect(page.locator(".markdown")).toBeVisible();
    },
  );

  await t.test("Activity: the replay plays the period's searches, reads and feedback", async () => {
    await go(page, "/activity/replay");
    const replay = page.getByRole("region", { name: "Activity replay", exact: true });
    await expect(replay.getByRole("slider", { name: "Playhead" })).toBeVisible();
    // At the end of the period the figures are the fixture's: three searches for "backup" and one for "missing restore steps".
    await replay.getByRole("slider", { name: "Playhead" }).evaluate((input) => {
      input.value = input.max;
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
    // The fixture's four searches are counted beside the ones that found nothing, and its events are in the log.
    await expect(replay.getByRole("heading", { name: /^Searches with no results/ })).toContainText("of 4");
    await replay
      .locator("section", { hasText: "Latest events" })
      .getByRole("button", { name: /^Show all/ })
      .click();
    await expect(replay.locator("section", { hasText: "Latest events" }).locator(".rows")).toContainText(
      "“missing restore steps”",
    );
    await expect(replay.getByRole("button", { name: "Play from start", exact: true })).toBeEnabled();
  });

  await t.test("Activity: charts follow the chosen appearance", async () => {
    await go(page, "/activity/overview?view=retrieval");
    const label = page.locator("#activity-operations svg text").first();
    await expect(label).toBeVisible();
    const appearance = page.getByRole("combobox", { name: "Appearance" });
    await appearance.selectOption("light");
    await expect.poll(() => label.getAttribute("fill")).toBeTruthy();
    const light = await label.getAttribute("fill");
    await appearance.selectOption("dark");
    await expect.poll(() => label.getAttribute("fill")).not.toBe(light);
    await appearance.selectOption("system");
  });

  await t.test("Settings: a bundle setting persists; a refused save keeps the form", async () => {
    await nav("Settings").click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, "settings-desktop.png"), fullPage: true });
    await page
      .getByRole("article", { name: "Bundle shared", exact: true })
      .getByRole("link", { name: "Manage shared", exact: true })
      .click();
    const management = page.getByRole("article", { name: "Manage bundle shared", exact: true });
    await management.getByRole("checkbox", { name: "Enabled", exact: true }).uncheck();
    await refuse("**/api/bundles/settings", 409, "CONFIG_CONFLICT", "The configuration changed. Reload it.");
    await management.getByRole("button", { name: "Save shared settings", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "The configuration changed" })).toBeVisible();
    await management.getByRole("button", { name: "Save shared settings", exact: true }).click();
    await expect(management.getByRole("button", { name: "Save shared settings", exact: true })).toBeEnabled();
    const config = JSON.parse(await readFile(path.join(server.root, "config/config.json"), "utf8"));
    assert.equal(config.bundles.shared.enabled, false);
    assert.deepEqual(errors, []);
  });
  await t.test(
    "Settings: Browse folders asks the app's folder dialog; outside the app it says so and typing still works",
    async () => {
      await go(page, "/settings/bundles");
      const source = page.getByLabel("Location", { exact: true });
      await source.fill("/tmp/typed-by-hand");
      const dialogRequest = page.waitForResponse((r) => r.url().endsWith("/api/desktop/pick-folder"));
      await page.getByRole("button", { name: "Browse folders…", exact: true }).click();
      const response = await dialogRequest;
      assert.equal(response.status(), 400);
      assert.equal((await response.json()).code, "FOLDER_DIALOG_FAILED");
      await expect(
        page.getByRole("alert").filter({ hasText: "The folder dialog is available in the AKM Desktop app" }),
      ).toBeVisible();
      await expect(source).toHaveValue("/tmp/typed-by-hand");
      await expect(source).toBeFocused();
    },
  );
  console.log(`Screenshots: ${screenshots}`);
});

test("Library: the link map draws an asset's recorded links, both ways, and follows them", {
  timeout: 120000,
}, async (t) => {
  // A page that cross-references the restore checklist and a page nobody wrote.
  const server = await launchFixture({
    configureFixture: async (fixture) => {
      await writeFile(
        path.join(fixture.root, "personal/knowledge/recovery-index.md"),
        "---\ntitle: Recovery index\ndescription: Synthetic page of links\nxrefs:\n  - knowledge/restore-laptop\n  - knowledge/not-written-yet\n---\n# Recovery index\n\nSee the checklist.\n",
      );
      akm(fixture, ["index"]);
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 1000 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const map = page.getByRole("group", { name: /^Links of / });
  const openMap = async () => {
    await page.getByRole("button", { name: "Related assets", exact: true }).click();
    await page.getByRole("button", { name: "Link map", exact: true }).click();
  };
  await open(page, server, `/library/asset?ref=${encodeURIComponent("personal//knowledge/recovery-index")}`);
  await openMap();
  await expect(map).toContainText("Links to");
  // The target nobody wrote is named, and is not a link.
  await expect(map).toContainText("Cross-reference (missing)");
  await expect(map).toContainText("knowledge/not-written-yet");
  await expect(map.getByRole("link")).toHaveCount(1);
  await map.getByRole("link", { name: "Cross-reference: knowledge/restore-laptop", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Restore a laptop", exact: true })).toBeVisible();
  // From the other end the same link is on the left.
  await openMap();
  await expect(map).toContainText("Linked from");
  await expect(map.getByRole("link", { name: "Cross-reference: knowledge/recovery-index", exact: true })).toBeVisible();
  assert.deepEqual(errors, []);
});

test("a Git bundle whose repository cannot be read says so instead of showing a clean one", async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => mkdir(path.join(fixture.root, "personal/.git")),
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/settings/bundles");
  await expect(page.getByText(/not a git repository/).first()).toBeVisible();
  await expect(page.getByText("Clean", { exact: true })).toHaveCount(0);
  await expect(page.getByText("No commits", { exact: true })).toHaveCount(0);
  await expect(page.getByText("Detached HEAD", { exact: true })).toHaveCount(0);
});

test("Source history shows each commit's own author, date and subject and offers no origin filter", async (t) => {
  const server = await launchFixture({ git: true });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/activity/history");
  const commit = page.locator(".commit").filter({ hasText: "Add verified recovery step" });
  await expect(commit).toContainText("by Synthetic UI test");
  await expect(commit.locator(".commit-head time")).not.toBeEmpty();
  await expect(page.getByText("Made by")).toHaveCount(0);
  await expect(page.locator(".commit .badge")).toHaveCount(0);
});

test("an asset whose improvement read fails says why, not only that the context is unavailable", async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await page.route("**/api/asset/improve*", (route) =>
    route.fulfill({
      status: 500,
      json: { ok: false, code: "INTERNAL_ERROR", error: "Synthetic improve read failure." },
    }),
  );
  await open(page, server, `/library/search?ref=${encodeURIComponent(server.refs.document)}`);
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Details", exact: true }).click();
  await expect(page.getByText("This history could not load. Synthetic improve read failure.")).toBeVisible();
});

test("new content goes where akm says: the working stash when no write target is configured", async (t) => {
  const server = await launchFixture({
    configureFixture: async (fixture) => {
      const file = path.join(fixture.root, "config/config.json");
      const config = JSON.parse(await readFile(file, "utf8"));
      delete config.defaultWriteTarget;
      config.defaultBundle = "shared";
      await writeFile(file, JSON.stringify(config));
    },
  });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/library/files");
  const akmAnswer = (await server.call("/api/bundles")).body.data.writeTarget.name;
  assert.equal(akmAnswer, "personal", "AKM_BUNDLE_DIR is the working stash, not the default bundle");
  // Files with no bundle in its address opens the bundle new content goes to.
  await expect(page.getByRole("navigation", { name: "File location", exact: true })).toContainText("personal");
});
