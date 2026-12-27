// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { go, launchFixture } from "./support.mjs";

const secret =
  "synthetic-key-not-a-credential\nhttps://user:synthetic-password@example.test/?token=synthetic-token\n<script>window.__secretExecuted=true</script>\n";
const env = 'EXAMPLE_KEY="synthetic-key-not-a-credential"\nEXAMPLE_URL=https://user:synthetic-password@example.test/\n';
async function fixture() {
  return launchFixture({
    configureFixture: async (fixture) => {
      for (const folder of ["env", "secrets"]) await fs.mkdir(path.join(fixture.root, "personal", folder));
      await fs.writeFile(path.join(fixture.root, "personal/secrets/example-key"), secret);
      await fs.writeFile(path.join(fixture.root, "personal/env/example.env"), env);
      await fs.writeFile(path.join(fixture.root, "personal/env/default.env"), env);
      execFileSync(process.execPath, [fixture.launcher, "index", "--full", "--format=json", "-q"], {
        env: fixture.env,
        stdio: "pipe",
      });
    },
  });
}

test("protected file UI masks, shows, hides and clears values on navigation without HTML execution", async (t) => {
  const app = await fixture();
  t.after(() => app.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.url);
  for (const [ref, name] of [
    ["personal//env/example", "example.env"],
    ["personal//secrets/example-key", "example-key"],
  ]) {
    await go(page, `/library/files?ref=${encodeURIComponent(ref)}&open=1`);
    await expect(page.getByRole("heading", { name, exact: true })).toBeVisible();
    await expect(page.getByLabel("Values hidden", { exact: true })).toBeVisible();
    assert.ok(!(await page.content()).includes("synthetic-password"));
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page.locator(".secret-content")).toContainText("synthetic-password");
    assert.equal(await page.evaluate(() => window.__secretExecuted), undefined);
    await page.getByRole("button", { name: "Hide", exact: true }).click();
    await expect(page.locator(".secret-content")).toHaveCount(0);
    await page.getByRole("button", { name: "Show", exact: true }).click();
    await expect(page.locator(".secret-content")).toBeVisible();
    await page
      .getByRole("navigation", { name: "Primary navigation" })
      .getByRole("link", { name: "Settings", exact: true })
      .click();
    await expect(page.locator(".secret-content")).toHaveCount(0);
    await page.goBack();
    await expect(page.getByLabel("Values hidden", { exact: true })).toBeVisible();
  }
  await fs.writeFile(path.join(app.root, "personal/env/new-file.env"), env);
  await go(
    page,
    `/library/files?${new URLSearchParams({ bundle: "personal", path: "env", file: "env/new-file.env", open: "1" })}`,
  );
  await expect(page.getByRole("heading", { name: "new-file.env", exact: true })).toBeVisible();
  await expect(page.getByLabel("Values hidden", { exact: true })).toBeVisible();
  await page.getByRole("button", { name: "Show", exact: true }).click();
  await expect(page.locator(".secret-content")).toContainText("synthetic-password");
  await page.getByRole("button", { name: "Hide", exact: true }).click();
  assert.deepEqual(errors, []);
});

test("a new secret says that it was made, and deleting it goes back to its folder", async (t) => {
  const app = await fixture();
  t.after(() => app.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(app.url);
  const said = (text) => page.getByRole("status").filter({ hasText: text });
  await go(page, `/library/new-sensitive?${new URLSearchParams({ kind: "secret", bundle: "personal" })}`);
  await page.getByRole("button", { name: "Create secret" }).click();
  await expect(page.getByLabel("File name")).toHaveAccessibleDescription("Enter a name.");
  await expect(page.getByLabel("File name")).toBeFocused();
  await page.getByLabel("File name").fill("one-key");
  await page.getByLabel("File contents").fill("synthetic");
  await page.getByRole("button", { name: "Create secret" }).click();
  await expect(said("one-key created")).toBeAttached();
  await expect(page.getByRole("heading", { name: "one-key", exact: true })).toBeFocused();
  await page.getByRole("button", { name: "More", exact: true }).click();
  await page.getByRole("button", { name: "Delete file…" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Delete file" }).click();
  await expect(said("one-key deleted")).toBeAttached();
  await expect(page.getByRole("row", { name: /^example-key/ })).toBeVisible();
  await expect(page.getByRole("row", { name: /^one-key/ })).toHaveCount(0);
  await expect(page.locator(".files-content")).toBeFocused();
});

test("the buttons of a new protected file stay in sight, and leave room for the control that has the focus", async (t) => {
  const app = await fixture();
  t.after(() => app.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.goto(app.url);
  for (const [kind, noun] of [
    ["env", "environment file"],
    ["secret", "secret"],
  ]) {
    await go(page, `/library/new-sensitive?kind=${kind}&bundle=personal`);
    const create = page.getByRole("button", { name: `Create ${noun}`, exact: true });
    const contents = page.getByLabel("File contents");
    await contents.fill("A=1\n".repeat(60));
    for (const [width, height] of [
      [1440, 900],
      [1440, 600],
      [1024, 768],
      [390, 700],
    ]) {
      await page.setViewportSize({ width, height });
      await create.click();
      await expect(page.getByText("Enter a name.")).toBeVisible();
      await expect(create).toBeInViewport({ ratio: 1 });
      // From the end of the text back to the name: neither is under the bar.
      const above = async (control) => {
        const [box, bar] = await Promise.all([control.boundingBox(), page.locator(".sticky-footer").boundingBox()]);
        return Math.min(0, bar.y - box.y - Math.min(box.height, 60));
      };
      await contents.focus();
      await contents.press("Shift+Tab");
      await expect(page.getByLabel("File name")).toBeFocused();
      await expect.poll(() => above(page.getByLabel("File name")), `the name at ${width}x${height}`).toBe(0);
    }
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByRole("button", { name: "Cancel" }).click();
    await page.getByRole("button", { name: "Discard changes" }).click();
  }
});

test("a file in a nested secrets folder is named a protected file akm manages only at the top level, with no value", async (t) => {
  const app = await fixture();
  t.after(() => app.stop());
  await fs.mkdir(path.join(app.root, "personal/projects/x/secrets"), { recursive: true });
  await fs.writeFile(path.join(app.root, "personal/projects/x/secrets/token"), secret);
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(app.url);
  await go(
    page,
    `/library/files?${new URLSearchParams({ bundle: "personal", path: "projects/x/secrets", file: "projects/x/secrets/token", open: "1" })}`,
  );
  await expect(page.getByRole("alert")).toContainText(
    "protected secret file that akm manages only at the top level of a bundle",
  );
  assert.ok(!(await page.content()).includes("synthetic-password"));
  await expect(page.getByRole("textbox")).toHaveCount(0);
});

test("in a read-only bundle the protected view shows Edit and Delete disabled, with the sentence akm gives", async (t) => {
  const app = await launchFixture({
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "vendor/env"));
      await fs.writeFile(path.join(fixture.root, "vendor/env/ro.env"), env);
    },
  });
  t.after(() => app.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  await page.goto(app.url);
  const reason = (
    await app.call(`/api/desktop/sensitive?${new URLSearchParams({ bundle: "vendor", file: "env/ro.env" })}`)
  ).body.data.actions.edit.reason;
  assert.ok(reason);
  await go(
    page,
    `/library/files?${new URLSearchParams({ bundle: "vendor", path: "env", file: "env/ro.env", open: "1" })}`,
  );
  await page.getByRole("button", { name: "More", exact: true }).click();
  for (const name of ["Delete file…", "Edit"]) {
    const control = page.getByRole("button", { name, exact: true });
    await expect(control).toHaveAttribute("aria-disabled", "true");
    await expect(control).toHaveAccessibleDescription(reason);
    await control.click({ force: true });
  }
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("textbox", { name: "File contents", exact: true })).toHaveCount(0);
});
