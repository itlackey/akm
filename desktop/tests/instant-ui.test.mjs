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
const PAGES = [
  "/",
  "/activity/health",
  "/activity/runs",
  "/activity/insights",
  "/activity/replay?period=30d&by=all",
  "/activity/history",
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
];
/** What a page that asks git about a bundle may start. */
const STATUS = ["git log", "git remote", "git rev-list", "git rev-parse", "git status"];
const GIT = {
  "/activity/history": ["git log"],
  [`${ASSET}&view=history`]: ["git log"],
  ...Object.fromEntries(PAGES.filter((address) => address.startsWith(FILES)).map((address) => [address, STATUS])),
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
      const commands = ran.map((line) => line.replace(/^git (?:-[Cc] \S+ )*(\S+).*/, "git $1")).sort();
      assert.deepEqual(commands, GIT[address] ?? []);
    });
});
