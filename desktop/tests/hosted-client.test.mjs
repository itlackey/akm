// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { chromium, expect } from "@playwright/test";
import { createFixture } from "../scripts/fixture.mjs";

test("the packaged hosted page uses only its frame's request function", { timeout: 120000 }, async (t) => {
  const { stage } = JSON.parse(execFileSync(process.execPath, ["scripts/package-web.mjs"], { encoding: "utf8" }));
  t.after(() => rm(stage, { recursive: true, force: true }));

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const fixture = await createFixture();
  const original = process.env;
  process.env = fixture.env;
  t.after(() => {
    process.env = original;
    return fixture.cleanup();
  });
  await symlink(path.resolve("node_modules"), path.join(stage, "node_modules"), "junction");
  const listeners = process.listenerCount("message");
  const { operations, apiVersion } = await import(pathToFileURL(path.join(stage, "operations.js")).href);
  const {
    catalog,
    resolveOperation,
    apiVersion: version,
  } = await import(pathToFileURL(path.join(stage, "catalog.js")).href);
  assert.equal(process.listenerCount("message"), listeners);
  assert.equal(apiVersion, 1);
  assert.equal(version, apiVersion);
  assert.deepEqual(catalog, JSON.parse(JSON.stringify(operations)));
  assert.equal(catalog.postDesktopUsagePage.kind, "read");
  assert.equal(catalog.postDocumentsCheck.kind, "read");
  assert.equal(catalog.postDesktopFileSave.kind, "write");
  assert.throws(() => resolveOperation("/api/session/link", { method: "POST" }));
  assert.throws(() => resolveOperation("https://example.org/api/desktop", { method: "GET" }));
  assert.deepEqual(resolveOperation("/api/proposals/a%20b?id=other", { method: "GET" }), {
    name: "getProposalsId",
    params: { id: "a b" },
  });
  assert.deepEqual(
    resolveOperation("/api/proposals/a/reject", { method: "POST", body: '{"id":"other","reason":"test"}' }),
    {
      name: "postProposalsIdReject",
      params: { id: "a", reason: "test" },
    },
  );
  assert.equal((await operations.getProposalsId.run({})).status, 400);
  assert.equal((await operations.postDesktopPreferences.run({ theme: "x".repeat(65536) })).status, 413);
  await assert.rejects(operations.postDesktopFileSave.run({}, { signal: AbortSignal.abort() }), { name: "AbortError" });
  const literal = "https://user:synthetic@example.test/";
  await mkdir(path.join(fixture.root, "personal/env"));
  await writeFile(path.join(fixture.root, "personal/env/example.env"), literal);
  const revealed = await operations.postDesktopSensitiveReveal.run({ bundle: "personal", file: "env/example.env" });
  assert.equal(revealed.data.content, literal);
  let saved;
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
    assert.ok(target.startsWith("/api/"));
    if (deny && target === "/api/desktop/file/save")
      return { status: 401, body: { error: "Access revoked", code: "DENIED" } };
    const { name, params } = resolveOperation(target, { method, body });
    if (name === "postDesktopFileSave") saved = params;
    const result = await operations[name].run(params);
    return { status: result.ok ? 200 : result.status, body: result };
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
  assert.match(await readFile(fixture.documentPath, "utf8"), /Edited through the host/);
  const conflict = await operations.postDesktopFileSave.run(saved);
  assert.equal(conflict.status, 409);
  assert.equal(conflict.code, "ASSET_CONTENT_CHANGED");
  assert.ok(calls.some((c) => c.target.startsWith("/api/search?") && c.method === "GET"));
  assert.ok(calls.some((c) => c.target.startsWith("/api/desktop/file?") && c.hasSignal));
  assert.ok(calls.every((c) => !c.target.startsWith("/api/session")));
  assert.deepEqual(unexpected, []);
  assert.deepEqual(errors, []);
});
