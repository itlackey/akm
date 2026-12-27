// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, readFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { answered, documentEditor, go, launchFixture, tabStops } from "./support.mjs";

test("reviewed human workflows prevent dead ends and preserve focus and source", { timeout: 180000 }, async (t) => {
  const app = await launchFixture({ proposals: true, metrics: true });
  t.after(() => app.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(app.url);
  const navigate = (href) => go(page, href);
  const workspace = page.getByRole("region", { name: "Asset workspace", exact: true });
  const editor = documentEditor(page);
  const original = await readFile(app.documentPath, "utf8");

  await t.test("narrow browsing moves focus into content and back to the same result", async () => {
    await navigate("/library/search?q=backup");
    const result = page.locator(".library-hit-content").filter({ hasText: "restore laptop" });
    await result.focus();
    await page.keyboard.press("Enter");
    const heading = workspace.getByRole("heading", { level: 1 });
    await expect(heading).toBeFocused();
    await expect(workspace.locator(".document-body")).toContainText("Verify the checksum");
    assert.ok(
      await heading.evaluate(
        (el) => el.getBoundingClientRect().top >= document.querySelector(".topbar").getBoundingClientRect().bottom,
      ),
      "Focused heading is not hidden by sticky navigation",
    );
    await expect(page.getByRole("region", { name: "Search results" })).toBeHidden();
    await workspace.getByRole("link", { name: /Search results/ }).click();
    await expect(result).toBeFocused();
    await expect(page).toHaveURL(/q=backup/);
    await result.click();
    await expect(page.getByRole("searchbox", { name: "Search library" })).toBeHidden();
    await page.keyboard.press("Control+k");
    await expect(page.getByRole("searchbox", { name: "Search library" })).toBeFocused();
    await expect(page.getByRole("searchbox", { name: "Search library" })).toHaveValue("backup");
    await result.click();
  });
  await t.test(
    "Copy to… opens the folder picker; a copy over the original is refused; cancel returns focus",
    async () => {
      await workspace.getByRole("button", { name: "More", exact: true }).click();
      await workspace.getByRole("button", { name: "Copy to…", exact: true }).click();
      const dialog = page.getByRole("dialog", { name: "Copy restore-laptop.md" });
      await expect(dialog.getByRole("tree", { name: "Folders" })).toBeVisible();
      // Nothing is left to try where the original is, under its own name.
      const copy = dialog.getByRole("button", { name: "Copy here", exact: true });
      await expect(copy).toHaveAttribute("aria-disabled", "true");
      await expect(dialog.getByRole("status")).toHaveText("It is in personal/knowledge now.");
      // A name that is taken is akm's to refuse, and the refusal stays in the dialog.
      await dialog.getByLabel("Name of the copy").fill("review-example.md");
      await Promise.all([answered(page, "/api/desktop/files/copy"), copy.click()]);
      await expect(dialog.getByRole("alert")).toBeVisible();
      assert.equal(await readFile(app.documentPath, "utf8"), original);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(workspace.getByRole("button", { name: "More", exact: true })).toBeFocused();
      assert.equal(await readFile(app.documentPath, "utf8"), original);
    },
  );
  await t.test("unsaved drafts are explicit, survive reload and can be discarded without saving", async () => {
    await workspace.getByRole("link", { name: "Edit", exact: true }).click();
    const draft = `${original}\nUnsaved review fixture.\n`;
    await editor.type("Unsaved review fixture.");
    const status = workspace.locator(".editor-status");
    await expect(status).toContainText("Unsaved changes");
    // Session-only draft survives a renderer reload; no live source writes.
    await page.reload();
    assert.equal(await editor.text(), draft);
    await expect(status).toContainText("Unsaved draft restored");
    await workspace.getByRole("button", { name: "Discard draft…", exact: true }).click();
    await workspace.getByRole("button", { name: "Keep editing", exact: true }).click();
    await expect(workspace.getByRole("button", { name: "Discard draft…", exact: true })).toBeFocused();
    assert.equal(await editor.text(), draft);
    await workspace.getByRole("button", { name: "Discard draft…", exact: true }).click();
    await workspace.getByRole("button", { name: "Discard draft", exact: true }).click();
    await expect(editor.body).not.toContainText("Unsaved review fixture.");
    await expect(workspace.getByRole("heading", { name: "Restore a laptop" })).toBeFocused();
    await expect(workspace.getByRole("button", { name: "Save changes", exact: true })).toBeDisabled();
    assert.equal(await readFile(app.documentPath, "utf8"), original);
    await workspace.getByRole("link", { name: "Cancel", exact: true }).click();
    await expect(workspace.locator(".document-body")).toContainText("Verify the checksum");
    await expect(page).toHaveURL(/\/library\/files\?/);
    await page.getByRole("link", { name: "Back to the asset", exact: true }).click();
    await workspace.getByRole("link", { name: /Search results/ }).click();
    await expect(page.locator(".library-hit-content").filter({ hasText: "restore laptop" })).toBeFocused();
  });
  await t.test(
    "narrow review focuses selected detail and returns to queue; new files have no broken link",
    async () => {
      await navigate("/review");
      const item = page.locator(".review-item").filter({ hasText: "recovery checklist" });
      await item.focus();
      await page.keyboard.press("Enter");
      const detail = page.getByRole("region", { name: "Selected change", exact: true });
      await expect(detail.locator(".proposal-title h2")).toBeFocused();
      await expect(detail).toContainText("New asset");
      await expect(detail.getByRole("link", { name: "Open in Files", exact: true })).toHaveCount(0);
      await detail.getByRole("link", { name: "All suggested changes", exact: true }).click();
      await expect(item).toBeFocused();
    },
  );
  await t.test("Home: a refresh keeps focus and is announced; counts and links carry their meaning", async () => {
    await navigate("/");
    const check = page.getByRole("button", { name: "Check health" });
    await expect(check).toBeVisible();
    // The count beside the heading is read with what it counts, and the item link says where it goes.
    await expect(page.locator(".home-count")).toHaveText(/^\d+ items? needs? attention$/);
    await expect(page.getByRole("link", { name: /^See check: Task failure rate, in health details$/ })).toBeVisible();
    await expect(page.getByRole("link", { name: /^See runs: 1 task run failed, in run history$/ })).toBeVisible();
    // Started from the keyboard, the refresh says so in a live region and leaves focus on its button.
    const snapshot = page.getByRole("status").filter({ hasText: /^Check(ed|ing)/ });
    await check.focus();
    await page.keyboard.press("Enter");
    await expect(snapshot).toHaveText(/^Checked /);
    await expect(check).toBeFocused();
    await expect(page.locator(".home-attention")).toBeVisible();
    // The refresh has ended: a busy page ignores the next press, and a slow machine can still show the last refresh.
    await expect(page.locator(".home-page")).toHaveAttribute("aria-busy", "false");
    // A retry takes its own button away when it starts, so focus goes to the refresh control, never to the page.
    let failing = true;
    await page.route("**/api/overview?*", (route) => (failing ? route.abort() : route.continue()));
    await page.keyboard.press("Enter");
    const retry = page.getByRole("button", { name: "Try again" });
    await expect(retry).toBeVisible();
    failing = false;
    await retry.focus();
    await page.keyboard.press("Enter");
    await expect(retry).toHaveCount(0);
    await expect(check).toBeFocused();
    await expect(page.locator(".home-concerns")).toBeVisible();
    await page.unroute("**/api/overview?*");
  });
  await t.test(
    "Activity health: checks are headings, counts and tones are said, a probe and a refresh keep the view and are announced",
    async () => {
      await navigate("/activity/overview");
      const health = page.locator("#health");
      await expect(health).toBeVisible();
      // The header says what did not run as a sentence, in the words the status line uses.
      await expect(page.locator(".health-overview p")).toHaveText(/^Checked .*\. 2 turned off, 3 not checked\.$/);
      // A group's heading says its count in words; a check is a heading of its own, with the id as separate text and
      // its evidence named by the same label.
      await expect(page.getByRole("heading", { level: 3, name: "Warnings 1 check", exact: true })).toBeVisible();
      const check = page.locator("#health-check-task-fail-rate");
      await expect(check.getByRole("heading", { level: 4, name: "Task failure rate", exact: true })).toBeVisible();
      await expect(check.locator(".check-id")).toHaveText("Check id: task-fail-rate");
      await expect(check.locator("summary")).toHaveText("Details of Task failure rate");
      // An attention link says its tone, and its text and action are separate phrases in a correct singular.
      await expect(
        page.getByRole("link", {
          name: "Warning: 1 health warning: Task failure rate. See checks",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.getByRole("link", { name: "Failure: 1 failed task run this week. See runs", exact: true }),
      ).toBeVisible();
      // Run all checks from the keyboard: its note is its description, the section is busy, one status line says the
      // start and the result, and focus stays on the button.
      const run = page.getByRole("button", { name: "Run all checks", exact: true });
      await expect(run).toHaveAccessibleDescription(/uses the network/);
      const said = health.getByRole("status");
      await expect(said).toHaveText("");
      await page.route("**/api/health?*", async (route) => {
        await new Promise((resolve) => setTimeout(resolve, 500));
        await route.continue();
      });
      await run.focus();
      await page.keyboard.press("Enter");
      await expect(health).toHaveAttribute("aria-busy", "true");
      await expect(said).toHaveText("Running all checks…");
      await expect(said).toHaveText(/^Checks finished: .*\b1 warning\b.* passing\.$/, { timeout: 60000 });
      await expect(health).toHaveAttribute("aria-busy", "false");
      await expect(run).toBeFocused();
      await page.unroute("**/api/health?*");
      // Refresh activity keeps the loaded view on screen (the same nodes) and says when it is done.
      await health.evaluate((section) => {
        section.dataset.kept = "yes";
      });
      const refresh = page.getByRole("button", { name: "Refresh", exact: true });
      await refresh.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#activity-status")).toHaveText("Health refreshed.");
      await expect(health).toHaveAttribute("data-kept", "yes");
      await expect(refresh).toBeFocused();
      // Home's link arrives with the check in the address: it is revealed and focused once, on arrival. A refresh
      // after that reloads the same address and leaves focus on its button and the button on screen.
      await navigate("/");
      await page.getByRole("link", { name: "See check: Task failure rate, in health details", exact: true }).focus();
      await page.keyboard.press("Enter");
      await expect(check).toBeFocused();
      await refresh.focus();
      await page.keyboard.press("Enter");
      await expect(page.locator("#activity-status")).toHaveText("Health refreshed.");
      await expect(refresh).toBeFocused();
      await expect(refresh).toBeInViewport();
    },
  );
  await t.test("new content cannot be sent to a read-only bundle", async () => {
    await navigate("/settings/config");
    const target = page.getByRole("combobox", { name: "Save new content in", exact: true });
    await expect(target.locator('option[value="vendor"]')).toBeDisabled();
    await expect(target.locator('option[value="shared"]')).toBeEnabled();
  });
  await t.test("phone layout: the filter panel stays inside the viewport", async () => {
    await navigate("/library/search?q=backup");
    await page.locator("summary", { hasText: "Filters" }).click();
    const panel = await page.evaluate(() => {
      const width = document.documentElement.clientWidth;
      const outside = [...document.querySelectorAll(".filter-panel :is(select, input, button)")]
        .map((e) => ({
          control: e.closest("label")?.firstChild?.textContent?.trim() || e.textContent.trim(),
          left: Math.round(e.getBoundingClientRect().left),
          right: Math.round(e.getBoundingClientRect().right),
        }))
        .filter((e) => e.right > width || e.left < 0);
      const region = document.querySelector(".search-page");
      return { outside, sideways: region.scrollWidth - region.clientWidth };
    });
    assert.deepEqual(panel.outside, [], "every filter control is inside the viewport");
    assert.ok(panel.sideways <= 0, `the search page must not scroll sideways (${panel.sideways}px)`);
    await page.getByRole("button", { name: "Cancel", exact: true }).click();
  });
  await t.test("phone chrome: a one-row bar, one row of tabs with the open one in view, and 44px targets", async () => {
    const small = [];
    for (const [href, ready] of [
      ["/library/search?q=backup", '[aria-label="Library views"]'],
      ["/library/files?bundle=personal&path=knowledge", ".file-breadcrumbs"],
      ["/review", '[aria-label="Review views"]'],
      ["/settings/config", '[aria-label="Settings views"]'],
      ["/activity/overview", '[aria-label="Activity views"]'],
    ]) {
      await navigate(href);
      await expect(page.locator(ready).first()).toBeVisible();
      const facts = await page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        const tabs = document.querySelector(".tabs");
        const selector = ".topbar nav a, .tabs a, .file-breadcrumbs button";
        return {
          barHeight: Math.round(document.querySelector(".topbar").getBoundingClientRect().height),
          tabRows: tabs ? new Set([...tabs.querySelectorAll("a")].map((a) => a.getBoundingClientRect().top)).size : 1,
          openTab: tabs?.querySelector("[aria-current]")?.getBoundingClientRect().toJSON(),
          width,
          targets: [...document.querySelectorAll(selector)]
            .filter((e) => e.getClientRects().length)
            .map((e) => ({
              label: e.textContent.trim(),
              scrolls: !!e.closest(".tabs"),
              height: Math.round(e.getBoundingClientRect().height),
              right: Math.round(e.getBoundingClientRect().right),
            })),
        };
      });
      assert.ok(facts.barHeight <= 64, `${href}: the bar must be one row on a phone (${facts.barHeight}px)`);
      assert.equal(facts.tabRows, 1, `${href}: the tabs are one row`);
      if (facts.openTab)
        assert.ok(
          facts.openTab.left >= 0 && facts.openTab.right <= facts.width,
          `${href}: the open tab is in view (${facts.openTab.left} to ${facts.openTab.right})`,
        );
      small.push(
        ...facts.targets
          .filter((target) => target.height < 44 || (!target.scrolls && target.right > facts.width))
          .map((target) => `${href}: ${target.label} ${target.height}px, right ${target.right}`),
      );
    }
    assert.deepEqual(small, [], "tabs and bar links meet the 44px floor, and bar links stay inside the viewport");
  });
  await t.test("phone keyboard: Files reads in focus order, the folder drawer hands focus back", async () => {
    await navigate("/library/files?bundle=personal&path=knowledge");
    await expect(page.locator(".file-breadcrumbs")).toBeVisible();
    // Folders and the way back; then Create asset, New folder, the filter and Search this bundle.
    for (const [name, controls] of [
      [".files-location", 2],
      [".folder-bar", 4],
    ]) {
      const bar = await tabStops(page, name);
      assert.ok(bar.length >= controls, `${name} has its controls in the tab order (${bar.length})`);
      assert.deepEqual(
        bar.filter((stop) => stop.moved).map((stop) => `${stop.name}: ${stop.moved}`),
        [],
        `Files on a phone: focus order is reading order across ${name}`,
      );
    }
    const folders = page.getByRole("button", { name: "Folders", exact: true });
    const drawer = page.locator(".files-workspace");
    await folders.focus();
    await page.keyboard.press("Enter");
    await expect(drawer).toHaveClass(/tree-open/);
    await expect(page.locator('[role="treeitem"]:focus')).toBeVisible();
    await page.getByRole("button", { name: "Close", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(drawer).not.toHaveClass(/tree-open/);
    await expect(folders, "Close hands focus back to Folders").toBeFocused();
    await folders.focus();
    await page.keyboard.press("Enter");
    await expect(page.locator('[role="treeitem"]:focus')).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(drawer, "Escape closes the folder drawer").not.toHaveClass(/tree-open/);
    await expect(folders, "Escape hands focus back to Folders").toBeFocused();
  });
  await t.test("opening a folder draws its loading state until the listing answers, never an empty table", async () => {
    await mkdir(path.join(app.root, "personal/knowledge/empty-folder"));
    await page.goto(`${app.origin}/library/files?bundle=personal&path=knowledge`);
    const opened = page.locator(".folder-table").getByRole("button", { name: "empty-folder", exact: true });
    await expect(opened).toBeVisible();
    // Every state of the page while the folder opens: whether the opened folder's table is drawn, and what it says.
    await page.evaluate(() => {
      window.folderStates = [];
      new MutationObserver(() => {
        const section = document.querySelector(".folder-content");
        if (
          section?.querySelector(".folder-title")?.textContent === "empty-folder" &&
          section.querySelector(".folder-table")
        )
          window.folderStates.push(section.textContent.replace(/\s+/g, " ").trim());
      }).observe(document.body, { childList: true, subtree: true, characterData: true });
    });
    let answer = () => {};
    const held = new Promise((resolve) => {
      answer = resolve;
    });
    await page.route("**/api/bundles/files?*", async (route) => {
      await held;
      await route.continue();
    });
    await opened.click();
    await expect(page.getByRole("status").filter({ hasText: "Loading the folder…" })).toBeVisible();
    assert.deepEqual(
      await page.evaluate(() => window.folderStates),
      [],
      "the opened folder's table is not drawn before its listing answers",
    );
    answer();
    await expect(page.locator(".folder-content").getByText("This folder is empty.", { exact: true })).toBeVisible();
    await page.unroute("**/api/bundles/files?*");
  });
  await t.test("phone overlays pass axe while open", async () => {
    const violations = [];
    const audit = async (state) => {
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      violations.push(...results.violations.map(({ id, nodes }) => `${state}: ${id} ${nodes[0].target}`));
    };
    await navigate("/library/search?q=backup");
    await page.locator("summary", { hasText: "Filters" }).click();
    await expect(page.locator(".filter-panel")).toBeVisible();
    await audit("filter panel open");
    await page.keyboard.press("Escape");
    await navigate(`/library/search?ref=${encodeURIComponent(app.refs.document)}`);
    await page.getByRole("button", { name: "More", exact: true }).click();
    await expect(page.locator("#asset-actions")).toBeVisible();
    await audit("asset menu open");
    await page.keyboard.press("Escape");
    await navigate("/library/files?bundle=personal&path=knowledge");
    await page.getByRole("button", { name: "Folders", exact: true }).click();
    await expect(page.locator('[role="tree"]')).toBeVisible();
    await audit("folder drawer open");
    assert.deepEqual(violations, [], "axe at 390 with an overlay open");
  });
  await t.test("usage charts are directly visible", async () => {
    await page.setViewportSize({ width: 1280, height: 860 });
    await navigate("/activity/overview?view=retrieval");
    await expect(page.locator("#activity-retrieval-rate svg")).toBeVisible();
  });
  await t.test("the weekly decisions chart follows the Process select, as its table does", async () => {
    // The fixture records no decisions, so two processes with different weeks are added to the measured response.
    await page.route("**/api/improve/impact*", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      const week = (date, judge, rejected) => ({ week: date, judge, you: 1, unknown: 0, rejected, reverted: 0 });
      (body.data ?? body).outcomes = [
        { source: "reflect", weeks: [week("2026-10-19", 4, 1), week("2026-10-26", 2, 3)] },
        { source: "distill", weeks: [week("2026-10-19", 0, 6), week("2026-10-26", 7, 0)] },
      ];
      await route.fulfill({ response, json: body });
    });
    await navigate("/activity/improve");
    const drawing = page.locator("#impact-weekly-outcomes svg");
    await expect(drawing).toBeVisible();
    const table = page.locator("#outcomes .chart-data table").first();
    const process = page.getByRole("combobox", { name: "Process", exact: true });
    await expect(process).toHaveValue("reflect");
    const before = { drawn: await drawing.innerHTML(), listed: await table.textContent() };
    await process.selectOption("distill");
    await expect.poll(() => table.textContent()).not.toBe(before.listed);
    await expect
      .poll(() => drawing.innerHTML(), "the chart is drawn again for the chosen process")
      .not.toBe(before.drawn);
    await page.unroute("**/api/improve/impact*");
  });
  assert.deepEqual(errors, []);
});

test("Files by keyboard: rename, move, new folder, properties and commit are reachable, announced and free of axe violations", {
  timeout: 180000,
}, async (t) => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 860 },
  ]) {
    // Each size starts from the same library: the operations below change it.
    const app = await launchFixture({
      git: true,
      configureFixture: async (fixture) => mkdir(path.join(fixture.root, "personal/knowledge/archive")),
    });
    t.after(() => app.stop());
    const page = await (await browser.newContext({ viewport })).newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(app.url);
    await go(page, "/library/files?bundle=personal&path=knowledge");
    const accessible = async (what) => {
      // Colours are measured at rest, not part-way through a transition.
      await page.evaluate(() => new Promise((resolve) => setTimeout(resolve, 500)));
      const results = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
      assert.deepEqual(
        results.violations.map(({ id, nodes }) => ({
          id,
          nodes: nodes.map((node) => `${node.target} ${node.failureSummary}`),
        })),
        [],
        `${viewport.width}px ${what}: no accessibility violations`,
      );
    };
    const actions = (name) => page.getByRole("button", { name: `Actions for ${name}`, exact: true });
    // The row's menu opens from the keyboard, announces itself, and Escape hands focus back.
    await actions("review-example.md").focus();
    await page.keyboard.press("Enter");
    const menu = page.getByRole("menu", { name: "Actions for review-example.md" });
    await expect(menu).toBeVisible();
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await accessible("menu open");
    await page.keyboard.press("Escape");
    await expect(actions("review-example.md")).toBeFocused();
    // Rename by keyboard: the field takes focus, Enter renames, the status says so.
    await page.keyboard.press("Enter");
    // The second Enter is for the menu's first item, so it waits until the menu has taken focus.
    await expect(menu.getByRole("menuitem").first()).toBeFocused();
    await page.keyboard.press("Enter");
    const field = page.getByRole("textbox", { name: "New name for review-example.md" });
    await expect(field).toBeFocused();
    await field.fill("review-note.md");
    await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
    await expect(
      page.getByRole("status").filter({ hasText: "review-example.md renamed to review-note.md" }),
    ).toBeAttached();
    // Move to… is the keyboard form of dragging: a dialog with the folder tree, Escape cancels and returns focus.
    await actions("review-note.md").focus();
    await page.keyboard.press("Enter");
    await page
      .getByRole("menu", { name: "Actions for review-note.md" })
      .getByRole("menuitem", { name: /^Move to…/ })
      .focus();
    await page.keyboard.press("Enter");
    const dialog = page.getByRole("dialog", { name: "Move review-note.md" });
    await expect(dialog).toBeVisible();
    await accessible("move dialog open");
    await dialog.getByRole("treeitem", { name: "archive" }).focus();
    await page.keyboard.press("Enter");
    await dialog.getByRole("button", { name: "Move here" }).focus();
    await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
    await expect(
      page.getByRole("status").filter({ hasText: "review-note.md moved to knowledge/archive" }),
    ).toBeAttached();
    // New folder: a button, a named field, Enter creates it.
    await page.getByRole("button", { name: "New folder", exact: true }).focus();
    await page.keyboard.press("Enter");
    const folder = page.getByRole("dialog", { name: "New folder" }).getByRole("textbox", { name: "Name" });
    await expect(folder).toBeFocused();
    await folder.fill("drafts");
    await Promise.all([answered(page, "/api/desktop/files/folder"), page.keyboard.press("Enter")]);
    await expect(page.getByRole("row", { name: /^drafts/ })).toBeVisible();
    // Commit opens its list, Enter in the message commits, and the result is announced.
    await page.getByRole("button", { name: /^Commit \d+ files?…$/ }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("dialog", { name: /^Commit changes/ }).getByLabel("Message")).toBeFocused();
    await Promise.all([answered(page, "/api/bundles/commit"), page.keyboard.press("Enter")]);
    await expect(page.getByRole("status").filter({ hasText: /files? committed/ })).toBeVisible();
    await accessible("files after the operations");
    // Properties: the line above the document, its fields and the text of the file are reachable by keyboard; a change is applied through akm.
    await go(page, `/library/edit?${new URLSearchParams({ ref: app.refs.memory })}`);
    await page.getByRole("button", { name: /^Properties, / }).focus();
    await page.keyboard.press("Enter");
    await accessible("properties fields");
    const description = page.getByRole("textbox", { name: "Description" });
    await description.focus();
    await page.keyboard.press("Control+a");
    await page.keyboard.type("Edited from the keyboard");
    await page.keyboard.press("Tab");
    await page.getByRole("button", { name: "Edit as text", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("textbox", { name: "Markdown, with its properties" })).toHaveValue(
      /description: Edited from the keyboard/,
    );
    await accessible("properties editor");
    assert.deepEqual(errors, [], "No browser runtime errors");
    await page.context().close();
  }
});
