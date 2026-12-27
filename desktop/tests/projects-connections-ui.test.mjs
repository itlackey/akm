// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { projectsAndConnections as configure, launchFixture, open } from "./support.mjs";

const configOf = async (server) => JSON.parse(await readFile(path.join(server.root, "config/config.json"), "utf8"));

test("Projects: list, overview with counts, add, edit, rename, remove; unsaved edits ask first", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: configure });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, server, "/");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });

  // Projects sits right after Library and is current on every project route.
  await expect(nav.getByRole("link")).toHaveCount(6);
  assert.deepEqual(await nav.getByRole("link").allInnerTexts(), [
    "Home",
    "Library",
    "Projects",
    "Review",
    "Activity",
    "Settings",
  ]);
  await nav.getByRole("link", { name: "Projects" }).click();
  await expect(page.getByRole("heading", { name: "Projects", level: 1 })).toBeVisible();
  // A row says where the project applies and what it changes; what is left at its default is not there.
  const listed = page.getByRole("table", { name: "Projects" }).locator("tbody tr");
  await expect(listed).toHaveCount(2);
  await expect(listed.filter({ hasText: "docs" })).toContainText("Reads 2 bundles, 1 filter");
  assert.deepEqual((await listed.filter({ hasText: "notes" }).innerText()).split(/\s+/).filter(Boolean), [
    "notes",
    "~/notes",
  ]);
  // The whole row opens the project.
  await listed.filter({ hasText: "docs" }).getByText("Reads 2 bundles").click();
  await expect(page).toHaveURL(/\/projects\/docs$/);
  await expect(nav.getByRole("link", { name: "Projects" })).toHaveAttribute("aria-current", "page");

  // Eligible versus indexed come from akm: the filter matches nothing here, the bundles hold assets. The page names the
  // filter once, with the link that changes it, and does not offer an empty list.
  const none = page.locator(".notice").filter({ hasText: "No assets match the filters" });
  await expect(none).toContainText(/The filter “project is none-here” leaves out all \d+ assets/);
  await expect(page.getByRole("link", { name: "Browse assets" })).toHaveCount(0);
  await expect(page.getByRole("link", { name: "Edit", exact: true })).toHaveClass(/btn-secondary/);
  await expect(page.locator("dl")).toContainText("personal (default)");
  await none.getByRole("link", { name: "Change the filter" }).click();
  await expect(page.getByRole("textbox", { name: "Filters label 1" })).toBeFocused();

  // Browse: Library search over what the project finds, or over one of its bundles.
  await page.goto(`${server.origin}/projects/notes`);
  await expect(page.getByRole("columnheader", { name: "All bundles" })).toBeVisible();
  await page.getByRole("link", { name: "personal", exact: true }).click();
  await expect(page).toHaveURL(/\/library\/search\?project=notes&bundle=personal$/);
  await expect(page.getByRole("link", { name: "Restore a laptop", exact: true })).toBeVisible();
  await page.goBack();
  await page.getByRole("link", { name: "Browse assets" }).click();
  await expect(page).toHaveURL(/\/library\/search\?project=notes$/);
  await expect(page.getByRole("link", { name: "Restore a laptop", exact: true })).toBeVisible();
  // The addresses of the list this replaces, and the project's filters there.
  const searched = page.waitForRequest((request) => request.url().includes("/api/search?"));
  await page.goto(`${server.origin}/projects/docs/assets?bundle=personal&type=knowledge`);
  await expect(page).toHaveURL(/\/library\/search\?project=docs&bundle=personal&type=knowledge$/);
  assert.equal(new URL((await searched).url()).searchParams.get("project"), "docs");
  await expect(page.getByRole("link", { name: "Restore a laptop", exact: true })).toHaveCount(0);
  await page.goto(`${server.origin}/projects/notes/asset?ref=${encodeURIComponent(server.refs.document)}`);
  await expect(page).toHaveURL(/\/library\/search\?project=notes&ref=/);

  // A project that reads several bundles and filters opens in the editor with its fields as configured.
  await page.goto(`${server.origin}/projects/docs/edit`);
  await expect(page.getByRole("checkbox", { name: "personal" })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: "shared" })).not.toBeChecked();
  await expect(page.getByRole("button", { name: "Save project" })).toBeDisabled();

  // Add: validation is inline, a save toasts and opens the overview.
  await page.goto(`${server.origin}/projects?add`);
  // A name and folders are enough; the rest is folded, and a new form has nothing to say about unsaved changes.
  await expect(page.getByLabel(/^Folders/)).toBeVisible();
  await expect(page.getByRole("button", { name: "Add filter" })).toBeHidden();
  await expect(page.getByText("No unsaved changes")).toHaveCount(0);
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByLabel("Name", { exact: true })).toHaveAccessibleDescription("Enter a name.");
  await expect(page.getByLabel("Folders", { exact: true })).toHaveAccessibleDescription("One folder per line");
  await page.getByLabel(/^Name/).fill("none");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByText("“none” is reserved. Choose another name.")).toBeVisible();
  await page.getByLabel(/^Name/).fill("docs");
  await expect(page.getByText("A project named “docs” already exists.")).toBeVisible();
  await page.getByLabel(/^Name/).fill("fresh");
  await page.getByLabel(/^Folders/).fill("/work/fresh");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Project “fresh” added" })).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/fresh$/);
  assert.deepEqual((await configOf(server)).projects.fresh, { paths: ["/work/fresh"] });

  // Saving an existing project finishes: overview, toast, no "Discard unsaved changes?" and a clean guard.
  await page.goto(`${server.origin}/projects/docs/edit`);
  await page.getByLabel(/^Channel/).fill("synthetic-channel");
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Project “docs” saved" })).toBeVisible();
  await expect(page).toHaveURL(/\/projects\/docs$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal((await configOf(server)).projects.docs.write.channel, "synthetic-channel");
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel(/^Channel/).fill("again");
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page).toHaveURL(/\/projects\/docs$/);
  await page.goto(`${server.origin}/projects?add`);
  await page.getByLabel(/^Name/).fill("rel");
  await page.getByLabel(/^Folders/).fill("relative/path");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page.getByText("Use an absolute path or one starting with ~.")).toBeVisible();
  assert.equal((await configOf(server)).projects.rel, undefined);
  await page.getByLabel(/^Folders/).fill("/work/rel");
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(page).toHaveURL(/\/projects\/rel$/);

  // A dirty form asks before it is left; Keep editing stays.
  await page.goto(`${server.origin}/projects/fresh`);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByLabel(/^Folders/).fill("/work/changed");
  await expect(page.getByText("1 unsaved change")).toBeVisible();
  await page.getByRole("link", { name: "Cancel" }).click();
  const dialog = page.getByRole("dialog", { name: "Discard unsaved changes?" });
  await expect(dialog).toContainText("Your changes to “fresh” have not been saved.");
  await dialog.getByRole("button", { name: "Keep editing" }).click();
  await expect(page.getByLabel(/^Folders/)).toHaveValue("/work/changed");
  // Rename keeps the settings under the new name and the old name is gone.
  await page.getByLabel(/^Name/).fill("fresh-2");
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Project “fresh” renamed to “fresh-2”" })).toBeVisible();
  // A rename lands on the new name's overview, not its edit form.
  await expect(page).toHaveURL(/\/projects\/fresh-2$/);
  await expect(page.getByRole("heading", { name: "fresh-2", level: 1 })).toBeVisible();
  const renamed = (await configOf(server)).projects;
  assert.deepEqual([renamed.fresh, renamed["fresh-2"]], [undefined, { paths: ["/work/changed"] }]);
  // Back to the old overview opens the renamed project instead of "Project not found".
  await page.goBack();
  await expect(page).toHaveURL(/\/projects\/fresh-2$/);
  await expect(page.getByRole("heading", { name: "fresh-2", level: 1 })).toBeVisible();
  await page.goto(`${server.origin}/projects/fresh`);
  await expect(page.getByRole("heading", { name: "Project not found" })).toBeVisible();

  // Remove only the entry, after a confirmation.
  await page.goto(`${server.origin}/projects/fresh-2`);
  const more = page.getByRole("button", { name: "More", exact: true });
  await more.click();
  await page.getByRole("button", { name: "Remove project…" }).click();
  await expect(page.getByRole("button", { name: "Keep project" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(more).toBeFocused();
  await more.click();
  await page.getByRole("button", { name: "Remove project…" }).click();
  await page.getByRole("button", { name: "Remove project", exact: true }).click();
  await expect(page).toHaveURL(/\/projects$/);
  assert.equal((await configOf(server)).projects["fresh-2"], undefined);
  assert.deepEqual(Object.keys((await configOf(server)).projects), ["docs", "notes", "rel"]);

  // Old links land on the new destination.
  await page.goto(`${server.origin}/settings/config?section=projects`);
  await expect(page).toHaveURL(/\/projects$/);
  await page.goto(`${server.origin}/settings/config?section=connection-lab`);
  await expect(page).toHaveURL(/\/settings\/connections\?name=lab$/);
  await page.goto(`${server.origin}/settings/config?section=add-connection`);
  await expect(page).toHaveURL(/\/settings\/connections\?add$/);
  await page.goto(`${server.origin}/settings/config`);
  const sections = page.getByRole("navigation", { name: "Configuration sections" });
  await expect(sections.getByRole("link")).toHaveCount(6);
  assert.deepEqual(await sections.getByRole("link").allInnerTexts(), [
    "Library defaults",
    "Semantic search",
    "Background learning",
    "Command output",
    "Usage reports",
    "Advanced",
  ]);

  // Usage reports: on while the key is unset; switching it off writes `usage.report: false`.
  await sections.getByRole("link", { name: "Usage reports" }).click();
  const report = page.getByRole("checkbox", { name: "Send a daily usage report" });
  await expect(report).toBeChecked();
  await report.uncheck();
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect.poll(async () => (await configOf(server)).usage?.report).toBe(false);
  await expect(report).not.toBeChecked();

  // Advanced: a key inside a plugin's own setting takes a value, and asking for it removes the key again.
  await sections.getByRole("link", { name: "Advanced" }).click();
  const apply = page.getByRole("button", { name: "Save setting" });
  await apply.click();
  await expect(page.getByText("Enter a key.")).toBeVisible();
  await page.getByLabel("Key", { exact: true }).fill("plugins.redact.pii");
  await apply.click();
  await expect(page.getByText("Enter a value.")).toBeVisible();
  assert.equal((await configOf(server)).plugins, undefined, "a key without a value saves nothing");
  await page.getByLabel("Value", { exact: true }).fill("true");
  await apply.click();
  await expect.poll(async () => (await configOf(server)).plugins?.redact).toEqual({ pii: true });
  await expect(page.getByLabel("Key", { exact: true }), "a saved form starts over").toHaveValue("");
  await page.getByLabel("Key", { exact: true }).fill("plugins.redact.pii");
  await apply.click();
  await expect(page.getByText("Enter a value.")).toBeVisible();
  assert.deepEqual(
    (await configOf(server)).plugins?.redact,
    { pii: true },
    "an empty value never removes the key by itself",
  );
  await page.getByRole("checkbox", { name: "Remove the saved value instead" }).check();
  await apply.click();
  await expect.poll(async () => (await configOf(server)).plugins?.redact).toEqual({});
  assert.deepEqual(errors, []);
});

test("Connections: list, detail, add, edit preserving options, remove with its consequences", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: configure });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await open(page, server, "/settings/connections");
  await expect(page.getByRole("link", { name: "Connections", exact: true })).toHaveAttribute("aria-current", "page");
  const listed = page.getByRole("table", { name: "Connections" }).locator("tbody tr");
  // First, and its name says that it is the default: no badge repeats it.
  await expect(listed.first()).toContainText(/^\s*default/);
  await expect(page.locator(".badge", { hasText: "Default" })).toHaveCount(0);
  await expect(listed.filter({ hasText: "lab" })).toContainText("mid and 1 more");
  await page.getByRole("link", { name: "lab", exact: true }).click();
  await expect(page.getByRole("heading", { name: "lab", level: 2 })).toBeFocused();
  await expect(page.getByText("temperature: 0")).toBeVisible();
  // Only what is set is listed.
  assert.deepEqual(await page.getByRole("term").allInnerTexts(), ["Endpoint", "Request options", "Used by"]);
  await expect(page.getByRole("definition").filter({ hasText: "Improve runs improve.connection" })).toBeVisible();
  // The check runs here and says what it found of this connection, and a reload still knows it.
  const checked = page.getByRole("status").filter({ hasText: /answer|checked/i });
  await expect(checked).toHaveText("Not checked yet.");
  const check = page.getByRole("button", { name: "Check this connection" });
  await check.press("Enter");
  await expect(checked).toHaveText(
    /^It does not answer\. Check its address, and that the service runs\. Checked just now\.$/,
    { timeout: 60000 },
  );
  await expect(check).toBeFocused();
  await page.reload();
  await expect(checked).toHaveText(/^It does not answer\. /);

  // Edit one alias: everything untouched is written back as it was (object model, other options).
  const before = (await configOf(server)).connections.lab;
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(page.getByRole("button", { name: "Save connection" })).toBeDisabled();
  await page.getByRole("textbox", { name: "Model 1" }).fill("mid-2");
  await expect(page.getByText("1 unsaved change")).toBeVisible();
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Connection “lab” saved" })).toBeVisible();
  const after = (await configOf(server)).connections.lab;
  assert.deepEqual(after, { ...before, models: { ...before.models, summarize: "mid-2" } });

  // Clearing a model's options removes them from the file, and saving an existing connection finishes.
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await page.getByRole("textbox", { name: "Options for judge" }).fill("");
  await page.getByRole("button", { name: "Save connection" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Connection “lab” saved" })).toBeVisible();
  await expect(page).toHaveURL(/\/settings\/connections\?name=lab$/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal((await configOf(server)).connections.lab.models.judge, "big");

  // An inherited connection names the config that defines it, not this computer's file.
  await page.goto(`${server.origin}/settings/connections?name=shared`);
  const more = page.getByRole("button", { name: "More", exact: true });
  const remove = page.getByRole("button", { name: "Remove connection…" });
  await more.click();
  await expect(remove).toHaveAttribute("aria-disabled", "true");
  await expect(remove).toHaveAccessibleDescription(/^It comes from .*base-config\.json\. Remove it there\.$/);
  await remove.click({ force: true });
  await expect(page.getByRole("dialog")).toHaveCount(0);

  // Add: a name, an address, a key and one model. The key must be a reference; a literal one never reaches akm.
  await page.goto(`${server.origin}/settings/connections?add`);
  await expect(page.getByRole("textbox")).toHaveCount(4);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await name.fill("Bad Name");
  await page.getByLabel(/^Endpoint/).fill("nope");
  await page.getByLabel(/^API key/).fill("sk-literal");
  await page.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByText("Use lowercase letters, digits and hyphens")).toBeVisible();
  await expect(page.getByText("Enter a complete http or https URL.")).toBeVisible();
  await expect(page.getByText("The key itself is not saved here.")).toBeVisible();
  await expect(page.getByText("Enter the model name.")).toBeVisible();
  // Help and reasons describe a field and are no part of its name.
  await expect(name).toHaveAccessibleDescription(/when nothing else is chosen\. Use lowercase letters/);
  await expect(page.getByRole("textbox", { name: "Endpoint", exact: true })).toHaveAccessibleDescription(
    /complete http/,
  );
  await expect(page.getByRole("textbox", { name: "Model", exact: true })).toHaveAccessibleDescription(
    "Enter the model name.",
  );
  await name.fill("extra");
  await page.getByLabel(/^Endpoint/).fill("https://api.example.test/v1");
  await page.getByLabel(/^API key/).fill("$EXTRA_KEY");
  await page.getByRole("textbox", { name: /^Model(?! \d)/ }).fill("m1");
  // The one model answers every name akm asks for, unless a name gets its own.
  await page.getByText("Advanced", { exact: true }).click();
  await page.getByRole("textbox", { name: "Model 3" }).fill("m3");
  await page.getByRole("button", { name: "Add connection" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Connection “extra” added" })).toBeVisible();
  assert.deepEqual((await configOf(server)).connections.extra, {
    endpoint: "https://api.example.test/v1",
    apiKey: "$EXTRA_KEY",
    models: { fast: "m1", balanced: "m1", reasoning: "m3" },
  });
  // Its variable is not set: the page says so and names it, and so does its row.
  await expect(page.getByText("akm reads it from the variable EXTRA_KEY, which is not set.")).toBeVisible();
  await page.getByRole("main").getByRole("link", { name: "Connections" }).last().click();
  await expect(listed.filter({ hasText: "extra" })).toContainText("No key: EXTRA_KEY is not set");
  await expect(listed.filter({ hasText: "lab" })).not.toContainText("No key");

  // The dialog says what names it; afterwards the setting is reported, and unrelated settings stay.
  await page.goto(`${server.origin}/settings/connections?name=lab`);
  await more.click();
  await remove.click();
  const dialog = page.getByRole("dialog", { name: "Remove connection “lab”?" });
  await expect(dialog).toContainText("Improve runs improve.connection");
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await dialog.getByRole("button", { name: "Remove connection" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "Connection “lab” removed" })).toContainText(
    "1 setting still names it",
  );
  await expect(page).toHaveURL(/\/settings\/connections$/);
  const saved = await configOf(server);
  assert.equal(saved.connections.lab, undefined);
  assert.deepEqual(Object.keys(saved.connections), ["default", "extra"]);
  assert.equal(saved.improve.connection, "lab");

  // A day later the message is gone. Home, Health and the setup name what is missing and lead to where another is chosen.
  await page.goto(`${server.origin}/setup`);
  await expect(page.getByText("Background learning uses the connection “lab”, which does not exist.")).toBeVisible();
  for (const address of ["/activity/health", "/"]) {
    await page.goto(server.origin + address);
    const row = page.getByRole("listitem").filter({ hasText: "Improve uses the connection lab, which does not exist" });
    await expect(row).toContainText("They fail until you choose another.");
    await expect(row.getByRole("link")).toHaveAttribute("href", /\?section=learning-settings$/);
  }
  await page.getByRole("link", { name: /^Choose another/ }).click();
  await expect(page.getByRole("heading", { name: "Background learning", level: 2 })).toBeFocused();
  const chosen = page.getByLabel("Connection for improve runs");
  await expect(chosen).toHaveAccessibleDescription(/The connection “lab” does not exist\. Choose another\.$/);
  await expect(chosen).toHaveAttribute("aria-invalid", "true");
  await chosen.selectOption("extra");
  await expect(chosen).not.toHaveAttribute("aria-invalid", "true");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Settings saved" })).toBeVisible();
  assert.equal((await configOf(server)).improve.connection, "extra");
  await expect(chosen.getByRole("option", { name: /lab/ })).toHaveCount(0);
  await page.goto(`${server.origin}/`);
  await expect(page.getByRole("heading", { name: /need attention/ })).toBeVisible();
  await expect(page.getByText("which does not exist")).toHaveCount(0);
  assert.deepEqual(errors, []);
});

test("a long form on a small phone keeps the control that has the focus above its save bar", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: configure });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 700 } });
  for (const address of ["/settings/connections?name=lab&edit", "/projects/docs/edit"]) {
    await open(page, server, address);
    const form = page.locator("form:has(.sticky-footer)");
    await form.locator("input, textarea").first().focus();
    let seen = 0;
    for (; ; seen++) {
      const at = await page.evaluate(() => {
        const focused = document.activeElement;
        const bar = document.querySelector(".sticky-footer");
        if (bar.contains(focused) || !focused.closest("form")) return null;
        const box = focused.getBoundingClientRect();
        // A tall text area only has to begin in view.
        const bottom = Math.min(box.bottom, box.top + 44);
        return { name: focused.outerHTML.slice(0, 120), covered: bottom - bar.getBoundingClientRect().top };
      });
      if (!at) break;
      assert.ok(at.covered <= 0, `${address}: ${at.covered}px under the bar: ${at.name}`);
      await page.keyboard.press("Tab");
    }
    assert.ok(seen > 4, `${address}: ${seen} controls`);
  }
});

const withRules = async (fixture) => {
  await configure(fixture);
  const rule = (bundle, name, description) =>
    mkdir(path.dirname(path.join(fixture.root, bundle, "rules", name)), { recursive: true }).then(() =>
      writeFile(path.join(fixture.root, bundle, "rules", name), `---\ndescription: ${description}\n---\nBe kind.\n`),
    );
  await rule("personal", "shared.md", "Synthetic common rule");
  await rule("personal", "acme/development.md", "Synthetic acme rule");
  await rule("shared", "review.md", "Synthetic review rule");
  const file = path.join(fixture.root, "config/config.json");
  const config = JSON.parse(await readFile(file, "utf8"));
  config.projects.ruled = {
    paths: ["~/code/ruled"],
    rules: ["rules/shared", "shared//rules/review", "rules/gone"],
  };
  await writeFile(file, JSON.stringify(config, null, 2));
};

test("Project rules: choose, reorder with buttons, save the refs, see what no longer resolves, clear the key", {
  timeout: 240000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: withRules });
  t.after(() => server.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const order = () => page.getByRole("list", { name: "Load order" }).getByRole("listitem");
  const refs = async () => (await order().locator(".mono").allInnerTexts()).map((text) => text.trim());

  // The list and the project's page say that it has rules of its own, and which one no longer resolves.
  await open(page, server, "/projects");
  await expect(page.getByRole("row").filter({ hasText: "ruled" })).toContainText("3 rules");
  await page.goto(`${server.origin}/projects/ruled`);
  const rules = page.getByRole("definition").filter({ hasText: "rules/shared" }).getByRole("listitem");
  await expect(rules).toHaveCount(3);
  await expect(rules.nth(0)).toContainText("Synthetic common rule");
  await expect(rules.nth(2)).toContainText("Not found");

  // The form lists the choices, marks the chosen ones, and flags the ref that resolves to nothing.
  await page.goto(`${server.origin}/projects/ruled/edit`);
  await expect(page.getByRole("checkbox", { name: /^rules\/shared / })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^shared\/\/rules\/review / })).toBeChecked();
  await expect(page.getByRole("checkbox", { name: /^rules\/acme\/development / })).not.toBeChecked();
  await expect(page.getByText("Only these rules load, in this order.")).toBeVisible();
  assert.deepEqual(await refs(), ["rules/shared", "shared//rules/review", "rules/gone"]);
  await expect(order().nth(2)).toContainText("Not found: ");

  // Remove the dangling ref; focus stays in the list.
  await page.getByRole("button", { name: "Remove rules/gone from the list" }).click();
  await expect(page.getByRole("button", { name: "Remove shared//rules/review from the list" })).toBeFocused();
  // Choosing a rule appends it; the buttons reorder it, and the keyboard alone is enough.
  await page.getByRole("checkbox", { name: /^rules\/acme\/development / }).check();
  assert.deepEqual(await refs(), ["rules/shared", "shared//rules/review", "rules/acme/development"]);
  await page.getByRole("button", { name: "Move rules/acme/development up" }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Move rules/acme/development up" })).toBeFocused();
  await page.keyboard.press("Enter");
  assert.deepEqual(await refs(), ["rules/acme/development", "rules/shared", "shared//rules/review"]);
  // At the top the Up button is disabled, so focus moves to Down rather than being lost.
  await expect(page.getByRole("button", { name: "Move rules/acme/development up" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Move rules/acme/development down" })).toBeFocused();
  await expect(page.getByText("1 unsaved change")).toBeVisible();
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Project “ruled” saved" })).toBeVisible();
  assert.deepEqual((await configOf(server)).projects.ruled.rules, [
    "rules/acme/development",
    "rules/shared",
    "shared//rules/review",
  ]);

  // Clearing the list removes the key, and the form says automatic selection is back.
  await page.goto(`${server.origin}/projects/ruled/edit`);
  for (const name of [/^rules\/acme\/development /, /^rules\/shared /, /^shared\/\/rules\/review /])
    await page.getByRole("checkbox", { name }).uncheck();
  await expect(page.getByText("With none chosen, the project loads its own rules and the shared ones.")).toBeVisible();
  await expect(page.getByRole("list", { name: "Load order" })).toHaveCount(0);
  await page.getByRole("button", { name: "Save project" }).click();
  await expect(page).toHaveURL(/\/projects\/ruled$/);
  assert.equal("rules" in (await configOf(server)).projects.ruled, false);
  assert.deepEqual(errors, []);
});
