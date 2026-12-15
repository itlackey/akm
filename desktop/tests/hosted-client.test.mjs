// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, rm } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { launchFixture } from "./support.mjs";

test("the packaged hosted page uses only its frame's request function", { timeout: 120000 }, async (t) => {
  const { stage } = JSON.parse(execFileSync(process.execPath, ["scripts/package-web.mjs"], { encoding: "utf8" }));
  t.after(() => rm(stage, { recursive: true, force: true }));
  const server = await launchFixture({ login: false });
  t.after(() => server.stop());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(8000);
  const origin = "https://site.example";
  const prefix = "/assistants/one/";
  const unexpected = [];
  const calls = [];
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // Only the parent page and the packaged static files are available to the browser.
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) {
      if (url.pathname === "/") return route.fulfill({ contentType: "text/html", body: "<body></body>" });
      if (url.pathname.startsWith(`${prefix}_app/`))
        return route.fulfill({ path: path.join(stage, "build/client", url.pathname.slice(prefix.length)) });
      if (url.pathname.startsWith(prefix) && route.request().isNavigationRequest())
        return route.fulfill({ path: path.join(stage, "hosted.html") });
    }
    unexpected.push(url.href);
    return route.abort();
  });
  let deny = true;
  await page.exposeFunction("hostCall", async (target, method, body, hasSignal) => {
    calls.push({ target, method, hasSignal });
    const url = new URL(target, server.origin);
    assert.equal(url.origin, server.origin);
    assert.ok(target.startsWith("/api/"));
    if (deny && target === "/api/desktop/file/save")
      return { status: 401, body: { error: "Access revoked", code: "DENIED" } };
    const response = await fetch(url, {
      method,
      body,
      headers: { ...server.headers, Origin: server.origin, "Content-Type": "application/json" },
    });
    return { status: response.status, body: await response.json() };
  });
  await page.goto(origin);
  const frame = page.frameLocator("iframe");
  await page.evaluate((src) => {
    const element = document.createElement("iframe");
    element.width = "1200";
    element.height = "800";
    element.src = src;
    document.body.append(element);
  }, prefix);
  await expect(frame.locator("body")).toContainText("Open AKM Web from its host");
  assert.equal(calls.length, 0);
  await page.locator("iframe").evaluate((element) => {
    element.akmRequest = async (target, { method, body, signal }) => {
      if (element.offline && target === "/api/desktop/file/save") throw new Error("Host offline");
      const result = await window.hostCall(target, method, body, signal instanceof element.contentWindow.AbortSignal);
      return Response.json(result.body, { status: result.status });
    };
    element.contentWindow.location.reload();
  });
  await frame.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Library" }).click();
  await frame.getByRole("searchbox", { name: "Search library" }).fill("backup");
  await frame.getByRole("button", { name: "Search", exact: true }).click();
  await frame
    .getByRole("region", { name: "Search results" })
    .getByRole("link")
    .filter({ hasText: "restore laptop" })
    .first()
    .click();
  await frame.getByRole("link", { name: "Edit page", exact: true }).click();
  const editor = frame.getByRole("textbox", { name: /^Markdown (body|source, including optional frontmatter)$/ });
  const draft = `${await editor.inputValue()}\nEdited through the host.\n`;
  await editor.fill(draft);
  const save = frame.getByRole("button", { name: "Save changes", exact: true });
  await save.click();
  await expect(frame.getByText("Access revoked")).toBeVisible();
  await expect(editor).toHaveValue(draft);
  assert.equal(calls.filter((c) => c.target === "/api/desktop/file/save").length, 1);
  await page.locator("iframe").evaluate((element) => {
    element.offline = true;
  });
  await save.click();
  await expect(frame.getByText("Host offline")).toBeVisible();
  await expect(editor).toHaveValue(draft);
  deny = false;
  await page.locator("iframe").evaluate((element) => {
    element.offline = false;
    element.contentWindow.location.reload();
  });
  await expect(frame.getByRole("status").filter({ hasText: "Restored unsaved draft" })).toBeVisible();
  await expect(editor).toHaveValue(draft);
  await save.click();
  await expect(frame.getByRole("status").filter({ hasText: "Changes saved." })).toBeVisible();
  assert.match(await readFile(server.documentPath, "utf8"), /Edited through the host/);
  assert.ok(calls.some((c) => c.target.startsWith("/api/search?") && c.method === "GET"));
  assert.ok(calls.some((c) => c.target.startsWith("/api/desktop/file?") && c.hasSignal));
  assert.ok(calls.every((c) => !c.target.startsWith("/api/session")));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});
