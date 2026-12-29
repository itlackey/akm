// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { documentEditor, go, launchFixture, open, pickTheme, projectsAndConnections } from "./support.mjs";

test("pages are addressable; history, unsaved drafts and appearance survive navigation", {
  timeout: 90000,
}, async (t) => {
  const server = await launchFixture({ proposals: true });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const nav = (name) =>
    page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: new RegExp(`^${name}(?:\\s|$)`) });
  const editor = documentEditor(page);
  const leave = page.getByRole("dialog", { name: "Leave this draft?" });

  await t.test("a deep link opens its page on a fresh load, and Back/Forward keep their pages", async () => {
    await open(page, server, "/review?source=propose");
    await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
    await expect(page.getByRole("combobox", { name: "Source", exact: true })).toHaveValue("propose");
    const filesUrl = `/library/files?${new URLSearchParams({ bundle: "personal", path: "knowledge", file: "knowledge/restore-laptop.md", ref: server.refs.document, open: "1" })}`;
    await page.goto(server.origin + filesUrl);
    await expect(page.locator(".document-body")).toContainText("Verify the checksum");
    await nav("Review").click();
    await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
    await page.goBack();
    await expect(page).toHaveURL(server.origin + filesUrl);
    await expect(page.locator(".document-body")).toContainText("Verify the checksum");
    await page.goForward();
    await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
    // The navigation returns to where each section was left.
    await nav("Library").click();
    await expect(page).toHaveURL(server.origin + filesUrl);
  });

  await t.test("a view inside a section has a title of its own, and the route announcer says it", async () => {
    const announcer = page.locator("#svelte-announcer");
    const tab = (views, name) => page.getByRole("navigation", { name: views }).getByRole("link", { name, exact: true });
    await page.goto(`${server.origin}/library/search`);
    await expect(page).toHaveTitle("Search · Library · AKM Desktop");
    await tab("Library views", "Files").click();
    await expect(page).toHaveTitle("Files · Library · AKM Desktop");
    await expect(announcer).toHaveText("Files · Library · AKM Desktop");
    await nav("Review").click();
    await expect(announcer).toHaveText("Waiting · Review · AKM Desktop");
    await tab("Review views", "Recent decisions").click();
    await expect(announcer).toHaveText("Recent decisions · Review · AKM Desktop");
    await nav("Activity").click();
    await expect(announcer).toHaveText("Health · Activity · AKM Desktop");
    await tab("Activity views", "Runs").click();
    await expect(announcer).toHaveText("Runs · Activity · AKM Desktop");
    await nav("Settings").click();
    await tab("Settings views", "Configuration").click();
    await expect(announcer).toHaveText("Configuration · Settings · AKM Desktop");
    // The announcer is the one live region for routes: no second, silent one is kept beside it.
    await expect(page.locator("#route-status")).toHaveCount(0);
  });

  await t.test("a draft asks before it is left, is kept when left, and survives a reload", async () => {
    await page.goto(`${server.origin}/library/edit?${new URLSearchParams({ ref: server.refs.document })}`);
    await editor.type("An unsaved line.");
    const draft = `${server.content}\nAn unsaved line.\n`;
    await nav("Settings").click();
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: "Stay in editor", exact: true }).click();
    await expect(leave).not.toBeVisible();
    await expect(page).toHaveURL(/\/library\/edit/);
    await nav("Settings").click();
    await leave.getByRole("button", { name: "Leave and keep draft", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
    await nav("Library").click();
    assert.equal(await editor.text(), draft);
    await page.reload();
    await expect(page.locator("main")).toContainText("Unsaved draft restored");
    assert.equal(await editor.text(), draft);
    // Back asks too; staying keeps the editor, leaving completes the same history step.
    await page.goBack();
    await expect(leave).toBeVisible();
    await leave.getByRole("button", { name: "Stay in editor", exact: true }).click();
    await expect(page).toHaveURL(/\/library\/edit/);
    assert.equal(await editor.text(), draft);
    await page.goBack();
    await leave.getByRole("button", { name: "Leave and keep draft", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Settings", exact: true })).toBeVisible();
  });

  await t.test("an address that leads nowhere says so, belongs to no section and leads back to Home", async () => {
    await page.goto(`${server.origin}/no-such-page`);
    await expect(page.getByRole("heading", { level: 1, name: "Page not found" })).toBeVisible();
    await expect(page).toHaveTitle("Page not found · AKM Desktop");
    await expect(page.getByRole("navigation", { name: "Primary navigation" }).locator("[aria-current]")).toHaveCount(0);
    await page.getByRole("link", { name: "Go to Home", exact: true }).click();
    await expect(page.getByRole("heading", { level: 1, name: "Home" })).toBeVisible();

    // An asset that is gone keeps its name and the way back.
    await page.goto(`${server.origin}/library/search?ref=personal%2F%2Fknowledge%2Fnot-there`);
    await expect(page.getByRole("heading", { level: 1, name: "Not there" })).toBeVisible();
    await expect(page.getByText("This asset no longer exists.")).toBeVisible();
    await expect(page.getByRole("link", { name: "Search the library" })).toBeVisible();
    await expect(page.getByRole("link", { name: "Search results" })).toBeVisible();
  });

  await t.test("a whole row opens what its link opens; selecting its text does not", async () => {
    await page.goto(`${server.origin}/library/search?q=backup`);
    const row = page.locator(".search-result").filter({ hasText: "Restore a laptop" });
    const text = row.locator("p").first();
    const box = await text.boundingBox();
    await page.mouse.move(box.x + 2, box.y + box.height / 2);
    await page.mouse.down();
    await page.mouse.move(box.x + 80, box.y + box.height / 2, { steps: 4 });
    await page.mouse.up();
    assert.notEqual(await page.evaluate(() => getSelection().toString()), "", "the text is selected");
    await expect(page).toHaveURL(/q=backup$/);
    await page.evaluate(() => getSelection().removeAllRanges());
    await text.click();
    await expect(page.locator(".document-body")).toContainText("Verify the checksum");
  });

  await t.test("at 320 px the header is one row that reaches every section and every action", async () => {
    await page.setViewportSize({ width: 320, height: 700 });
    await open(page, server, "/");
    const bar = await page.locator(".sidebar").boundingBox();
    assert.ok(bar.height <= 64, `one row, not ${bar.height}px`);
    const controls = [
      ...["Home", "Library", "Projects", "Review", "Activity", "Settings"].map(nav),
      page.getByRole("button", { name: /^Appearance/ }),
      page.getByRole("button", { name: "Log out" }),
    ];
    for (const control of controls) {
      const box = await control.boundingBox();
      assert.ok(box && box.x >= 0 && box.x + box.width <= 320, `${control} is inside the window`);
      assert.ok(box.height >= 44, `${control} is ${box.height}px high`);
    }
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 320, "no sideways scroll");
    await page.setViewportSize({ width: 1280, height: 720 });
  });

  await t.test("the chosen appearance is saved and applied again after a reload", async () => {
    await open(page, server, "/");
    await pickTheme(page, "Dark");
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    await expect.poll(async () => (await server.call("/api/desktop/preferences")).body.data.theme).toBe("dark");
    await page.reload();
    await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
    assert.deepEqual(errors, []);
  });
});

test("the title and the tabs are there from the first moment, and a failure is said once, under them", {
  timeout: 120000,
}, async (t) => {
  const server = await launchFixture({ metrics: true, git: true, configureFixture: projectsAndConnections });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await open(page, server, "/");
  const header = page.locator("main .page-header").first();
  const drawn = async () => ({
    title: await header.locator("h1").innerText(),
    tabs: await header.getByRole("navigation").getByRole("link").allInnerTexts(),
    top: (await header.locator("h1").boundingBox())?.y,
  });
  let answer = "wait";
  const waiting = [];
  await page.route("**/api/**", async (route) => {
    if (new URL(route.request().url()).pathname === "/api/session") return route.continue();
    if (answer === "wait") await new Promise((resolve) => waiting.push(resolve));
    if (answer !== "fail") return route.continue();
    return route.fulfill({ status: 500, json: { ok: false, error: "disk I/O error", code: "" } });
  });
  for (const address of [
    "/",
    "/library/search",
    "/library/map",
    `/library/edit?${new URLSearchParams({ ref: server.refs.document })}`,
    "/projects",
    "/projects?add",
    "/review",
    "/activity/insights",
    "/settings/config",
  ]) {
    answer = "wait";
    await page.goto(server.origin + address, { waitUntil: "commit" });
    await expect(header.locator("h1")).toBeVisible();
    const first = await drawn();
    answer = "fail";
    for (const go of waiting.splice(0)) go();
    const failure = page.locator("main [role=alert]");
    await expect(failure, address).toHaveCount(1);
    await expect(failure).toContainText("disk I/O error");
    assert.deepEqual(await drawn(), first, `${address} keeps its header when it fails`);
    await expect(page.getByText(/Checked just now|^Updated|No enabled bundles|Saved appearance/)).toHaveCount(0);
    answer = "pass";
    await failure.getByRole("button", { name: "Try again" }).click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByText("Opening your library…")).toHaveCount(0);
    await expect.poll(drawn, `${address} keeps its header when it opens`).toEqual(first);
  }
});

test("what is opened from a list has the focus on its heading and its name in the window's title", {
  timeout: 90000,
}, async (t) => {
  const server = await launchFixture({ metrics: true, proposals: true });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await open(page, server, "/activity/runs");
  const run = page.locator("tbody a").first();
  const name = await run.innerText();
  await run.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { level: 1, name, exact: true })).toBeFocused();
  await expect(page).toHaveTitle(`${name} · Activity · AKM Desktop`);

  await page.goto(`${server.origin}/library/search?${new URLSearchParams({ ref: server.refs.document })}`);
  await expect(page.getByRole("heading", { level: 1, name: "Restore a laptop", exact: true })).toBeVisible();
  await page.getByRole("link", { name: "Edit", exact: true }).press("Enter");
  await expect(page.locator(".document-editor .page-header h2")).toBeFocused();
  await expect(page).toHaveTitle("Edit Restore a laptop · Library · AKM Desktop");

  await page.goto(server.origin);
  const link = page.locator(".changes a").first();
  const change = await link.innerText();
  await link.press("Enter");
  await expect(page.getByRole("heading", { level: 2, name: change, exact: true })).toBeFocused();
  await expect(page).toHaveTitle(`${change} · Review · AKM Desktop`);
});

test("what is chosen in a menu, in tabs and in a list keeps the font of the others", { timeout: 90000 }, async (t) => {
  const server = await launchFixture({ configureFixture: projectsAndConnections });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await open(page, server, "/settings/connections?name=lab");
  for (const links of ['nav[aria-label="Primary navigation"] a', ".tabs a", ".beside > nav a"]) {
    await expect(page.locator(`${links}[aria-current]`)).toHaveCount(1);
    const fonts = await page.locator(links).evaluateAll((all) =>
      all.map((e) => {
        const { fontFamily, fontSize, fontWeight, fontStyle, letterSpacing, color } = getComputedStyle(e);
        return [fontFamily, fontSize, fontWeight, fontStyle, letterSpacing, color].join();
      }),
    );
    assert.ok(fonts.length > 2, links);
    assert.equal(new Set(fonts).size, 1, `${links}: ${fonts}`);
  }
});

test("the sidebar names the version, which leads to Software", { timeout: 60000 }, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await open(page, server, "/");
  const version = page.locator(".version");
  await expect(version).toHaveText(/^Version\s\d+\.\d+\.\d+/);
  await expect(version).toBeInViewport({ ratio: 1 });
  await version.click();
  await expect(page).toHaveURL(/\/settings\/software$/);
});

test("a view that was open before shows what it knew at once, and then what changed", { timeout: 90000 }, async (t) => {
  const server = await launchFixture({ configureFixture: projectsAndConnections });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await open(page, server, "/projects");
  const section = (name) => page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name });
  const row = page.getByRole("table", { name: "Projects" }).getByRole("link", { name: "docs", exact: true });
  await expect(row).toBeVisible();
  await section("Settings").click();
  await expect(page.locator("#configured-bundles")).toBeVisible();

  // From here akm does not answer until it is let go, and what it says then has another project in it.
  let release;
  const released = new Promise((resolve) => (release = resolve));
  await page.route("**/api/config", async (route) => {
    await released;
    const response = await route.fetch();
    const body = await response.json();
    await route.fulfill({ response, json: JSON.parse(JSON.stringify(body).replaceAll("docs", "handbook")) });
  });
  await section("Projects").click();
  await expect(row).toBeVisible();
  await expect(page.locator("main .loading")).toHaveCount(0);
  release();
  await expect(page.getByRole("table", { name: "Projects" }).getByRole("link", { name: "handbook" })).toBeVisible();
  await expect(row).toHaveCount(0);
});

test("a view that opens on what was read ahead asks again, so a change made since is shown", {
  timeout: 60000,
}, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  // What is read ahead of any visit to Settings is from before the change.
  let changed = false;
  await page.route("**/api/bundles", async (route) => {
    const before = !changed;
    const response = await route.fetch();
    const text = await response.text();
    await route.fulfill({ response, body: before ? text.replaceAll("vendor", "former") : text });
  });
  // The search is read ahead right after the bundles.
  const readAhead = page.waitForResponse((response) => response.url().includes("/api/search?"));
  await open(page, server, "/activity/runs");
  await readAhead;
  changed = true;
  await go(page, "/settings/bundles");
  const bundles = page.getByRole("table", { name: "Bundles" });
  await expect(bundles.getByRole("link", { name: "vendor", exact: true })).toBeVisible();
  await expect(bundles.getByRole("link", { name: "former", exact: true })).toHaveCount(0);
});
