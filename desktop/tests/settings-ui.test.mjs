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
  // What is wrong is said at the field, which has the focus and keeps what was typed.
  const location = page.getByLabel("Location");
  const add = page.getByRole("button", { name: "Add bundle" });
  await add.click();
  await expect(location).toBeFocused();
  await expect(location).toHaveAccessibleDescription(/Enter a location\.$/);
  await location.fill(path.join(server.root, "not-there"));
  await add.click();
  await expect(location).toBeFocused();
  await expect(location).toHaveAccessibleDescription(/There is no folder at .*not-there\.$/);
  await expect(location).toHaveAttribute("aria-invalid", "true");
  await expect(location).toHaveValue(/not-there$/);
  // The home folder's sign works without a shell.
  await location.fill("~/not-there");
  await expect(location).not.toHaveAttribute("aria-invalid");
  await add.click();
  await expect(location).toHaveAccessibleDescription(
    `A folder, a Git address, an npm package or a website. Browse folders opens only in the AKM Desktop app. There is no folder at ${path.join(server.root, "home", "not-there")}.`,
  );
  // akm can always change a folder on this computer, so the box shows it; for an address the person chooses.
  const change = page.getByRole("checkbox", { name: "akm can change files in this bundle" });
  await expect(change).toBeChecked();
  await expect(change).toBeDisabled();
  await location.fill("github:synthetic/repository");
  await expect(change).not.toBeChecked();
  await expect(change).toBeEnabled();
  await location.fill(path.join(server.root, notes));
  await page.getByLabel("Name (optional)").fill("shared");
  await add.click();
  await expect(page.getByLabel("Name (optional)")).toBeFocused();
  await expect(page.getByLabel("Name (optional)")).toHaveAccessibleDescription(
    /A bundle called “shared” already exists\.$/,
  );
  await page.getByLabel("Name (optional)").fill("");
  await add.click();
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

  // Update has an answer.
  await page.getByRole("button", { name: "Update", exact: true }).click();
  await expect(said(page, `Bundle “${notes}” updated`)).toBeVisible();

  // The fields are on the page: nothing to save yet, a name that is taken is said at the name, and a rename first says what it changes.
  const save = page.getByRole("button", { name: "Save changes" });
  const name = page.getByLabel("Name", { exact: true });
  await expect(save).toHaveCount(0);
  await name.fill("shared");
  await save.click();
  await expect(name).toBeFocused();
  await expect(name).toHaveAccessibleDescription(/already/);
  await name.fill("journal");
  await save.click();
  const rename = page.getByRole("dialog", { name: `Rename ${notes} to journal?` });
  await expect(rename).toContainText(`1 asset will move from ${notes} to journal.`);
  assert.ok((await configOf(server)).bundles[notes], "nothing is written before the answer");
  await rename.getByRole("button", { name: "Rename bundle" }).click();
  await expect(said(page, `Bundle “${notes}” renamed to “journal”`)).toBeVisible();
  await expect(page).toHaveURL(/manage=journal$/);
  await expect(page.getByRole("heading", { name: "journal", exact: true })).toBeVisible();
  assert.equal((await configOf(server)).bundles[notes], undefined);

  // Remove: asks first, and says that the files stay.
  await page.getByRole("button", { name: "Remove bundle…", exact: true }).click();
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

test("Bundles: in the app, Browse folders fills the location", { timeout: 60000 }, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await (await browser.newContext({ userAgent: "Synthetic Electron/1.0.0" })).newPage();
  await page.route("**/api/desktop/pick-folder", (route) =>
    route.fulfill({ json: { ok: true, data: { path: "/synthetic/notes" } } }),
  );
  await open(page, server, "/settings/bundles?add");
  await page.getByRole("button", { name: "Browse folders…" }).click();
  await expect(page.getByLabel("Location")).toHaveValue("/synthetic/notes");
  await expect(page.getByLabel("Location")).toBeFocused();
});

test("Bundles: a library without an index says so and can be indexed from there", { timeout: 120000 }, async (t) => {
  const { server, page } = await session(t, {
    configureFixture: async (fixture) => rm(path.join(fixture.env.AKM_DATA_DIR, "index.db"), { force: true }),
  });
  await open(page, server, "/settings/bundles");
  await expect(page.getByText("Search is not working")).toBeVisible();
  await page.getByRole("button", { name: "Refresh the index" }).click();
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
  await expect(save).toHaveCount(0);
  // Not set in this config, and on in akm: the box is ticked, and nothing waits to be saved.
  await expect(page.getByRole("checkbox", { name: "Require a reason for “Not right”" })).toBeChecked();
  // One edit in one group, one in another, and a look at another section of Settings.
  await page.getByLabel("Archive undecided changes after (days)").fill("30");
  await expect(page.getByText("1 unsaved change", { exact: true }).first()).toBeVisible();
  await sections.getByRole("link", { name: "Command output" }).click();
  await expect(page.getByRole("heading", { name: "Command output" })).toBeFocused();
  await page.getByLabel("Detail").selectOption("full");
  await page.getByRole("link", { name: "Bundles", exact: true }).click();
  await expect(page.locator("#configured-bundles")).toBeVisible();
  await page.getByRole("link", { name: /^Configuration/ }).click();
  await sections.getByRole("link", { name: "Command output" }).click();
  await expect(page.getByLabel("Detail")).toHaveValue("full");
  await save.click();
  await expect(said(page, "Settings saved")).toBeVisible();
  let config = await configOf(server);
  assert.equal(config.output.detail, "full");
  assert.equal(config.archiveRetentionDays, undefined, "the other group was not saved with it");
  await sections.getByRole("link", { name: "Library defaults" }).click();
  await expect(page.getByLabel("Archive undecided changes after (days)")).toHaveValue("30");
  await page.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.getByLabel("Archive undecided changes after (days)")).toHaveValue("");
  await expect(save).toHaveCount(0);
  await page.getByRole("checkbox", { name: "Require a reason for “Not right”" }).uncheck();
  await save.click();
  await expect.poll(async () => (await configOf(server)).feedback?.requireReason).toBe(false);
  config = await configOf(server);
  assert.equal(config.archiveRetentionDays, undefined);

  // A value akm refuses is said at its field, in words, and only until it is changed.
  const days = page.getByLabel("Archive undecided changes after (days)");
  await days.fill("-1");
  await save.click();
  await expect(days).toBeFocused();
  await expect(days).toHaveAccessibleDescription(/Enter 0 or more\.$/);
  await expect(page.getByRole("alert")).toHaveCount(0);
  await days.fill("");
  await expect(days).not.toHaveAttribute("aria-invalid");

  // All settings: a line for each thing that is set, and for nothing else.
  await sections.getByRole("link", { name: "All settings" }).click();
  const inUse = page.getByRole("table", { name: "Settings in use" }).locator("tbody tr");
  const reason = inUse.filter({ hasText: /^feedback\.requireReason\s*false/ });
  await expect(reason).toBeVisible();
  await expect(inUse.filter({ hasText: "archiveRetentionDays" })).toHaveCount(0);
  const filter = page.getByRole("searchbox", { name: "Filter the settings" });
  await filter.fill("requirereason");
  await expect(inUse).toHaveCount(1);
  await expect(reason).toBeVisible();
  await filter.fill("no such setting");
  await expect(page.getByText("No setting matches “no such setting”.")).toBeVisible();
  await filter.fill("");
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
  const tabs = page.getByRole("navigation", { name: "Settings views" });
  // The name, and nothing else but the dot's words, so a tab that waits for a save is found too.
  const tab = (name) => tabs.getByRole("link", { name: new RegExp(`^${name}( ?unsaved changes)?$`) });
  const main = page.getByRole("navigation", { name: "Primary navigation" });
  const question = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  const days = page.getByLabel("Archive undecided changes after (days)");
  const before = await configOf(server);
  await open(page, server, "/library/search");
  await main.getByRole("link", { name: "Settings" }).click();
  await tab("Configuration").click();
  await days.fill("30");
  await sections.getByRole("link", { name: "Semantic search" }).click();
  await page.getByRole("checkbox", { name: "Use semantic search" }).check();
  await page.getByLabel("Where the model runs").selectOption({ label: "Another endpoint" });
  await page.getByLabel("Model", { exact: true }).fill("synthetic-model");
  await sections.getByRole("link", { name: "All settings" }).click();
  await page.getByRole("link", { name: "defaultBundle" }).click();
  await page.getByLabel("Value", { exact: true }).selectOption("shared");

  // Another group and another part of Settings lose nothing, so nothing is asked, and each group says it has changes.
  // So does the tab, where nothing of the form is on the page.
  await tab("Software").click();
  await expect(tabs.getByRole("link", { name: /^Configuration ?unsaved changes$/ })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Programs" })).toBeVisible();
  await tab("Configuration").click();
  await expect(question).toHaveCount(0);
  await expect(days).toHaveValue("30");
  for (const name of ["Library defaults", "Semantic search", "All settings"])
    await expect(sections.getByRole("link", { name: new RegExp(`^${name}.*unsaved change`) })).toBeVisible();
  await expect(sections.getByRole("link", { name: "Usage reports", exact: true })).toBeVisible();
  await sections.getByRole("link", { name: /^Semantic search/ }).click();
  await expect(page.getByLabel("Model", { exact: true })).toHaveValue("synthetic-model");
  await sections.getByRole("link", { name: /^All settings/ }).click();
  await expect(page.getByRole("row", { name: /^defaultBundle Not saved shared/ })).toBeVisible();
  await sections.getByRole("link", { name: /^Library defaults/ }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole("combobox", { name: "Section", exact: true }).locator("option")).toHaveText([
    "Library defaults (unsaved)",
    "Semantic search (unsaved)",
    "Background learning",
    "Command output",
    "Usage reports",
    "All settings (unsaved)",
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
  await expect(tabs.getByRole("link", { name: "Configuration", exact: true })).toBeVisible();
  assert.deepEqual(await configOf(server), before, "nothing was saved on the way");

  // Saved changes are not asked about.
  await days.fill("45");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(said(page, "Settings saved")).toBeVisible();
  await main.getByRole("link", { name: "Library" }).click();
  await expect(page).toHaveURL(/\/library\//);
  await expect(question).toHaveCount(0);

  // A bundle's form ends with its page: every way out asks, Back included, and its own name is part of the form.
  await page.goto(`${server.origin}/settings/bundles`);
  await page.getByRole("link", { name: "shared", exact: true }).click();
  const files = page.getByRole("checkbox", { name: "akm can change files in this bundle" });
  await files.uncheck();
  await page.getByLabel("Name", { exact: true }).fill("renamed");
  await expect(page.getByText("2 unsaved changes", { exact: true })).toBeVisible();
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
  await expect(page.locator("#configured-bundles")).toBeVisible();
  assert.equal((await configOf(server)).bundles.shared.writable, true);
  // Both changes at once: the settings, then the name, with no question about what is being saved.
  await page.getByRole("link", { name: "shared", exact: true }).click();
  await files.uncheck();
  await page.getByLabel("Name", { exact: true }).fill("renamed");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page
    .getByRole("dialog", { name: "Rename shared to renamed?" })
    .getByRole("button", { name: "Rename bundle" })
    .click();
  await expect(said(page, "Bundle “shared” renamed to “renamed”")).toBeVisible();
  await expect(page).toHaveURL(/manage=renamed$/);
  await expect(question, "what was saved has no changes to lose").toHaveCount(0);
  const { bundles } = await configOf(server);
  assert.deepEqual([bundles.shared, bundles.renamed.writable], [undefined, false]);

  // The form for a new bundle, too.
  await page.getByRole("link", { name: "Add bundle" }).click();
  await page.getByLabel("Name (optional)").fill("notes");
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(question).toContainText("This bundle has not been added.");
  await question.getByRole("button", { name: "Discard changes" }).click();
  await expect(page.locator("#configured-bundles")).toBeVisible();
  assert.deepEqual(errors, []);
});

test("Semantic search: the link where it is missing leads to its switch, and the page says what is left to do", {
  timeout: 120000,
}, async (t) => {
  const { server, page, errors } = await session(t);
  await page.route("**/api/asset/related?*", (route) =>
    route.fulfill({ json: { ok: true, data: { available: false, matches: [] } } }),
  );
  await open(page, server, `/library/search?ref=${encodeURIComponent(server.refs.document)}&view=related`);
  await page.getByRole("link", { name: "Set up semantic search" }).click();
  await expect(page.getByRole("heading", { name: "Semantic search", exact: true })).toBeFocused();
  await expect(page.getByLabel("Where the model runs")).toHaveCount(0);
  const save = page.getByRole("button", { name: "Save changes" });
  await expect(save).toHaveCount(0);

  // A model that is not complete is not saved, and says so at the field.
  await page.getByRole("checkbox", { name: "Use semantic search" }).check();
  await page.getByLabel("Where the model runs").selectOption({ label: "Another endpoint" });
  await save.click();
  await expect(page.getByLabel("Endpoint")).toBeFocused();
  await expect(page.getByLabel("Model", { exact: true })).toHaveAccessibleDescription("Enter the model's name.");
  assert.equal((await configOf(server)).semanticSearchMode, "off");

  // The switch and the model are saved at once. Nothing is in semantic search until the index is refreshed.
  await page.getByLabel("Endpoint").fill("http://127.0.0.1:9/v1");
  await page.getByLabel("Model", { exact: true }).fill("synthetic-embed");
  await save.click();
  await expect(said(page, "Settings saved")).toBeVisible();
  let config = await configOf(server);
  assert.equal(config.semanticSearchMode, "auto");
  assert.equal(config.embedding.model, "synthetic-embed");
  await expect(page.getByText("Search still uses words alone")).toBeVisible();

  // Nothing answers at that address: the refresh ends, and the page says that semantic search does not work.
  await page.getByRole("button", { name: "Refresh the index" }).click();
  await expect(page.getByText("Semantic search is not working")).toBeVisible({ timeout: 60000 });

  // Off is one setting: the model stays for the next time.
  await page.getByRole("checkbox", { name: "Use semantic search" }).uncheck();
  await save.click();
  await expect(page.getByText("Semantic search is not working")).toHaveCount(0);
  config = await configOf(server);
  assert.equal(config.semanticSearchMode, "off");
  assert.equal(config.embedding.model, "synthetic-embed");
  assert.deepEqual(errors, []);
});

test("Configuration: the address of every section opens it", { timeout: 60000 }, async (t) => {
  const { server, page } = await session(t);
  await open(page, server, "/settings/config");
  for (const [id, name] of [
    ["library-settings", "Library defaults"],
    ["search-settings", "Semantic search"],
    // The search model had a section of its own.
    ["embedding-settings", "Semantic search"],
    ["learning-settings", "Background learning"],
    ["output-settings", "Command output"],
    ["usage-report-settings", "Usage reports"],
    ["advanced-settings", "All settings"],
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
    ["software", "main h2"],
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

test("All settings: add one from the list, change it, remove it, and choose the rules", {
  timeout: 180000,
}, async (t) => {
  const { server, page, errors } = await session(t, {
    configureFixture: async (fixture) => {
      const rules = path.join(path.dirname(path.dirname(fixture.documentPath)), "rules");
      await mkdir(rules, { recursive: true });
      for (const name of ["first", "second"])
        await writeFile(path.join(rules, `${name}.md`), `---\ndescription: The ${name} rule\n---\n# Rule\n`);
      const file = path.join(fixture.root, "config/config.json");
      const config = JSON.parse(await readFile(file, "utf8"));
      config.upgrade = { channel: "next" };
      config.improve = { ...config.improve, connection: "gone" };
      config.plugins = { apiToken: "synthetic" };
      config.harnesses = {
        ...config.harnesses,
        fake: { ...config.harnesses?.fake, args: ["http://user:pass@proxy.example"] },
      };
      config.embedding = { queryTemplate: "Instruct: find it\nQuery: {text}" };
      await writeFile(file, JSON.stringify(config));
    },
  });
  const save = page.getByRole("button", { name: "Save changes" });
  const add = page.getByRole("button", { name: "Add setting" });
  const value = page.getByLabel("Value", { exact: true });
  const line = (key) => page.getByRole("row", { name: new RegExp(`^${key.replaceAll(".", "\\.")} `) });
  const back = () => page.getByRole("link", { name: "Back to all settings" }).click();
  const choose = async (key, words = key) => {
    await page.getByRole("link", { name: "Add a setting" }).click();
    await page.getByLabel("Find a setting to add").fill(words);
    await page.getByRole("link", { name: key, exact: true }).click();
  };
  await open(page, server, "/settings/config?section=advanced-settings");

  // A name that no longer exists is marked, and a value akm hides can only be replaced.
  await expect(line("improve.connection")).toContainText("Not found");
  await expect(line("plugins.apiToken")).toContainText("Hidden");
  await page.getByRole("link", { name: "plugins.apiToken" }).click();
  await expect(value).toHaveValue("");
  await back();

  // Enter without a change saves nothing: the list akm hides is as it was.
  await page.getByRole("link", { name: "harnesses.fake.args" }).click();
  await value.press("Enter");
  await expect(said(page, /saved|No setting/)).toHaveCount(0);
  await back();

  // A text keeps its lines and its spaces.
  await page.getByRole("link", { name: "embedding.queryTemplate" }).click();
  await value.fill("Instruct: look\nQuery: ");
  await save.click();
  await expect.poll(async () => (await configOf(server)).embedding?.queryTemplate).toBe("Instruct: look\nQuery: ");
  await back();

  // Found by what it does; it needs a value, and a value akm refuses is said at it.
  await choose("archiveRetentionDays", "nobody decided");
  await add.click();
  await expect(value).toBeFocused();
  await expect(value).toHaveAccessibleDescription(/Enter a value\.$/);
  await value.fill("-1");
  await add.click();
  await expect(value).toBeFocused();
  await expect(value).toHaveAccessibleDescription(/Enter 0 or more\.$/);

  // Left unsaved it is in the list, and Cancel takes it out.
  await back();
  await expect(line("archiveRetentionDays")).toContainText("Not saved");
  await page.getByRole("link", { name: "archiveRetentionDays" }).click();
  await page.getByRole("link", { name: "Cancel" }).click();
  await expect(line("archiveRetentionDays")).toHaveCount(0);
  await expect(page.getByRole("link", { name: /unsaved change/ })).toHaveCount(0);

  await choose("archiveRetentionDays");
  await value.fill("30");
  await add.click();
  await expect.poll(async () => (await configOf(server)).archiveRetentionDays).toBe(30);
  await expect(add).toHaveCount(0);

  // Back at what is saved is no change.
  await value.fill("31");
  await expect(save).toBeVisible();
  await value.fill("30");
  await expect(save).toHaveCount(0);
  await back();

  // A removed one leaves nothing behind.
  await page.getByRole("link", { name: "upgrade.channel" }).click();
  await page.getByRole("button", { name: "Remove setting…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Remove setting" }).click();
  await expect(line("archiveRetentionDays")).toBeVisible();
  await expect(page.getByRole("row", { name: /^upgrade/ })).toHaveCount(0);
  assert.equal((await configOf(server)).upgrade?.channel, undefined);

  // The rules are chosen from those there are, in an order.
  await choose("rules");
  const rules = page.getByRole("group", { name: "Rules to load" });
  await expect(rules).toContainText("Added with none chosen, no rules load.");
  await rules.getByRole("checkbox", { name: /^rules\/second/ }).check();
  await rules.getByRole("checkbox", { name: /^rules\/first/ }).check();
  await add.click();
  await expect.poll(async () => (await configOf(server)).rules).toEqual(["rules/second", "rules/first"]);
  await expect(rules).toContainText("Loads now: rules/second, rules/first");
  const config = await configOf(server);
  assert.equal(config.plugins.apiToken, "synthetic", "a hidden value is left as it was");
  assert.deepEqual(config.harnesses.fake.args, ["http://user:pass@proxy.example"]);
  assert.deepEqual(errors, []);
});
