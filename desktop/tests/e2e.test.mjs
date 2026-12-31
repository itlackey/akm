// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { appendFile, mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, answered, documentEditor, go, launchFixture, open, pickTheme } from "./support.mjs";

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
    page.getByRole("region", { name: "Search results" }).getByRole("link").filter({ hasText: text }).first().click();
  /** Answer the next call to `pattern` with an error, as the server would. */
  const refuse = (pattern, status, code, error) =>
    page.route(pattern, (route) => route.fulfill({ status, json: { ok: false, code, error } }), { times: 1 });

  await open(page, server);

  await t.test("Home: shows the workspace; a failed read is an error with a retry", async () => {
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();
    await expect(page.locator(".host")).not.toBeEmpty();
    await page.screenshot({ path: path.join(screenshots, "home-desktop.png"), fullPage: true });
    // Until it is asked again: what changed behind the page is read again on its own.
    const failed = { status: 500, json: { ok: false, code: "INTERNAL_ERROR", error: "The checks failed." } };
    await page.route("**/api/health", (route) => route.fulfill(failed));
    await page.getByRole("button", { name: "Check health", exact: true }).click();
    await expect(page.getByRole("alert").filter({ hasText: "The checks failed." })).toBeVisible();
    await page.unroute("**/api/health");
    // A person who tries again gets a new run of the checks, not the failure that is kept.
    await Promise.all([
      page.waitForRequest("**/api/health/check"),
      page.getByRole("button", { name: "Try again", exact: true }).click(),
    ]);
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
      const row = main.locator(".changes li").first();
      await row.locator("time").click();
      await expect(page).toHaveURL(/\/review\/[^/]+$/);

      const clear = main.getByRole("region", { name: "Nothing needs attention" });
      const healthy = async (route) => {
        const json = await (await route.fetch()).json();
        const { data } = json;
        const passing = (check) => ({ ...check, status: "pass", reason: undefined });
        data.hardChecks = data.hardChecks.map(passing);
        data.advisories = [{ name: "cli-version", status: "unknown", reason: "not-probed", message: "" }];
        await route.fulfill({ json });
      };
      const noRuns = async (route) => {
        const json = await (await route.fetch()).json();
        await route.fulfill({ json: { ...json, data: { ...json.data, runs: [] } } });
      };
      await page.route("**/api/health", healthy);
      await page.route("**/api/*/runs?*", noRuns);
      await page.route("**/api/proposals?*", async (route) => {
        const json = await (await route.fetch()).json();
        await route.fulfill({ json: { ok: true, data: { ...json.data, totalCount: 0, fullCount: 0, proposals: [] } } });
      });
      await go(page, "/");
      await page.getByRole("button", { name: "Check health", exact: true }).click();
      await expect(clear).toContainText(/^Nothing needs attention/);
      await expect(clear).toContainText(/Checked just now\s*$/);
      await expect(main.getByRole("heading", { level: 2 })).toHaveText([
        "Nothing needs attention",
        "No runs this week",
      ]);
      // A queue that could not be read is not an empty one.
      await page.route("**/api/proposals?*", (route) => route.abort());
      await go(page, "/activity/health");
      await go(page, "/");
      await expect(main).toContainText("Not up to date: suggested changes.");
      await expect(clear).toHaveCount(0);
      await page.unroute("**/api/proposals?*");
      // Nor is a list of runs that could not be read a list with no failures.
      await page.route("**/api/tasks/runs?*", (route) => route.abort());
      await go(page, "/activity/health");
      await go(page, "/");
      await expect(main).toContainText("Not up to date: runs.");
      await expect(clear).toHaveCount(0);
      await go(page, "/activity/health");
      await expect(main).toContainText("Not up to date: runs.");
      // A view reads again behind what it shows, so an answer can still be on its way.
      await page.unrouteAll({ behavior: "wait" });
    },
  );

  await t.test(
    "Library: related assets list a stored-embedding match with its score (before any edit re-indexes it)",
    async () => {
      await go(page, `/library/asset?ref=${encodeURIComponent(server.refs.document)}`);
      await page.getByRole("link", { name: "Related", exact: true }).click();
      const match = page
        .getByRole("region", { name: "Similar assets" })
        .getByRole("listitem")
        .filter({ hasText: "Shared backup" });
      await expect(match).toContainText("Knowledge in shared, 99% similar");
      await go(page, "/library/search");
      await expect(searchBox).toBeVisible();
    },
  );

  await t.test("Library: search, read, edit and save; a concurrent change keeps the draft", async () => {
    await nav("Library").click();
    await expect(page).toHaveURL(/\/library\/search/);
    await search("backup");
    await openResult("Restore a laptop");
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
    // The message says so and holds the way on; nothing is written over the other version before it was compared.
    const conflict = page.getByRole("region", { name: "Newer version" });
    await expect(conflict.getByRole("alert")).toHaveText(
      "This file changed while you were editing. Your text is safe.",
    );
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    await expect(page.getByRole("button", { name: "Save my version", exact: true })).toHaveCount(0);
    assert.equal(await editor.text(), draft);
    await conflict.getByRole("button", { name: "Compare and save", exact: true }).click();
    await expect(conflict).toContainText("Concurrent edit from another client.");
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
    await expect(conflict).toHaveCount(0);
    await editor.type("Second edit after the warning.");
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await conflict.getByRole("button", { name: "Compare and save", exact: true }).click();
    await expect(conflict).toContainText("Later edit from another client.");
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
    await openResult("Vendor backup");
    await expect(page.locator(".markdown")).toContainText("Use the vendor tool.");
    await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveCount(0);
  });

  await t.test("Library: create knowledge; copy a skill; a refused copy changes nothing", async () => {
    await nav("Library").click();
    await page.goto(`${server.origin}/library/files?bundle=personal&path=knowledge`);
    await page.getByRole("button", { name: "Create asset", exact: true }).click();
    const form = page.getByRole("dialog", { name: "Create asset" });
    await form.getByLabel("Name").fill("desktop-created");
    await Promise.all([
      answered(page, "/api/documents/create-file"),
      form.getByRole("button", { name: "Create asset", exact: true }).click(),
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
    // What was opened takes the focus once it is there.
    await expect(page.locator(".document-body")).toContainText("offline copy");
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
      .filter({ hasText: "Review example" })
      .click();
    await page.getByRole("button", { name: "Reject change", exact: true }).click();
    const reject = page.getByRole("dialog", { name: "Reject Review example?" });
    await reject.getByRole("textbox", { name: "Details" }).fill("Synthetic review: verify the evidence first.");
    await refuse("**/api/proposals/*/reject", 409, "PROPOSAL_NOT_PENDING", "This proposal is no longer pending.");
    await reject.getByRole("button", { name: "Reject change", exact: true }).click();
    // A refused write is not recorded, nothing advances, and the reviewer's input stays.
    await expect(reject.getByRole("alert")).toContainText("This suggested change was already decided.");
    await expect(reject.getByRole("textbox", { name: "Details" })).toHaveValue(/verify the evidence/);
    await Promise.all([
      answered(page, /^\/api\/proposals\/[^/]+\/reject$/),
      reject.getByRole("button", { name: "Reject change", exact: true }).click(),
    ]);
    // The next change opens by itself, and a toast says what was rejected and takes it back.
    await expect(page.getByRole("heading", { name: "Review example", exact: true })).toHaveCount(0);
    await expect(
      page.getByRole("region", { name: "Selected change" }).getByRole("heading", { level: 2 }),
    ).toBeFocused();
    const toast = (text) => page.locator("[data-toast]").filter({ hasText: text });
    await expect(toast("Review example rejected").getByRole("button", { name: "Undo" })).toBeVisible();
    await page
      .getByRole("region", { name: "Suggested changes" })
      .getByRole("link")
      .filter({ hasText: "Recovery checklist" })
      .click();
    await page.screenshot({ path: path.join(screenshots, "review-desktop.png"), fullPage: true });
    // This one adds an asset, which has no Undo, so it is asked about.
    await page.getByRole("button", { name: "Accept change", exact: true }).click();
    await Promise.all([
      answered(page, /^\/api\/proposals\/[^/]+\/accept$/),
      page.getByRole("dialog").getByRole("button", { name: "Accept change", exact: true }).click(),
    ]);
    await expect(toast("Recovery checklist accepted")).toBeVisible();
    assert.match(
      await readFile(path.join(server.root, "personal/knowledge/recovery-checklist.md"), "utf8"),
      /Preserve the original backup/,
    );
    await expect(nav("Review")).not.toContainText("3");
  });

  await t.test("Activity: opens its views from recorded measurements; a failed read is shown", async () => {
    await nav("Activity").click();
    await expect(page.getByRole("heading", { name: "Other checks", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, "activity-desktop.png"), fullPage: true });
    await page.getByRole("link", { name: "Insights", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Are accepted changes holding up?", exact: true })).toBeVisible();
    await refuse("**/api/improve/impact*", 500, "INTERNAL_ERROR", "Impact could not be read.");
    await page.reload();
    await expect(page.getByText("Impact could not be read.")).toBeVisible();
  });

  await t.test(
    "Activity: a recorded task run and an improve run open on their own page; Back returns focus",
    async () => {
      await go(page, "/activity/runs");
      const list = page.getByRole("table", { name: "Runs, newest first" });
      await list.getByRole("link", { name: "synthetic-failure", exact: true }).click();
      await expect(page.getByRole("heading", { level: 1, name: "synthetic-failure", exact: true })).toBeVisible();
      const failure = page.getByRole("region", { name: "What failed", exact: true });
      await expect(failure).toContainText("It took longer than allowed");
      await expect(failure).toContainText("Synthetic timeout");
      await page.getByRole("link", { name: "Runs", exact: true }).click();
      await expect(list.getByRole("link", { name: "synthetic-failure", exact: true })).toBeFocused();
      const improve = list.getByRole("link", { name: "Improve run", exact: true });
      await improve.click();
      await expect(page.getByRole("table", { name: "Model use" })).toContainText("Suggesting edits");
      await page.goBack();
      await expect(improve).toBeFocused();
    },
  );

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
    await go(page, "/activity/runs");
    await page.getByRole("button", { name: "Refresh", exact: true }).click();
    const runs = page.getByRole("table", { name: "Runs, newest first" });
    await runs.getByRole("link", { name: "Release check", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Release check" })).toBeVisible();
    await expect(page.getByText("Started by Claude Code")).toBeVisible();
    const steps = page.getByRole("table", { name: "Steps, in order" });
    await expect(steps.getByRole("row", { name: /Collect changes/ })).toContainText("Completed");
    // No unit of it recorded a start, so there is no clock to draw it on.
    await expect(steps.getByRole("columnheader")).toHaveCount(3);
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
      await map.getByRole("button", { name: /^Knowledge \d/ }).click();
      await expect(figures.getByRole("heading", { level: 2 })).toHaveText("Knowledge");
      await page.getByRole("button", { name: "Use", exact: true }).click();
      await figures.locator(".rows a").first().click();
      await expect(page).toHaveURL(/\/library\/asset\?ref=.*&returnTo=%2Flibrary%2Fmap%3F/);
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
    await replay.locator("section", { hasText: "Latest events" }).getByRole("button", { name: "Show more" }).click();
    await expect(replay.locator("section", { hasText: "Latest events" }).locator(".rows")).toContainText(
      "“missing restore steps”",
    );
    await expect(replay.getByRole("button", { name: "Play from start", exact: true })).toBeEnabled();
  });

  await t.test("Activity: charts follow the chosen appearance", async () => {
    // The fixture has one week of searches, which is a sentence; a chart takes five.
    await page.route("**/api/retrieval*", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      body.data.weekly = [1, 2, 3, 4, 5].map((n) => ({
        week: `2026-10-0${n}`,
        n: 10,
        x: n,
        rate: n / 10,
        partial: false,
      }));
      await route.fulfill({ response, json: body });
    });
    await go(page, "/activity/insights");
    const column = page
      .getByRole("img", { name: /by week/ })
      .locator(".fill")
      .first();
    await expect(column).toBeVisible();
    const colour = () => column.evaluate((element) => getComputedStyle(element).backgroundColor);
    await pickTheme(page, "Light");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
    const light = await colour();
    await pickTheme(page, "Dark");
    await expect.poll(colour).not.toBe(light);
    await pickTheme(page, "Same as the system");
    await page.unroute("**/api/retrieval*");
  });

  await t.test("Settings: a bundle setting persists; a refused save keeps the form", async () => {
    await nav("Settings").click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await page.screenshot({ path: path.join(screenshots, "settings-desktop.png"), fullPage: true });
    await page.getByRole("table", { name: "Bundles" }).getByRole("link", { name: "shared", exact: true }).click();
    await expect(page.getByRole("heading", { name: "shared", exact: true })).toBeFocused();
    const uses = page.getByRole("checkbox", { name: "akm uses this bundle", exact: true });
    const save = page.getByRole("button", { name: "Save changes", exact: true });
    await expect(save).toHaveCount(0);
    await uses.uncheck();
    await refuse("**/api/bundles/settings", 409, "CONFIG_CONFLICT", "The configuration changed. Reload it.");
    await save.click();
    await expect(page.getByRole("alert").filter({ hasText: "The configuration changed" })).toBeVisible();
    await expect(uses).not.toBeChecked();
    await save.click();
    await expect(page.getByRole("status").filter({ hasText: "Bundle “shared” saved" })).toBeVisible();
    // The page says what was saved.
    await expect(page).toHaveURL(/manage=shared$/);
    await expect(page.getByText("Turned off", { exact: true })).toBeVisible();
    const config = JSON.parse(await readFile(path.join(server.root, "config/config.json"), "utf8"));
    assert.equal(config.bundles.shared.enabled, false);
    assert.deepEqual(errors, []);
  });
  await t.test("Settings: Browse folders is off outside the app, with the reason, and typing works", async () => {
    await go(page, "/settings/bundles?add");
    const source = page.getByLabel("Location", { exact: true });
    await source.fill("/tmp/typed-by-hand");
    const browse = page.getByRole("button", { name: "Browse folders…", exact: true });
    await expect(browse).toHaveAttribute("aria-disabled", "true");
    await expect(browse).toHaveAccessibleDescription(/Browse folders opens only in the AKM Desktop app\.$/);
    let asked = 0;
    page.on("request", (request) => (asked += Number(request.url().endsWith("/api/desktop/pick-folder"))));
    await browse.click({ force: true });
    await expect(source).toHaveValue("/tmp/typed-by-hand");
    assert.equal(asked, 0);
  });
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
    await page.getByRole("link", { name: "Related", exact: true }).click();
    await page.getByRole("button", { name: "Map", exact: true }).click();
  };
  await open(page, server, `/library/asset?ref=${encodeURIComponent("personal//knowledge/recovery-index")}`);
  await openMap();
  await expect(map).toContainText("Links to");
  // The target nobody wrote is named, and is not a link.
  await expect(map).toContainText("Cross-reference (missing)");
  await expect(map).toContainText("knowledge/not-written-yet");
  await expect(map.getByRole("link")).toHaveCount(1);
  await map.getByRole("link", { name: "Cross-reference: Restore a laptop", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Restore a laptop", exact: true })).toBeVisible();
  // From the other end the same link is on the left.
  await openMap();
  await expect(map).toContainText("Linked from");
  await expect(map.getByRole("link", { name: "Cross-reference: Recovery index", exact: true })).toBeVisible();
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
  const row = page.getByRole("row", { name: /^personal/ });
  await expect(row.getByText("Git error", { exact: true })).toBeVisible();
  await expect(row.getByRole("cell").last()).toHaveText("No data");
  await row.getByRole("link", { name: "personal", exact: true }).click();
  await expect(page.getByText(/not a git repository/).first()).toBeVisible();
  for (const fact of ["Git branch", "To commit", "Last commit"])
    await expect(page.getByRole("term").filter({ hasText: fact }), `${fact}: nothing is said about it`).toHaveCount(0);
});

test("Source history shows each commit's own author, date and subject and offers no origin filter", async (t) => {
  const server = await launchFixture({ git: true });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  await open(page, server, "/activity/history");
  const commits = page.locator("main ol > li");
  const commit = commits.filter({ hasText: "Add verified recovery step" });
  await expect(commit).toContainText("by Synthetic UI test");
  await expect(commit.locator("time")).not.toBeEmpty();
  await expect(page.getByText("Made by")).toHaveCount(0);
  await expect(commits.locator(".badge")).toHaveCount(0);
  await expect(commit.getByText("knowledge/restore-laptop.md")).toBeVisible();
  // A commit of many files names the first three; the rest is one step away, and a reload still has it.
  const first = commits.filter({ hasText: "Initial synthetic reference library" });
  await expect(first.getByRole("listitem")).toHaveCount(3);
  const more = first.getByRole("button", { name: /^and \d+ more files of / });
  const files = 3 + Number((await more.innerText()).match(/^and (\d+) more$/)[1]);
  await more.click();
  await expect(first.getByRole("listitem")).toHaveCount(files);
  await expect(page).toHaveURL(/\/activity\/history\?commit=[0-9a-f]{40}$/);
  await page.reload();
  await expect(first.getByRole("listitem")).toHaveCount(files);
  // A bundle without Git has nothing to search.
  await open(page, server, "/activity/history?bundle=shared");
  await expect(page.getByText("This bundle is not in Git, so past versions are not kept.")).toBeVisible();
  await expect(page.getByRole("searchbox")).toHaveCount(0);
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
  await page.getByRole("link", { name: "Details", exact: true }).click();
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
