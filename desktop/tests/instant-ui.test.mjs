// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// A page that was open before is there at once, whatever the server is doing, and reading it again neither blanks nor
// rebuilds it. Opening a page starts no program.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { go, launchFixture, projectsAndConnections } from "./support.mjs";

let server, browser, startedFile;
before(async () => {
  server = await launchFixture({
    proposals: true,
    metrics: true,
    runViews: true,
    git: true,
    execArgv: ["--require", path.join(import.meta.dirname, "started-programs.cjs")],
    configureFixture: async (fixture) => {
      await projectsAndConnections(fixture);
      startedFile = path.join(fixture.root, "started-programs");
      fixture.env.STARTED_PROGRAMS = startedFile;
    },
  });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await server?.stop();
});

const FILES = "/library/files?bundle=personal&path=skills%2Fbackup-check";
const ASSET = "/library/search?q=backup&ref=personal%2F%2Fmemories%2Fbackup-preference";
const SENSITIVE = "/library/new-sensitive?kind=env&bundle=personal";
const PAGES = [
  "/",
  "/activity/health",
  "/activity/runs",
  "/activity/insights",
  "/activity/replay?period=30d&by=all",
  "/activity/history",
  "/activity/run?improve=synthetic-improve",
  "/library/map",
  "/library/search",
  "/library/search?q=backup",
  ASSET,
  `${ASSET}&view=related`,
  `${ASSET}&view=history`,
  `${ASSET}&view=edit`,
  "/library/search?tab=misses",
  "/library/search?compare=personal%2F%2Fknowledge%2Frestore-laptop&compare=shared%2F%2Fknowledge%2Fshared-backup",
  // The folder that opens the most of the tree comes first: the tree stays open.
  `${FILES}%2Freferences`,
  `${FILES}%2Freferences&file=skills%2Fbackup-check%2Freferences%2Fchecklist.md&open=1`,
  FILES,
  `${FILES}&file=skills%2Fbackup-check%2FSKILL.md&ref=personal%2F%2Fskills%2Fbackup-check&open=1`,
  SENSITIVE,
  "/review",
  "/review?status=recent",
  "/projects",
  "/projects?add",
  "/projects/docs",
  "/settings/bundles",
  "/settings/bundles?add",
  "/settings/bundles?manage=personal",
  "/settings/connections",
  "/settings/connections?add",
  "/settings/config",
  "/settings/software",
  "/setup",
];
/** What a page that asks git about a bundle may start. */
const STATUS = ["git log", "git remote", "git rev-list", "git rev-parse", "git status"];
const under = (start, commands) =>
  Object.fromEntries(PAGES.filter((address) => address.startsWith(start)).map((address) => [address, commands]));
const GIT = {
  "/activity/history": ["git log"],
  [SENSITIVE]: STATUS,
  [`${ASSET}&view=history`]: ["git log"],
  ...under(FILES, STATUS),
  "/settings/bundles": STATUS,
  "/settings/bundles?manage=personal": STATUS,
};

const main = (page) => page.locator("main");
/** The page's text without the times, which go on. */
const said = async (page) =>
  (await main(page).innerText()).replace(/\b(just now|\d+ (second|minute)s? ago|\d+:\d+( [AP]M)?)\b/g, "");

test("every page is drawn at once from what it last showed, and stays while it is read again", {
  timeout: 120000,
}, async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  await expect(page.getByRole("heading", { name: "Checking your library…" })).toHaveCount(0, { timeout: 60000 });
  const first = new Map();
  for (const address of PAGES) {
    await go(page, address);
    await page.waitForURL((url) => url.pathname + url.search === address);
    await page.waitForLoadState("networkidle");
    await expect(main(page).locator(".loading")).toHaveCount(0);
    // Software looks at this computer the first time it is opened, and the server keeps what it found.
    await expect(main(page).getByText(/^(Not checked|Checking akm and the plugins…)$/)).toHaveCount(0);
    first.set(address, await said(page));
  }

  // From here on the server answers nothing until the test lets it.
  let held = [];
  await page.route("**/api/**", (route) => (route.request().method() === "GET" ? held.push(route) : route.continue()));
  for (const address of PAGES)
    await t.test(address, async () => {
      await go(page, address);
      await page.waitForURL((url) => url.pathname + url.search === address, { timeout: 2000 });
      await expect(main(page).locator(".loading")).toHaveCount(0, { timeout: 1 });
      assert.equal(await said(page), first.get(address));
      // The same elements are there after the answers came: nothing was taken away and put back.
      const removed = await page.evaluateHandle(() => {
        const gone = [];
        new MutationObserver((changes) => {
          for (const { removedNodes } of changes)
            for (const node of removedNodes) if (node.nodeType === 1) gone.push(node.outerHTML.slice(0, 200));
        }).observe(document.querySelector("main"), { childList: true, subtree: true });
        return gone;
      });
      const waiting = held;
      held = [];
      await Promise.all(waiting.map((route) => route.continue()));
      await page.waitForTimeout(500);
      assert.deepEqual(await removed.jsonValue(), []);
      assert.equal(await said(page), first.get(address));
    });
});

test("the change next to the open one opens without waiting for the server", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  await go(page, "/review");
  const rows = main(page).locator(".review-list").getByRole("link");
  await expect(rows.first()).toHaveAttribute("aria-current", "true");
  await page.waitForLoadState("networkidle");
  await page.route("**/api/**", () => {});
  const name = await rows.nth(1).locator("strong").innerText();
  await rows.nth(1).click();
  await expect(main(page).getByRole("heading", { level: 2, name, exact: true })).toBeVisible({ timeout: 500 });
  await expect(main(page).locator(".loading")).toHaveCount(0, { timeout: 1 });
  await expect(rows).not.toHaveCount(0);
});

test("Map and Related open whole the first time", async (t) => {
  const link = (page, name) => main(page).getByRole("link", { name, exact: true });
  // The map's answer takes longer than a page waits, so it is asked for when its tab is pointed at or focused.
  for (const [tab, from, read, takes, reach] of [
    ["Map", "/library/search", "**/api/graph*", 400, "hover"],
    ["Map", "/library/search", "**/api/graph*", 400, "focus"],
    ["Related", ASSET, "**/api/asset/related*", 60, undefined],
  ])
    await t.test(reach ? `${tab}, by ${reach}` : tab, async (t) => {
      const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
      t.after(() => page.close());
      await page.goto(server.url);
      await page.goto(server.origin + from);
      await page.waitForLoadState("networkidle");
      await page.route(read, async (route) => {
        await new Promise((resolve) => setTimeout(resolve, takes));
        await route.continue();
      });
      if (reach) {
        const answered = page.waitForResponse(read);
        await link(page, tab)[reach]();
        await answered;
      }
      // Every place that is kept for an answer still to come, however short it is there.
      const placeholders = await page.evaluateHandle(() => {
        const drawn = [];
        new MutationObserver((changes) => {
          for (const { addedNodes } of changes)
            for (const node of addedNodes)
              if (node.nodeType === 1 && (node.matches(".loading") || node.querySelector(".loading")))
                drawn.push(node.textContent.trim());
        }).observe(document.body, { childList: true, subtree: true });
        return drawn;
      });
      if (reach === "focus") await page.keyboard.press("Enter");
      else await link(page, tab).click();
      await expect(link(page, tab)).toHaveAttribute("aria-current", "page");
      await page.waitForLoadState("networkidle");
      assert.deepEqual(await placeholders.jsonValue(), []);
    });
});

test("pointing at the other tabs asks akm for nothing", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  for (const address of ["/review", "/activity/health", "/settings/bundles", ASSET]) {
    await page.goto(server.origin + address);
    await page.waitForLoadState("networkidle");
    const asked = [];
    const note = (request) => request.url().includes("/api/") && asked.push(request.url());
    page.on("request", note);
    for (const tab of await page.locator("nav.tabs a").all()) {
      await tab.hover();
      await tab.focus();
      await page.waitForTimeout(100);
    }
    page.off("request", note);
    assert.deepEqual(asked, [], address);
  }
});

test("opening a page starts no program", { timeout: 120000 }, async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  // The health checks have run by now, once, for whoever asked first.
  await expect(page.getByRole("heading", { name: "Checking your library…" })).toHaveCount(0, { timeout: 60000 });
  for (const address of PAGES)
    await t.test(address, async () => {
      const before = (await readFile(startedFile, "utf8")).length;
      await page.goto(server.origin + address);
      await page.waitForLoadState("networkidle");
      const ran = (await readFile(startedFile, "utf8")).slice(before).split("\n").filter(Boolean);
      const commands = ran.map((line) => line.replace(/^git (?:-[Cc] \S+ )*(\S+).*/, "git $1")).sort();
      assert.deepEqual(commands, GIT[address] ?? []);
    });
});

test("the window shows its frame and the page's title while the server has answered nothing", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  let answers;
  const until = new Promise((resolve) => (answers = resolve));
  await page.route("**/api/**", (route) => until.then(() => route.continue()));
  await page.goto(`${server.origin}/review`);
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible({ timeout: 1500 });
  await expect(page.getByRole("heading", { level: 1, name: "Review" })).toBeVisible({ timeout: 100 });
  // The answers come at last, and the page with them.
  answers();
  await expect(page.locator(".review-list").getByRole("link").first()).toBeVisible();
  await expect(page.getByRole("button", { name: "Accept change" })).toBeVisible();
});

test("a read that fails is said above what the page shows, and the next one takes it away", async (t) => {
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  t.after(() => page.close());
  await page.goto(server.url);
  await go(page, "/projects");
  const project = main(page).getByRole("link", { name: "docs", exact: true });
  await expect(project).toBeVisible();
  await page.route("**/api/config", (route) =>
    route.fulfill({ status: 500, json: { ok: false, code: "INTERNAL", error: "The disk is full." } }),
  );
  await go(page, "/review");
  await go(page, "/projects");
  const failure = main(page).getByRole("alert").filter({ hasText: "Projects could not load" });
  await expect(failure).toBeVisible();
  await expect(project).toBeVisible();
  await page.unroute("**/api/config");
  await failure.getByRole("button", { name: "Try again" }).click();
  await expect(failure).toHaveCount(0);
  await expect(project).toBeVisible();
});
