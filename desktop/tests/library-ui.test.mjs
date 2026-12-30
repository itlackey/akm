// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// Search, compare and an asset's page: what they say, and that the address holds what is shown.

import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { answered, launchFixture, open, projectsAndConnections } from "./support.mjs";

const wide = `---
title: Service table
description: Every service with its command
---
# Service table

| Service | Owner | Command | Log | When it fails | Contact |
| --- | --- | --- | --- | --- | --- |
| [Database](restore-laptop.md) | Platform | restart the database service | /var/log/database/main.log | Read the first error in the log | platform |
`;

async function session(t, options = {}) {
  const server = await launchFixture(options);
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, [], "no browser runtime errors"));
  await open(page, server);
  return { server, page, visit: (route) => page.goto(server.origin + route) };
}
const results = (page) => page.getByRole("region", { name: "Search results" });
const rows = (page) => results(page).getByRole("listitem");
const heading = (page, name) => page.getByRole("heading", { level: 1, name, exact: true });
const inAddress = (page, name) => new URL(page.url()).searchParams.getAll(name);

test("the search", async (t) => {
  const { server, page, visit } = await session(t, { assetCount: 70, configureFixture: projectsAndConnections });
  const { total } = (await server.call("/api/search?q=&belief=current&limit=200")).body.data;

  await t.test("a result has the asset's title, and ten of them fit the window", async () => {
    await visit("/library/search");
    await expect(rows(page).first()).toBeVisible();
    const seen = await rows(page).evaluateAll(
      (found) => found.filter((row) => row.getBoundingClientRect().bottom <= innerHeight).length,
    );
    assert.ok(seen >= 10, `${seen} results are in view`);
    await visit("/library/search?q=backup");
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toContainText("Knowledge in personal");
  });

  await t.test("words are searched once the typing pauses, and the list stays until the answer is there", async () => {
    await visit("/library/search");
    await expect(rows(page)).toHaveCount(50);
    const asked = [];
    let answer;
    const held = new Promise((resolve) => (answer = resolve));
    await page.route("**/api/search?*", async (route) => {
      asked.push(new URL(route.request().url()).searchParams.get("q"));
      await held;
      await route.continue();
    });
    const box = page.locator('main input[type="search"]');
    await box.pressSequentially("backup", { delay: 40 });
    await expect(page).toHaveURL(/q=backup/);
    await expect(page.getByText("Searching…")).toBeVisible();
    await expect(rows(page)).toHaveCount(50);
    answer();
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toBeVisible();
    await expect(rows(page)).not.toHaveCount(50);
    assert.deepEqual(asked, ["backup"]);
    await expect(box).toBeFocused();
    await expect(box).toHaveValue("backup");
    await page.unroute("**/api/search?*");
  });

  await t.test("Show more loads the rest in place, and the way back keeps them", async () => {
    await visit("/library/search");
    await expect(page.getByText(`Showing 50 of ${total} assets`)).toHaveCount(2);
    // Longer than a page waits for its answer before it opens.
    await page.route("**/api/search?*", (route) =>
      new Promise((go) => setTimeout(go, 400)).then(() => route.continue()),
    );
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(rows(page)).toHaveCount(total);
    await expect(page.getByRole("button", { name: "Show more" })).toHaveCount(0);
    // The button is gone, and focus went on to the first result it brought.
    await expect(rows(page).nth(50).getByRole("link")).toBeFocused();
    await page.unroute("**/api/search?*");
    await page.keyboard.press("Enter");
    await page.getByRole("link", { name: "Search results" }).click();
    await expect(rows(page).nth(50).getByRole("link")).toBeFocused();
    await expect(rows(page)).toHaveCount(total);
  });

  await t.test("a search that finds nothing says so, and offers what helps", async () => {
    await visit("/library/search?q=zzqqxx");
    await expect(page.getByText("No assets match “zzqqxx”. Try other words.")).toBeVisible();
    await expect(page.getByRole("button", { name: "Create asset" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Clear filters" })).toHaveCount(0);
    // Weak matches can hide that the asset is missing, so the way to write it is under them too.
    await visit("/library/search?q=backup");
    await results(page).getByRole("button", { name: "Create asset" }).click();
    await expect(page.getByRole("dialog", { name: "Create asset" }).getByLabel("Name")).toHaveValue("backup");
    await page.keyboard.press("Escape");
    await page.route("**/api/search?*", (route) =>
      route.fulfill({ json: { ok: true, data: { schemaVersion: 1, hits: [], total: 0, warnings: [] } } }),
    );
    await visit("/library/search");
    await expect(results(page).getByText("There are no assets yet.")).toBeVisible();
    await expect(results(page).getByRole("button", { name: "Create asset" })).toBeVisible();
    await page.unroute("**/api/search?*");
    await visit("/library/search?q=backup&type=workflow");
    await results(page).getByRole("link", { name: "Clear filters" }).click();
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toBeVisible();
    assert.deepEqual(inAddress(page, "q"), ["backup"], "the words stay");
  });

  await t.test("an index that needs attention is said, with akm's words", async () => {
    await page.route(
      "**/api/search?*",
      async (route) => {
        const response = await route.fetch();
        const json = await response.json();
        json.data.warnings = ["run `akm index`"];
        await route.fulfill({ response, json });
      },
      { times: 1 },
    );
    await visit("/library/search?q=backup");
    const notice = page.locator(".notice").filter({ hasText: "These results can be incomplete" });
    await expect(notice).toContainText("run `akm index`");
    await expect(notice.getByRole("link", { name: "Open Bundles" })).toBeVisible();
  });

  await t.test("a search opened from a project says so, and can leave it", async () => {
    // The project "notes" reads every bundle; "docs" also has a filter that no asset passes.
    await visit("/library/search?q=backup&project=docs");
    await expect(page.getByText("Showing only the assets that the project docs uses.")).toBeVisible();
    await expect(page.getByText("No assets match “backup”.")).toBeVisible();
    // The words and the project stay together: a new search is still the project's.
    await page.getByRole("searchbox", { name: "Search library" }).fill("restore");
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/project=docs/);
    await results(page).getByRole("link", { name: "Clear filters" }).click();
    await expect(rows(page).first()).toBeVisible();
    assert.deepEqual(inAddress(page, "project"), []);
    await expect(page.getByText("Showing only the assets")).toHaveCount(0);

    await visit("/library/search?q=backup&project=notes&bundle=personal");
    const bundle = page.getByRole("combobox", { name: "Bundle" });
    await expect(bundle).toHaveValue("personal");
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toBeVisible();
    await expect(rows(page).filter({ hasText: "Shared backup" })).toHaveCount(0);
    await page.getByRole("link", { name: "Search the whole library" }).click();
    await expect(bundle).toHaveValue("personal");
    assert.deepEqual(inAddress(page, "bundle"), ["personal"], "only the project is left");
  });

  await t.test("two assets are chosen in the list and compared, and the address holds both", async () => {
    await visit("/library/search?q=backup");
    await page.getByRole("link", { name: "Compare assets" }).click();
    await expect(page.getByText("Choose the first of two assets to compare.")).toBeVisible();
    await page.getByRole("link", { name: "Choose Restore a laptop" }).click();
    await expect(page.getByText("Choose an asset to compare with Restore a laptop.")).toBeVisible();
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toContainText("Chosen");
    // The second one can be found with another search.
    await page.getByRole("searchbox", { name: "Search library" }).fill("shared");
    await page.keyboard.press("Enter");
    // The results before had it too, in a link that leads back to them.
    await expect(rows(page).filter({ hasText: "Restore a laptop" })).toHaveCount(0);
    await page.getByRole("link", { name: "Compare with Shared backup" }).click();
    await expect(heading(page, "Compare assets")).toBeVisible();
    assert.equal(inAddress(page, "compare").length, 2);
    await page.reload();
    const header = page.locator(".page-header");
    await expect(header.getByRole("link", { name: "Restore a laptop" })).toBeVisible();
    await expect(header.getByRole("link", { name: "Shared backup" })).toBeVisible();
    await page.getByRole("link", { name: "Search results" }).click();
    await expect(page.getByRole("searchbox", { name: "Search library" })).toHaveValue("shared");
    assert.deepEqual(inAddress(page, "compare"), []);
  });

  await t.test("searches with no results are a page with a way back, and each can become an asset", async () => {
    const lastAt = new Date(Date.now() - 86_400_000).toISOString();
    const misses = Array.from({ length: 60 }, (_, i) => ({ query: `unknown thing ${i}`, count: i ? 1 : 3, lastAt }));
    await page.route("**/api/search/misses?*", (route) =>
      route.fulfill({ json: { ok: true, data: { available: true, searches: 90, foundNothing: 62, misses } } }),
    );
    await page.setViewportSize({ width: 390, height: 844 });
    await visit("/library/search");
    await page.getByRole("link", { name: "Searches with no results" }).click();
    await expect(heading(page, "Searches with no results")).toBeVisible();
    await expect(page.getByText("62 of 90 searches in the last 30 days")).toBeVisible();
    const list = page.getByRole("table", { name: "Searches with no results" }).locator("tbody tr");
    await expect(list.nth(0)).toContainText("Searched 3 times, last 1 day ago");
    await expect(list.nth(1)).toContainText("Searched once, 1 day ago");
    const button = await list.nth(0).getByRole("button", { name: "Create asset for unknown thing 0" }).boundingBox();
    assert.ok(button.x >= 0 && button.x + button.width <= 390, "the action is on the screen of a phone");
    await expect(page.getByText("Showing 50 of 60 searches")).toBeVisible();
    await page.getByRole("button", { name: "Show more" }).click();
    await expect(list).toHaveCount(60);
    await page.getByRole("link", { name: "Search", exact: true }).click();
    await expect(page.getByRole("searchbox", { name: "Search library" })).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 900 });
  });
});

test("an asset's page", async (t) => {
  const { server, page, visit } = await session(t, {
    git: true,
    configureFixture: (fixture) => writeFile(path.join(fixture.root, "personal/knowledge/services.md"), wide),
  });
  const asset = (ref, rest = "") => `/library/search?q=backup&ref=${encodeURIComponent(ref)}${rest}`;
  const view = (name) => page.getByRole("navigation", { name: "Asset views" }).getByRole("link", { name, exact: true });
  const feedback = page.getByRole("region", { name: "Feedback" });
  const toast = (text) => page.getByRole("status").filter({ hasText: text });

  await t.test("each view has an address, a page title and the same header", async () => {
    await visit(asset(server.refs.document));
    for (const name of ["Related", "History", "Source", "Details"]) {
      await view(name).click();
      await expect(view(name)).toHaveAttribute("aria-current", "page");
      assert.deepEqual(inAddress(page, "view"), [name.toLowerCase()]);
      await expect(page).toHaveTitle(`${name}, Restore a laptop · Library · AKM Desktop`);
      await expect(heading(page, "Restore a laptop")).toBeVisible();
    }
    await page.reload();
    await expect(view("Details")).toHaveAttribute("aria-current", "page");
    await expect(page.getByText(server.refs.document, { exact: true })).toBeVisible();
  });

  await t.test("Related lists the links in the text, both ways, with the assets' titles", async () => {
    await visit(asset("personal//knowledge/services", "&view=related"));
    await expect(page.getByRole("heading", { name: "Links to", exact: true })).toBeVisible();
    const row = page.getByRole("listitem").filter({ has: page.getByRole("link", { name: "Restore a laptop" }) });
    await expect(row).toContainText("Knowledge in personal");
    await row.getByRole("link").click();
    await expect(heading(page, "Restore a laptop")).toBeVisible();
    await view("Related").click();
    await expect(page.getByRole("heading", { name: "Linked from", exact: true })).toBeVisible();
    await expect(page.getByRole("link", { name: "Service table", exact: true })).toBeVisible();
  });

  await t.test("History opens a change in the address, and says when a bundle keeps no versions", async () => {
    await visit(asset(server.refs.document, "&view=history"));
    const change = page.getByRole("link", { name: /Add verified recovery step/ });
    await change.click();
    await expect(page.getByText("A committed verification step.")).toBeVisible();
    await page.reload();
    await expect(page.getByText("A committed verification step.")).toBeVisible();
    await change.click();
    await expect(page.getByText("A committed verification step.")).toHaveCount(0);
    await visit(asset(server.refs.shared, "&view=history"));
    await expect(page.getByText("This bundle is not in Git, so past versions are not kept.")).toBeVisible();
  });

  await t.test("feedback is answered in place, and only “Not right” asks why", async () => {
    await visit(asset(server.refs.document));
    await feedback.getByRole("button", { name: "Not right" }).click();
    await feedback.getByRole("textbox", { name: /What is not right/ }).fill("The step has another name.");
    await Promise.all([
      answered(page, "/api/feedback"),
      feedback.getByRole("button", { name: "Send feedback" }).click(),
    ]);
    await expect(feedback).toContainText("You said this was not right.");
    await feedback.getByRole("link", { name: "See all feedback" }).click();
    await expect(page.getByText("Not right: The step has another name.")).toBeVisible();
    await view("Read").click();
    await Promise.all([answered(page, "/api/feedback"), feedback.getByRole("button", { name: "Helpful" }).click()]);
    await expect(feedback).toContainText("You said this was helpful.");
  });

  await t.test("a change is made where its text occurs once, and Undo takes it back", async () => {
    await visit(asset(server.refs.document));
    await feedback.getByRole("link", { name: "Correct a mistake" }).click();
    await page.getByRole("textbox", { name: "Text to replace" }).fill("not in this asset");
    await page.getByRole("textbox", { name: "New text" }).fill("Verify the checksum twice");
    await page.getByRole("textbox", { name: "What is wrong" }).fill("Once is not enough");
    await page.getByRole("textbox", { name: "Where the right text comes from" }).fill("docs/restore.md");
    await page.getByRole("button", { name: "Make correction" }).click();
    await expect(page.getByText("This text is not in the asset. Copy it exactly.")).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Text to replace" })).toBeFocused();
    await page.getByRole("textbox", { name: "Text to replace" }).fill("Verify the checksum");
    await Promise.all([answered(page, "/api/feedback"), page.getByRole("button", { name: "Make correction" }).click()]);
    await expect(page.locator(".document-body")).toContainText("Verify the checksum twice");
    assert.match(await readFile(server.documentPath, "utf8"), /Verify the checksum twice/);
    await Promise.all([
      answered(page, /\/api\/proposals\/.+\/revert/),
      toast("Restore a laptop changed").getByRole("button", { name: "Undo" }).click(),
    ]);
    await expect(page.locator(".document-body")).not.toContainText("Verify the checksum twice");
    assert.doesNotMatch(await readFile(server.documentPath, "utf8"), /Verify the checksum twice/);
  });

  await t.test("Archive goes back to the results, and Undo restores the asset", async () => {
    await visit("/library/search?q=backup");
    const row = rows(page).filter({ hasText: "Restore a laptop" });
    await row.getByRole("link").click();
    await Promise.all([answered(page, "/api/asset/retire"), page.getByRole("button", { name: "Archive" }).click()]);
    await expect(page).toHaveURL(/\/library\/search\?q=backup$/);
    await expect(row).toHaveCount(0);
    await assert.rejects(readFile(server.documentPath, "utf8"));
    await Promise.all([
      answered(page, /\/api\/proposals\/.+\/revert/),
      toast("Restore a laptop archived").getByRole("button", { name: "Undo" }).click(),
    ]);
    await expect(row).toBeVisible();
    assert.match(await readFile(server.documentPath, "utf8"), /Verify the checksum/);
  });

  await t.test("the way back is kept by a link in the text, and Archive goes there", async () => {
    const from = { ref: "personal//knowledge/services", returnTo: "/library/map?view=use" };
    await visit(`/library/asset?${new URLSearchParams(from)}`);
    await page.locator(".document-body").getByRole("link", { name: "Database" }).click();
    await expect(heading(page, "Restore a laptop")).toBeVisible();
    await expect(page.getByRole("link", { name: "Search results" })).toHaveCount(0);
    await expect(page.getByRole("navigation", { name: "Breadcrumb" }).getByRole("link")).toHaveText(["Map"]);
    await Promise.all([answered(page, "/api/asset/retire"), page.getByRole("button", { name: "Archive" }).click()]);
    await expect(page).toHaveURL(/\/library\/map\?view=use$/);
    await Promise.all([
      answered(page, /\/api\/proposals\/.+\/revert/),
      toast("Restore a laptop archived").getByRole("button", { name: "Undo" }).click(),
    ]);
  });

  await t.test("a wide table scrolls inside the document, not the page", async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await visit(asset("personal//knowledge/services"));
    await expect(page.getByRole("table")).toBeVisible();
    const size = await page.evaluate(() => {
      const table = document.querySelector(".md table").parentElement;
      const page = document.documentElement;
      return { page: page.scrollWidth - page.clientWidth, table: table.scrollWidth - table.clientWidth };
    });
    assert.ok(size.page <= 0, `the page scrolls sideways by ${size.page}px`);
    assert.ok(size.table > 0, "the table has more than fits, and can be scrolled to it");
  });
});
