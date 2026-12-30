// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The "Log out" control: shown to a person with a session cookie, absent when the request carries the header.

import assert from "node:assert/strict";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { documentEditor, launchFixture, open, projectsAndConnections } from "./support.mjs";

test("a person with a session sees Log out; it ends the session and shows the login form", {
  timeout: 90000,
}, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await open(page, server, "/");
  const button = page.getByRole("button", { name: "Log out" });
  await expect(button).toBeVisible();
  assert.equal((await server.call("/api/session")).body.session, true);
  assert.equal((await server.call("/api/session")).status, 200);

  await button.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByLabel("Access secret")).toBeVisible();
  assert.equal((await server.call("/api/session")).status, 401, "the old cookie no longer works");
});

test("with the header (Desktop, a proxy) there is no Log out", { timeout: 90000 }, async (t) => {
  const server = await launchFixture({ login: false });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const context = await browser.newContext({ extraHTTPHeaders: server.headers });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(`${server.origin}/`);
  await expect(page.getByRole("navigation", { name: "Primary navigation" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Log out" })).toHaveCount(0);
  const response = await fetch(`${server.origin}/api/session`, { headers: server.headers });
  assert.equal((await response.json()).session, false);
});

test("when the session ends the next API call shows the login form; with the header it is an error", {
  timeout: 90000,
}, async (t) => {
  const server = await launchFixture();
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  await open(page, server, "/");
  const nav = page.getByRole("navigation", { name: "Primary navigation" });
  await expect(nav).toBeVisible();
  await page.waitForLoadState("networkidle"); // the shell's own reads are done, so the click below makes the next call
  // The page's cookie is the one `call` uses: ending it here is an idle expiry or a restart as the page sees it.
  assert.equal((await server.call("/api/session/logout", {})).status, 200);
  await nav.getByRole("link", { name: /^Review(?:\s|$)/ }).click();
  await expect(page.getByLabel("Access secret")).toBeVisible();
  await expect(page.getByText("You were logged out.")).toBeVisible();
  await page.getByLabel("Access secret").fill(server.secret);
  await page.getByRole("button", { name: "Log in" }).click();
  await expect(page.getByRole("heading", { name: "Review", exact: true })).toBeVisible();
  await expect(page, "logging in comes back to the same address").toHaveURL(/\/review/);

  // The same 401 under the header (Desktop, a proxy) is the failure to show, not a reason to reload.
  const context = await browser.newContext({ extraHTTPHeaders: server.headers });
  const header = await context.newPage();
  header.setDefaultTimeout(8000);
  await header.goto(`${server.origin}/`);
  const headerNav = header.getByRole("navigation", { name: "Primary navigation" });
  await expect(headerNav).toBeVisible();
  await header.waitForLoadState("networkidle");
  let loads = 0;
  header.on("load", () => loads++);
  await header.route("**/api/proposals?*", (route) =>
    route.fulfill({
      status: 401,
      contentType: "application/json",
      body: JSON.stringify({ ok: false, error: "Missing or invalid application session.", code: "UNAUTHORIZED" }),
    }),
  );
  await headerNav.getByRole("link", { name: /^Review(?:\s|$)/ }).click();
  await expect(header.getByText("Missing or invalid application session.").first()).toBeVisible();
  assert.equal(loads, 0, "no reload");
  await expect(header.getByLabel("Access secret")).toHaveCount(0);
});

test("a session that ends while something is not saved is said once, and Log in comes back to it", {
  timeout: 90000,
}, async (t) => {
  const server = await launchFixture({ configureFixture: projectsAndConnections });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const asked = [];
  page.on("dialog", (dialog) => {
    asked.push(dialog.type());
    void dialog.accept();
  });
  const ended = page.getByRole("dialog", { name: "You were logged out" });
  // The page's own cookie, which is another one after each login.
  const end = async () =>
    assert.ok(await page.evaluate(async () => (await fetch("/api/session/logout", { method: "POST" })).ok));
  const logIn = async () => {
    await ended.getByRole("button", { name: "Log in" }).click();
    await page.getByLabel("Access secret").fill(server.secret);
    await page.getByRole("button", { name: "Log in" }).click();
  };
  await open(page, server, `/library/asset?${new URLSearchParams({ ref: server.refs.document, view: "edit" })}`);
  const editor = documentEditor(page);
  await editor.type("Written before the session ended.");
  await page.waitForLoadState("networkidle");
  await end();
  const address = page.url();
  await page.keyboard.press("Control+s");
  await expect(ended).toContainText("Your draft is kept.");
  await expect(page.getByText("Missing or invalid application session.")).toHaveCount(0);
  await logIn();
  await expect(page).toHaveURL(address);
  await expect(page.locator(".document-editor")).toContainText("Written before the session ended.");
  assert.deepEqual(asked, [], "a draft that is kept needs no question from the browser");

  // A form is not kept, so the dialog says so while the text can still be copied.
  await page.evaluate(() => sessionStorage.clear());
  await page.goto(`${server.origin}/projects?add`);
  await page.getByLabel(/^Name/).fill("garden");
  await page.getByLabel(/^Folders/).fill("/tmp/garden");
  await page.waitForLoadState("networkidle");
  await end();
  await page.getByRole("button", { name: "Add project" }).click();
  await expect(ended).toContainText("What you have not saved is lost when you log in.");
  await ended.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByLabel(/^Name/)).toHaveValue("garden");
  await expect(page.getByText("You were logged out.")).toBeVisible();
});
