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

const PAGES = [
  "/",
  "/activity/health",
  "/activity/runs",
  "/activity/insights",
  "/activity/replay?period=30d&by=all",
  "/activity/history",
  "/library/map",
];
/** What a page that asks git about a bundle may start. */
const GIT = { "/activity/history": ["git log"] };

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
      const commands = ran.map((line) => line.replace(/^git -C \S+ -c \S+ (\S+).*/, "git $1")).sort();
      assert.deepEqual(commands, GIT[address] ?? []);
    });
});
