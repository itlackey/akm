// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import AxeBuilder from "@axe-core/playwright";
import { chromium, expect } from "@playwright/test";
import { launchFixture, open } from "./support.mjs";

const configOf = async (server) => JSON.parse(await readFile(path.join(server.root, "config/config.json"), "utf8"));
async function session(t, options) {
  const server = await launchFixture(options);
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  return { server, page, errors };
}
const said = (page, text) => page.getByRole("status").filter({ hasText: text });

test("Bundles: a row each, one bundle on its own page, and add, update, rename and remove from there", {
  timeout: 240000,
}, async (t) => {
  const notes = "field-notes";
  const { server, page, errors } = await session(t, {
    configureFixture: async (fixture) => {
      await mkdir(path.join(fixture.root, notes, "knowledge"), { recursive: true });
      await writeFile(
        path.join(fixture.root, notes, "knowledge/first.md"),
        "---\ntitle: First note\ndescription: Synthetic note\n---\n# First note\n\nA synthetic note.\n",
      );
    },
  });
  await open(page, server, "/settings/bundles");
  const table = page.getByRole("table", { name: "Bundles" });
  await expect(table.getByRole("row", { name: /^personal Default/ })).toBeVisible();
  await expect(table.getByRole("row", { name: /^vendor Read only/ })).toBeVisible();
  // What the index holds is one line, and a feature that is off says how to turn it on.
  await expect(page.getByText(/^\d+ assets indexed/)).toBeVisible();
  await expect(page.getByRole("link", { name: "Turn it on" })).toHaveAttribute("href", /section=search-settings$/);

  // Add: a form of its own; the new bundle is a row, and nothing else on the page moved.
  await page.getByRole("link", { name: "Add bundle" }).click();
  await expect(page.getByRole("heading", { name: "Add a bundle" })).toBeFocused();
  await page.getByLabel("Location").fill(path.join(server.root, "not-there"));
  await page.getByRole("button", { name: "Add bundle" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "The bundle was not added" })).toBeVisible();
  await expect(page.getByLabel("Location")).toHaveValue(/not-there$/);
  await page.getByLabel("Location").fill(path.join(server.root, notes));
  await page.getByRole("button", { name: "Add bundle" }).click();
  await expect(said(page, `Bundle “${notes}” added`)).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/bundles$/);

  // The whole row opens the bundle, on its own address, with no other bundle on the page.
  await table
    .getByRole("row", { name: new RegExp(`^${notes}`) })
    .getByRole("cell")
    .last()
    .click();
  await expect(page).toHaveURL(new RegExp(`manage=${notes}$`));
  await expect(page.getByRole("heading", { name: notes, exact: true })).toBeFocused();
  await expect(table).toHaveCount(0);
  await expect(page.getByRole("main").getByText("personal", { exact: true })).toHaveCount(0);

  // Update has an answer, and what cannot be saved yet is not offered.
  await expect(page.getByRole("button", { name: "Save changes" })).toBeDisabled();
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(said(page, `Bundle “${notes}” updated`)).toBeVisible();

  // Rename: first what it changes, then the rename; the page follows the name.
  await page.getByRole("button", { name: "Rename…" }).click();
  await expect(page.getByLabel("New name")).toBeFocused();
  await expect(page.getByRole("button", { name: "Preview rename" })).toBeDisabled();
  await page.getByLabel("New name").fill("journal");
  await page.getByRole("button", { name: "Preview rename" }).click();
  await expect(page.getByText(`1 asset will move from ${notes} to journal.`)).toBeVisible();
  assert.ok((await configOf(server)).bundles[notes], "a preview writes nothing");
  await page.getByRole("button", { name: "Rename bundle" }).click();
  await expect(said(page, `Bundle “${notes}” renamed to “journal”`)).toBeVisible();
  await expect(page).toHaveURL(/manage=journal$/);
  await expect(page.getByRole("heading", { name: "journal", exact: true })).toBeVisible();
  assert.equal((await configOf(server)).bundles[notes], undefined);

  // Remove: asks first, and says that the files stay.
  await page.getByRole("button", { name: "Remove…" }).click();
  const dialog = page.getByRole("dialog", { name: "Remove journal?" });
  await expect(dialog).toContainText("Your files stay where they are.");
  await dialog.getByRole("button", { name: "Remove bundle" }).click();
  await expect(page).toHaveURL(/\/settings\/bundles$/);
  await expect(table.getByRole("link", { name: "journal" })).toHaveCount(0);
  assert.equal((await configOf(server)).bundles.journal, undefined);
  assert.match(await readFile(path.join(server.root, notes, "knowledge/first.md"), "utf8"), /First note/);

  // The default bundle cannot be turned off here, and says what to do; an unknown name says so.
  await page.goto(`${server.origin}/settings/bundles?manage=personal`);
  const uses = page.getByRole("checkbox", { name: "akm uses this bundle" });
  await expect(uses).toBeDisabled();
  await expect(uses).toHaveAccessibleDescription(/Choose another one before you turn it off/);
  await page.goto(`${server.origin}/settings/bundles?manage=nothing`);
  await expect(page.getByText("There is no bundle named “nothing”.")).toBeVisible();
  assert.deepEqual(errors, []);
});

test("Bundles: a library without an index says so and can be indexed from there", { timeout: 120000 }, async (t) => {
  const { server, page } = await session(t, {
    configureFixture: async (fixture) => rm(path.join(fixture.env.AKM_DATA_DIR, "index.db"), { force: true }),
  });
  await open(page, server, "/settings/bundles");
  await expect(page.getByText("Search is not working")).toBeVisible();
  await page.getByRole("button", { name: "Index the library" }).click();
  await expect(said(page, /assets indexed/)).toBeVisible();
  await expect(page.getByText("Search is not working")).toHaveCount(0);
});

test("Configuration: a group is saved alone, the edits of the others stay, and the boxes say what akm does", {
  timeout: 120000,
}, async (t) => {
  const { server, page, errors } = await session(t);
  await open(page, server, "/settings/config");
  const sections = page.getByRole("navigation", { name: "Configuration sections" });
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toBeDisabled();
  await expect(page.getByRole("button", { name: "Reset changes" })).toHaveCount(0);
  // Not set in this config, and on in akm: the box is ticked, and nothing waits to be saved.
  await expect(page.getByRole("checkbox", { name: "Require a reason for negative feedback" })).toBeChecked();
  // One edit in one group, one in another, and a look at another section of Settings.
  await page.getByLabel("Archive undecided changes after (days)").fill("30");
  await expect(page.getByText("1 unsaved change", { exact: true }).first()).toBeVisible();
  await sections.getByRole("link", { name: "Command output" }).click();
  await expect(page.getByRole("heading", { name: "Command output" })).toBeFocused();
  await page.getByLabel("Detail").selectOption("full");
  await page.getByRole("link", { name: "Bundles", exact: true }).click();
  await expect(page.locator("#configured-bundles")).toBeVisible();
  await page.getByRole("link", { name: "Configuration", exact: true }).click();
  await sections.getByRole("link", { name: "Command output" }).click();
  await expect(page.getByLabel("Detail")).toHaveValue("full");
  await save.click();
  await expect(said(page, "Settings saved")).toBeVisible();
  let config = await configOf(server);
  assert.equal(config.output.detail, "full");
  assert.equal(config.archiveRetentionDays, undefined, "the other group was not saved with it");
  await sections.getByRole("link", { name: "Library defaults" }).click();
  await expect(page.getByLabel("Archive undecided changes after (days)")).toHaveValue("30");
  await page.getByRole("button", { name: "Reset changes" }).click();
  await expect(page.getByLabel("Archive undecided changes after (days)")).toHaveValue("");
  await expect(save).toBeDisabled();
  await page.getByRole("checkbox", { name: "Require a reason for negative feedback" }).uncheck();
  await save.click();
  await expect.poll(async () => (await configOf(server)).feedback?.requireReason).toBe(false);
  config = await configOf(server);
  assert.equal(config.archiveRetentionDays, undefined);

  // Advanced: every setting in use is a closed list, and nothing on the page is wider than it.
  await sections.getByRole("link", { name: "Advanced" }).click();
  await expect(page.getByRole("table", { name: "All current settings" })).toBeHidden();
  await page.getByText("All current settings").first().click();
  await expect(page.getByRole("row", { name: /^feedback\.requireReason false config\.json/ })).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 900 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth), false, `${width}px`);
    const axe = await new AxeBuilder({ page }).analyze();
    assert.deepEqual(
      axe.violations.map((violation) => violation.id),
      [],
      `axe at ${width}px`,
    );
  }
  assert.deepEqual(errors, []);
});

test("Settings: leaving unsaved changes asks first, and moving inside Settings keeps them", {
  timeout: 180000,
}, async (t) => {
  const { server, page, errors } = await session(t);
  const sections = page.getByRole("navigation", { name: "Configuration sections" });
  const tab = (name) =>
    page.getByRole("navigation", { name: "Settings views" }).getByRole("link", { name, exact: true });
  const main = page.getByRole("navigation", { name: "Primary navigation" });
  const question = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const days = page.getByLabel("Archive undecided changes after (days)");
  const before = await configOf(server);
  await open(page, server, "/library/search");
  await main.getByRole("link", { name: "Settings" }).click();
  await tab("Configuration").click();
  await days.fill("30");
  await sections.getByRole("link", { name: "Search model" }).click();
  await page.getByLabel("Where the model runs").selectOption({ label: "Another endpoint" });
  await page.getByLabel("Model", { exact: true }).fill("synthetic-model");
  await sections.getByRole("link", { name: "Advanced" }).click();
  await page.getByLabel("Key", { exact: true }).fill("improve.enabled");

  // Another group and another part of Settings lose nothing, so nothing is asked, and each group says it has changes.
  await tab("Software").click();
  await expect(page.locator(".software")).toBeVisible();
  await tab("Configuration").click();
  await expect(question).toHaveCount(0);
  await expect(days).toHaveValue("30");
  for (const name of ["Library defaults", "Search model", "Advanced"])
    await expect(sections.getByRole("link", { name: new RegExp(`^${name}.*unsaved change`) })).toBeVisible();
  await expect(sections.getByRole("link", { name: "Usage reports", exact: true })).toBeVisible();
  await sections.getByRole("link", { name: /^Search model/ }).click();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("synthetic-model");
  await sections.getByRole("link", { name: /^Advanced/ }).click();
  await expect(page.getByLabel("Key", { exact: true })).toHaveValue("improve.enabled");
  await sections.getByRole("link", { name: /^Library defaults/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).locator("option")).toHaveText([
    "Library defaults (unsaved)",
    "Search",
    "Search model (unsaved)",
    "Command output",
    "Usage reports",
    "Advanced (unsaved)",
  ]);
  await page.setViewportSize({ width: 1280, height: 900 });

  // Leaving Settings asks, by a link and by closing the window; Keep editing changes nothing.
  await main.getByRole("link", { name: "Library" }).click();
  await expect(question).toContainText("Your changes in Configuration have not been saved.");
  await question.getByRole("button", { name: "Keep editing" }).click();
  await expect(page).toHaveURL(/\/settings\/config/);
  await expect(days).toHaveValue("30");
  const [closing] = await Promise.all([page.waitForEvent("dialog"), page.close({ runBeforeUnload: true })]);
  assert.equal(closing.type(), "beforeunload");
  await closing.dismiss();
  await expect(days).toHaveValue("30");
  await main.getByRole("link", { name: "Library" }).click();
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/\/library\//);
  await main.getByRole("link", { name: "Settings" }).click();
  await expect(days).toHaveValue("");
  assert.deepEqual(await configOf(server), before, "nothing was saved on the way");

  // Saved changes are not asked about.
  await days.fill("45");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(said(page, "Settings saved")).toBeVisible();
  await main.getByRole("link", { name: "Library" }).click();
  await expect(page).toHaveURL(/\/library\//);
  await expect(question).toHaveCount(0);

  // A bundle's form ends with its page: every way out asks, Back included, and a rename waits for the save.
  await page.goto(`${server.origin}/settings/bundles`);
  await page.getByRole("link", { name: "shared", exact: true }).click();
  const files = page.getByRole("checkbox", { name: "akm can change files in this bundle" });
  await files.uncheck();
  const rename = page.getByRole("button", { name: "Rename…" });
  await expect(rename).toBeDisabled();
  await expect(rename).toHaveAccessibleDescription("Save your changes above first.");
  await tab("Configuration").click();
  await expect(question).toContainText("Your changes to “shared” have not been saved.");
  await question.getByRole("button", { name: "Keep editing" }).click();
  await page.goBack();
  await expect(question).toBeVisible();
  await question.getByRole("button", { name: "Keep editing" }).click();
  await expect(page).toHaveURL(/manage=shared$/);
  await expect(files).not.toBeChecked();
  await page.goBack();
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect(page).toHaveURL(/\/settings\/bundles$/);
  assert.equal((await configOf(server)).bundles.shared.writable, true);
  await page.getByRole("link", { name: "shared", exact: true }).click();
  await files.uncheck();
  await page.getByRole("button", { name: "Remove…" }).click();
  await page.getByRole("dialog", { name: "Remove shared?" }).getByRole("button", { name: "Remove bundle" }).click();
  await expect(said(page, "Bundle “shared” removed")).toBeVisible();
  await expect(question, "what was removed has no changes to lose").toHaveCount(0);

  // The form for a new bundle, too.
  await page.getByRole("link", { name: "Add bundle" }).click();
  await page.getByLabel("Name (optional)").fill("notes");
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(question).toContainText("This bundle has not been added.");
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.locator("#configured-bundles")).toBeVisible();
  assert.deepEqual(errors, []);
});

test("Configuration: the address of every section opens it", { timeout: 60000 }, async (t) => {
  const { server, page } = await session(t);
  await open(page, server, "/settings/config");
  for (const [id, name] of [
    ["library-settings", "Library defaults"],
    ["search-settings", "Search"],
    ["embedding-settings", "Search model"],
    ["output-settings", "Command output"],
    ["usage-report-settings", "Usage reports"],
    ["advanced-settings", "Advanced"],
  ]) {
    await page.goto(`${server.origin}/settings/config?section=${id}`);
    await expect(page.getByRole("heading", { name, exact: true, level: 2 })).toBeFocused();
  }
});

test("Settings: the tabs keep their place from section to section, and each section keeps one width", {
  timeout: 120000,
}, async (t) => {
  const { server, page } = await session(t);
  await page.setViewportSize({ width: 1440, height: 900 });
  const places = [];
  for (const [route, ready] of [
    ["bundles", "#configured-bundles"],
    ["connections", "main h2"],
    ["config", "#library-settings"],
    ["software", ".software h2"],
  ]) {
    await open(page, server, `/settings/${route}`);
    await expect(page.locator(ready).first()).toBeVisible();
    places.push(
      await page.evaluate((name) => {
        const tabs = document.querySelector("main .tabs").getBoundingClientRect();
        const section = document.querySelector("main .tabs").closest("header").nextElementSibling;
        return { name, top: tabs.top, left: tabs.left, width: section.getBoundingClientRect().width };
      }, route),
    );
  }
  for (const key of ["top", "left", "width"])
    assert.equal(new Set(places.map((place) => place[key])).size, 1, `${key}: ${JSON.stringify(places)}`);
});
