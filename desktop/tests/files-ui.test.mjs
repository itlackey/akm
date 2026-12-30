// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import test from "node:test";
import { chromium, expect } from "@playwright/test";
import { explain } from "../src/lib/messages.ts";
import { answered, documentEditor, go, launchFixture } from "./support.mjs";

const opened = (ref, folder, file) =>
  `/library/files?${new URLSearchParams({ bundle: "personal", path: folder, file, ref, open: "1" })}`;
const exists = (file) =>
  fs.access(file).then(
    () => true,
    () => false,
  );

async function session(t, options = {}, viewport = { width: 1280, height: 860 }) {
  const app = await launchFixture(options);
  t.after(() => app.stop());
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(app.url);
  return { app, page, errors };
}

test("Move to… on the open file asks for a folder in the tree, and the page follows the file with its history", async (t) => {
  const { app, page } = await session(t, {
    metrics: true,
    configureFixture: async (fixture) => fs.mkdir(path.join(fixture.root, "personal/knowledge/archive")),
  });
  await go(page, opened(app.refs.document, "knowledge", "knowledge/restore-laptop.md"));
  // An opened page moves focus to its heading once it has loaded; a key pressed before then goes to the heading.
  await expect(page.getByRole("heading", { level: 2, name: "Restore a laptop" })).toBeFocused();
  const tree = page.getByRole("tree", { name: "Bundle files" });
  const item = tree.getByRole("treeitem", { name: "restore-laptop.md" });
  await item.focus();
  await page.keyboard.press("ContextMenu");
  const menu = page.getByRole("menu", { name: "Actions for restore-laptop.md" });
  await expect(menu).toBeVisible();
  await menu.getByRole("menuitem", { name: /^Move to…/ }).click();
  const dialog = page.getByRole("dialog", { name: "Move restore-laptop.md" });
  await dialog.getByRole("treeitem", { name: "archive" }).click();
  await Promise.all([
    answered(page, "/api/desktop/files/move"),
    dialog.getByRole("button", { name: "Move here" }).click(),
  ]);
  await expect(
    page.getByRole("status").filter({ hasText: "restore-laptop.md moved to knowledge/archive" }),
  ).toBeAttached();
  await expect(page).toHaveURL(/path=knowledge%2Farchive/);
  await expect(page.locator(".document-body")).toContainText("Verify the checksum");
  assert.equal(await exists(path.join(app.root, "personal/knowledge/archive/restore-laptop.md")), true);
  assert.equal(await exists(app.documentPath), false);
  const moved = (await app.call(`/api/asset?ref=${encodeURIComponent("personal//knowledge/archive/restore-laptop")}`))
    .body.data;
  assert.ok(moved.feedback.counts.positive >= 1, "the asset kept its feedback at the new place");
});

const folderOf = async (app, folder, bundle = "personal") =>
  (await app.call(`/api/bundles/files?${new URLSearchParams({ bundle, path: folder, hidden: "1" })}`)).body.data;
/** akm's sentence in Desktop's words, as a page shows it. */
const said = (reason) => explain(reason).message;
const reasonOf = async (app, bundle, folder, name, action) =>
  (await folderOf(app, folder, bundle)).entries.find((entry) => entry.name === name).actions[action].reason;

async function claudeBundle(fixture) {
  const file = path.join(fixture.root, "config/config.json");
  const config = JSON.parse(await fs.readFile(file, "utf8"));
  config.bundles.claude = {
    path: path.join(fixture.root, "claude"),
    writable: true,
    adapter: "claude",
  };
  await fs.writeFile(file, JSON.stringify(config));
  await fs.mkdir(path.join(fixture.root, "claude/commands"), { recursive: true });
  await fs.writeFile(
    path.join(fixture.root, "claude/commands/review.md"),
    "---\ndescription: Review a change\n---\n# Review\n\nLook at the diff.\n",
  );
}

test("the menu offers what akm allows and says why not: a read-only bundle, another adapter's bundle, a protected file, a skill", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await claudeBundle(fixture);
      await fs.mkdir(path.join(fixture.root, "personal/env"));
      await fs.writeFile(path.join(fixture.root, "personal/env/prod.env"), "TOKEN=synthetic\n");
    },
  });
  const menuFor = async (bundle, folder, name) => {
    await go(page, `/library/files?${new URLSearchParams({ bundle, path: folder })}`);
    await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    return page.getByRole("menu", { name: `Actions for ${name}` });
  };
  const item = (menu, label) => menu.getByRole("menuitem", { name: new RegExp(`^${label}`) });
  for (const [bundle, folder, name, enabled, refused] of [
    ["vendor", "knowledge", "vendor-backup.md", ["Copy to…"], ["Rename", "Move to…", "Archive", "Delete"]],
    ["claude", "commands", "review.md", ["Rename", "Move to…", "Copy to…", "Delete"], ["Archive"]],
    ["personal", "env", "prod.env", [], ["Rename", "Move to…", "Copy to…", "Archive", "Delete"]],
    ["personal", "skills/backup-check", "SKILL.md", ["Copy to…"], ["Rename", "Move to…"]],
  ]) {
    const menu = await menuFor(bundle, folder, name);
    for (const label of enabled)
      await expect(item(menu, label), `${name}: ${label}`).not.toHaveAttribute("aria-disabled", "true");
    for (const label of refused) {
      const control = item(menu, label);
      await expect(control, `${name}: ${label}`).toHaveAttribute("aria-disabled", "true");
      const action = { Rename: "move", "Move to…": "move", "Copy to…": "copy", Archive: "retire", Delete: "delete" }[
        label
      ];
      // The sentence that describes the control is the one akm reports for it, and it is on the screen once.
      const reason = said(await reasonOf(app, bundle, folder, name, action));
      await expect(control).toHaveAccessibleDescription(reason);
      await expect(menu.getByText(reason, { exact: true })).toHaveCount(1);
    }
    await page.keyboard.press("Escape");
  }
  // A refused control stays focusable and does nothing.
  const menu = await menuFor("vendor", "knowledge", "vendor-backup.md");
  await item(menu, "Delete").focus();
  await expect(item(menu, "Delete")).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  assert.equal(await exists(app.vendorPath), true);
});

test("a rename in the tree is a rename on disk, announced, and the open page follows it", async (t) => {
  const { app, page } = await session(t);
  await go(page, opened(app.refs.document, "knowledge", "knowledge/restore-laptop.md"));
  // An opened page moves focus to its heading once it has loaded; a rename started before then would lose focus.
  await expect(page.getByRole("heading", { level: 2, name: "Restore a laptop" })).toBeFocused();
  const tree = page.getByRole("tree", { name: "Bundle files" });
  await tree.getByRole("treeitem", { name: "restore-laptop.md" }).focus();
  await page.keyboard.press("F2");
  const input = tree.getByRole("textbox", { name: "New name for restore-laptop.md" });
  await expect(input).toBeFocused();
  await input.fill("restore-desktop.md");
  await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
  await expect(
    page.getByRole("status").filter({ hasText: "restore-laptop.md renamed to restore-desktop.md" }),
  ).toBeAttached();
  await expect(page.locator(".document-body")).toContainText("Verify the checksum");
  await expect(page).toHaveURL(/restore-desktop/);
  assert.equal(await exists(path.join(app.root, "personal/knowledge/restore-desktop.md")), true);
  assert.equal(await exists(app.documentPath), false);
  await expect(tree.getByRole("treeitem", { name: "restore-desktop.md" })).toBeVisible();
  // Escape leaves the name as it was.
  await tree.getByRole("treeitem", { name: "restore-desktop.md" }).focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "New name for restore-desktop.md" }).fill("nothing.md");
  await page.keyboard.press("Escape");
  await expect(tree.getByRole("treeitem", { name: "restore-desktop.md" })).toBeVisible();
  assert.equal(await exists(path.join(app.root, "personal/knowledge/nothing.md")), false);
});

test("dropping a file on a folder names both and asks once; protected files cannot be dragged", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "personal/knowledge/archive"));
      await fs.mkdir(path.join(fixture.root, "personal/env"));
      await fs.writeFile(path.join(fixture.root, "personal/env/prod.env"), "TOKEN=synthetic\n");
    },
  });
  await go(page, "/library/files?bundle=personal&path=knowledge");
  const row = page.getByRole("row", { name: /restore-laptop\.md/ });
  const folder = page.getByRole("row", { name: /^archive/ });
  await row.dragTo(folder);
  const dialog = page.getByRole("dialog", { name: "Move restore-laptop.md into archive?" });
  await expect(dialog).toBeVisible();
  await dialog.getByRole("button", { name: "Cancel" }).click();
  assert.equal(await exists(app.documentPath), true, "cancelling moves nothing");
  await row.dragTo(folder);
  await Promise.all([
    answered(page, "/api/desktop/files/move"),
    page.getByRole("dialog").getByRole("button", { name: "Move here" }).click(),
  ]);
  await expect(page.getByRole("row", { name: /restore-laptop\.md/ })).toHaveCount(0);
  await expect(page.locator(".files-content")).toBeFocused();
  assert.equal(await exists(path.join(app.root, "personal/knowledge/archive/restore-laptop.md")), true);
  await go(page, "/library/files?bundle=personal&path=env");
  await expect(page.getByRole("row", { name: /prod\.env/ })).not.toHaveAttribute("draggable", "true");
});

test("the list shows size and modified time from akm", async (t) => {
  const { app, page } = await session(t);
  await go(page, "/library/files?bundle=personal&path=knowledge");
  const listed = (await folderOf(app, "knowledge")).entries.find((entry) => entry.name === "restore-laptop.md");
  const row = page.getByRole("row", { name: /restore-laptop\.md/ });
  await expect(row.locator("td.size")).toHaveText(/\d+ B/);
  // Every row here is the same kind, so the kind is not a column.
  await expect(page.getByRole("columnheader", { name: "Kind" })).toHaveCount(0);
  // A compact time on one line, with the full timestamp in the cell's title.
  const modified = row.locator("td.modified");
  await expect(modified.locator("time")).toHaveAttribute("datetime", listed.modified);
  await expect(modified.locator("time")).toHaveAttribute("title", /\d{4}/);
  const lines = await modified.evaluate((cell) => {
    const range = document.createRange();
    range.selectNodeContents(cell);
    return new Set([...range.getClientRects()].map((box) => Math.round(box.top))).size;
  });
  assert.equal(lines, 1, "the time fits one line");
});

const linker = (name, ref) =>
  `---\ndescription: Links to ${name}\nupdated: 2026-11-01\n---\n\nSee ${ref} for details.\n`;

test("after a move the page counts the links that still name the old place; one button rewrites them and says what changed", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "personal/knowledge/archive"));
      await fs.writeFile(
        path.join(fixture.root, "personal/knowledge/linker.md"),
        linker("the laptop guide", "personal//knowledge/restore-laptop"),
      );
      await fs.writeFile(
        path.join(fixture.root, "vendor/knowledge/vendor-linker.md"),
        linker("the laptop guide", "personal//knowledge/restore-laptop"),
      );
    },
  });
  await go(page, opened(app.refs.document, "knowledge", "knowledge/restore-laptop.md"));
  // An opened page moves focus to its heading once it has loaded; a key pressed before then goes to the heading.
  await expect(page.getByRole("heading", { level: 2, name: "Restore a laptop" })).toBeFocused();
  await expect(page.getByRole("button", { name: /^Update \d+ links?$/ })).toHaveCount(0);
  await page.getByRole("tree", { name: "Bundle files" }).getByRole("treeitem", { name: "restore-laptop.md" }).focus();
  await page.keyboard.press("ContextMenu");
  await page.getByRole("menuitem", { name: /^Move to…/ }).click();
  await page.getByRole("dialog").getByRole("treeitem", { name: "archive" }).click();
  await Promise.all([
    answered(page, "/api/desktop/files/move"),
    page.getByRole("dialog").getByRole("button", { name: "Move here" }).click(),
  ]);
  const notice = page.getByRole("region", { name: "Links to the old place" });
  await expect(notice).toContainText("2 links still point to the old place.");
  // The read-only bundle is counted and says why it is not updated: akm's sentence.
  const blocker = (await app.call("/api/bundles")).body.data.bundles.find(
    (entry) => entry.name === "vendor",
  ).writeBlocker;
  await expect(notice).toContainText(`1 link in vendor cannot be updated: ${blocker}`);
  const before = await fs.readFile(path.join(app.root, "personal/knowledge/linker.md"), "utf8");
  assert.match(before, /personal\/\/knowledge\/restore-laptop /, "nothing is rewritten before the click");
  await Promise.all([
    answered(page, "/api/assets/update-moved-links"),
    notice.getByRole("button", { name: "Update 1 link" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Updated 1 link in 1 file" })).toContainText("linker.md");
  await expect(page.locator(".files-content")).toBeFocused();
  assert.match(
    await fs.readFile(path.join(app.root, "personal/knowledge/linker.md"), "utf8"),
    /personal\/\/knowledge\/archive\/restore-laptop for details/,
  );
  assert.equal(
    await fs.readFile(path.join(app.root, "vendor/knowledge/vendor-linker.md"), "utf8"),
    linker("the laptop guide", "personal//knowledge/restore-laptop"),
    "a read-only bundle is not written",
  );
});

test("a rename without an ending keeps it, a relative link to the file is followed, and focus stays on the file", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) =>
      fs.writeFile(
        path.join(fixture.root, "personal/knowledge/linker.md"),
        "# Linker\n\nRead [the guide](restore-laptop.md#steps) and [the old one](gone.md).\n",
      ),
  });
  const linking = path.join(app.root, "personal/knowledge/linker.md");
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await page.getByRole("button", { name: "Actions for restore-laptop.md", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Rename/ }).click();
  const input = page.getByRole("textbox", { name: "New name for restore-laptop.md" });
  await input.fill("restore a desktop");
  await Promise.all([answered(page, "/api/desktop/files/move"), input.press("Enter")]);
  await expect(page.getByRole("status").filter({ hasText: "renamed to restore a desktop.md" })).toBeAttached();
  await expect(page.locator(".file-link", { hasText: "restore a desktop.md" })).toBeFocused();
  // On a phone the links that are left are in view beside the renamed file, however far the list has scrolled.
  await page.setViewportSize({ width: 390, height: 500 });
  await page.locator(".file-link", { hasText: "restore a desktop.md" }).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 400);
  await expect(page.getByRole("button", { name: "Update 1 link" })).toBeInViewport({ ratio: 1 });
  await page.setViewportSize({ width: 1280, height: 860 });
  // Until the link is updated, the reader sees that it is broken.
  await go(page, opened("personal//knowledge/linker", "knowledge", "knowledge/linker.md"));
  await expect(page.locator(".document-body")).toContainText("the guide (broken link: restore-laptop.md#steps)");
  await expect(page.locator(".document-body")).toContainText("the old one (broken link: gone.md)");
  await page.getByRole("tree", { name: "Bundle files" }).getByRole("treeitem", { name: "linker.md" }).focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "New name for linker.md" }).fill("a/b");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("alert")).toContainText("A name cannot contain “/”.");
  await expect(page.getByRole("treeitem", { name: "linker.md" })).toBeFocused();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "New name for linker.md" }).fill("linking");
  await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
  const notice = page.getByRole("region", { name: "Links to the old place" });
  await expect(notice).toContainText("1 link still points to the old place.");
  await Promise.all([
    answered(page, "/api/assets/update-moved-links"),
    notice.getByRole("button", { name: "Update 1 link" }).click(),
  ]);
  const text = await fs.readFile(path.join(path.dirname(linking), "linking.md"), "utf8");
  assert.match(text, /\[the guide\]\(restore%20a%20desktop\.md#steps\) and \[the old one\]\(gone\.md\)/);
});

test("a rename that worked is no failure: a fault in another file is not told, a history that stays behind is", async (t) => {
  const { app, page } = await session(t);
  const personal = (file) => path.join(app.root, "personal", file);
  const rename = async (from, to) => {
    await page.getByRole("button", { name: `Actions for ${from}`, exact: true }).click();
    await page.getByRole("menuitem", { name: /^Rename/ }).click();
    const input = page.getByRole("textbox", { name: `New name for ${from}` });
    await input.fill(to);
    const [answer] = await Promise.all([answered(page, "/api/desktop/files/move"), input.press("Enter")]);
    await expect(page.locator(".file-link", { hasText: to })).toBeFocused();
    return answer;
  };
  await go(page, "/library/files?bundle=personal&path=knowledge");
  // akm says of this file, whenever it indexes, that it skips it.
  await fs.mkdir(personal("workflows"), { recursive: true });
  await fs.writeFile(personal("workflows/release.md"), "---\ntitle: Release\n---\n# Release\n\n## Steps\n\n1. Go\n");
  await rename("review-example.md", "reviewed.md");
  const said = page.locator(".toasts").getByRole("group", { name: "Notification" });
  await expect(said.filter({ hasText: "review-example.md renamed to reviewed.md" })).toHaveAttribute(
    "data-toast",
    "success",
  );
  await expect(page.getByRole("alert")).toHaveCount(0);
  await expect(page.locator("main")).not.toContainText("release.md");
  // A second new file with the same text: akm cannot tell which of the two the asset became.
  await fs.copyFile(personal("knowledge/reviewed.md"), personal("knowledge/twin.md"));
  await rename("reviewed.md", "once-more.md");
  await expect(said.filter({ hasText: "renamed to once-more.md" })).toContainText(
    "Its history stays with the old name.",
  );
  await expect(page.locator("main")).not.toContainText("That did not work");
});

test("the page has no move form: its header offers no rename or move, and Edit and Archive come from akm's verdicts", async (t) => {
  const { app, page } = await session(t);
  await go(page, opened(app.refs.document, "knowledge", "knowledge/restore-laptop.md"));
  const header = page.locator(".page-header");
  await expect(header.getByRole("button", { name: "Archive" })).not.toHaveAttribute("aria-disabled", "true");
  await expect(header.getByRole("button", { name: /Rename or move/ })).toHaveCount(0);
  await go(
    page,
    opened(app.refs.vendor, "knowledge", "knowledge/vendor-backup.md").replace("bundle=personal", "bundle=vendor"),
  );
  const edit = page.getByRole("button", { name: "Edit", exact: true });
  await expect(edit).toHaveAttribute("aria-disabled", "true");
  await expect(page.locator(".page-header .facts")).toContainText("This bundle is read only.");
  const retire = header.getByRole("button", { name: "Archive" });
  await expect(retire).toHaveAttribute("aria-disabled", "true");
  await expect(retire).toHaveAccessibleDescription("This bundle is read only.");
});

/** Files' one way to create: opens the form in `folder` of `bundle` and gives the dialog. */
async function createIn(page, bundle, folder) {
  const address = `/library/files?${new URLSearchParams({ bundle, path: folder })}`;
  await go(page, address);
  // The folder that was open stays until the other one is there.
  await page.waitForURL((url) => url.pathname + url.search === address);
  await page.getByRole("button", { name: "Create asset", exact: true }).click();
  return page.getByRole("dialog", { name: "Create asset" });
}
const create = (page, dialog) =>
  Promise.all([
    answered(page, "/api/documents/create-file"),
    dialog.getByRole("button", { name: "Create asset" }).click(),
  ]);

test("Create asset starts with the bundle and the type of the folder, and makes the file there with akm's text", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      for (const folder of ["personal/lessons", "personal/workflows", "personal/reports", "shared/knowledge/team"])
        await fs.mkdir(path.join(fixture.root, folder), { recursive: true });
    },
  });
  const typeOf = async (folder, bundle = "personal") => (await folderOf(app, folder, bundle)).newFile.type;
  assert.equal(await typeOf("lessons"), "lesson");
  assert.equal(await typeOf("reports"), null);
  for (const [bundle, folder, type] of [
    ["personal", "lessons", "lesson"],
    ["personal", "workflows", "workflow"],
    ["personal", "reports", "file"],
    // The bundle's own top folder holds no type; knowledge is what a person writes most.
    ["personal", "", "knowledge"],
  ]) {
    const dialog = await createIn(page, bundle, folder);
    await expect(dialog.getByLabel("Name")).toBeFocused();
    await expect(dialog.getByLabel("Type")).toHaveValue(type);
    await expect(dialog.getByLabel("Bundle")).toHaveValue(bundle);
    await dialog.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByRole("button", { name: "Create asset", exact: true })).toBeFocused();
  }
  // In another bundle's folder it makes the file there, not in the default bundle's knowledge/ root.
  const team = await createIn(page, "shared", "knowledge/team");
  await expect(team).toContainText("Saves to shared/knowledge/team");
  await team.getByLabel("Name").fill("onboarding");
  await create(page, team);
  await expect(page.getByRole("heading", { name: /onboarding/i })).toBeVisible();
  assert.equal(await exists(path.join(app.root, "shared/knowledge/team/onboarding.md")), true);
  assert.equal(await exists(path.join(app.root, "personal/knowledge/onboarding.md")), false);
  // A lesson starts with the keys akm requires for one, and is indexed at once.
  const lesson = await createIn(page, "personal", "lessons");
  await lesson.getByLabel("Name").fill("restore-order");
  await create(page, lesson);
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  const text = await fs.readFile(path.join(app.root, "personal/lessons/restore-order.md"), "utf8");
  assert.match(text, /^---\n/);
  const found = (await app.call("/api/bundles/files?bundle=personal&path=lessons")).body.data.entries.find(
    (entry) => entry.name === "restore-order.md",
  );
  assert.deepEqual(found.assets, [{ ref: "personal//lessons/restore-order", type: "lesson" }]);
  // A name with a folder in it is refused beside the field, in Desktop's words, before anything is asked of akm.
  const nested = await createIn(page, "personal", "lessons");
  await nested.getByLabel("Name").fill("a/b:c");
  await nested.getByRole("button", { name: "Create asset" }).click();
  await expect(nested.getByLabel("Name")).toHaveAccessibleDescription(
    "A name cannot contain “/”. Open the folder in Files first, then create the asset there.",
  );
  await expect(nested.getByLabel("Name")).toBeFocused();
  await nested.getByRole("button", { name: "Cancel" }).click();
  // A name that is taken is refused by akm, in the dialog, and the file is untouched.
  const again = await createIn(page, "personal", "lessons");
  await again.getByLabel("Name").fill("restore-order");
  await create(page, again);
  await expect(again.getByText("This name is already used in the folder.")).toBeVisible();
  await expect(again.getByLabel("Name")).toBeFocused();
  await expect(again.getByLabel("Name")).toHaveAccessibleDescription("This name is already used in the folder.");
  assert.equal(await fs.readFile(path.join(app.root, "personal/lessons/restore-order.md"), "utf8"), text);
});

test("another type or bundle chosen in Create asset goes where akm keeps that type, whatever folder is open", async (t) => {
  const { app, page } = await session(t);
  for (const [name, type, bundle, file] of [
    ["tidy-desk", "fact", "personal", "personal/facts/tidy-desk.md"],
    ["check-disk", "script", "personal", "personal/scripts/check-disk.sh"],
    ["shared-note", "knowledge", "shared", "shared/knowledge/shared-note.md"],
  ]) {
    const dialog = await createIn(page, "personal", "knowledge");
    await expect(dialog).toContainText("Saves to personal/knowledge");
    await dialog.getByLabel("Name").fill(name);
    await dialog.getByLabel("Type").selectOption(type);
    await dialog.getByLabel("Bundle").selectOption(bundle);
    await expect(dialog).not.toContainText("Saves to");
    await create(page, dialog);
    await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
    assert.equal(await exists(path.join(app.root, file)), true, file);
  }
  // A read-only bundle is listed and cannot be chosen.
  const dialog = await createIn(page, "personal", "knowledge");
  await expect(dialog.getByRole("option", { name: "vendor (read only)" })).toBeDisabled();
});

test("where akm refuses a new file the button is disabled with its sentence, said once; a folder can still be made where only a file is refused", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await claudeBundle(fixture);
      await fs.mkdir(path.join(fixture.root, "personal/env"));
    },
  });
  for (const [bundle, folder] of [
    ["vendor", "knowledge"],
    ["claude", "commands"],
  ]) {
    await go(page, `/library/files?${new URLSearchParams({ bundle, path: folder })}`);
    const listing = await folderOf(app, folder, bundle);
    assert.equal(listing.newFile.allowed, false, `${bundle}/${folder}`);
    const bar = page.locator(".folder-bar");
    const button = bar.getByRole("button", { name: "Create asset", exact: true });
    await expect(button).toHaveAttribute("aria-disabled", "true");
    await expect(bar.getByText(said(listing.newFile.reason))).toHaveCount(1);
    await expect(button).toHaveAccessibleDescription(new RegExp(said(listing.newFile.reason).slice(0, 20)));
    await button.click({ force: true });
    await expect(page.getByRole("dialog")).toHaveCount(0);
    const folderButton = page.getByRole("button", { name: "New folder", exact: true });
    if (listing.place.allowed) await expect(folderButton).not.toHaveAttribute("aria-disabled", "true");
    else {
      await expect(folderButton).toHaveAttribute("aria-disabled", "true");
      await expect(bar.getByText(said(listing.place.reason))).toHaveCount(1);
    }
  }
  // skills/ takes a folder, which the person makes, and a skill, whose folder akm makes with its SKILL.md.
  const skill = await createIn(page, "personal", "skills");
  await expect(skill.getByLabel("Type")).toHaveValue("skill");
  await skill.getByLabel("Name").fill("tidy-notes");
  await create(page, skill);
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  assert.match(
    await fs.readFile(path.join(app.root, "personal/skills/tidy-notes/SKILL.md"), "utf8"),
    /^---\nname: tidy-notes\n/,
  );
  await go(page, "/library/files?bundle=personal&path=skills");
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "New folder" });
  await dialog.getByLabel("Name").fill("restore");
  await Promise.all([
    answered(page, "/api/desktop/files/folder"),
    dialog.getByRole("button", { name: "Create folder" }).click(),
  ]);
  await expect(page.getByRole("row", { name: /^restore/ })).toBeVisible();
  assert.equal((await fs.stat(path.join(app.root, "personal/skills/restore"))).isDirectory(), true);
});

test("a file that is no asset and an empty folder are deleted after one confirmation; an asset is retired; a folder with files is not deleted", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await fs.mkdir(path.join(fixture.root, "personal/notes"));
      await fs.writeFile(path.join(fixture.root, "personal/notes/todo.txt"), "one\n");
      await fs.mkdir(path.join(fixture.root, "personal/empty"));
    },
  });
  const row = (name) => page.getByRole("row", { name: new RegExp(`^${name}`) });
  const choose = async (name, item) => {
    await page.getByRole("button", { name: `Actions for ${name}`, exact: true }).click();
    return page.getByRole("menuitem", { name: new RegExp(`^${item}`) });
  };
  await go(page, "/library/files?bundle=personal&path=");
  // A folder with files says why it is not deleted: akm's sentence, on a control that stays focusable.
  const full = await choose("notes", "Delete");
  await expect(full).toHaveAttribute("aria-disabled", "true");
  await expect(full).toContainText(said(await reasonOf(app, "personal", "", "notes", "delete")));
  await full.focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await page.keyboard.press("Escape");
  // An empty folder: one confirmation, then it is gone.
  await (await choose("empty", "Delete")).click();
  await expect(page.getByRole("dialog", { name: "Delete empty?" })).toBeVisible();
  await Promise.all([
    answered(page, "/api/desktop/files/delete"),
    page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click(),
  ]);
  await expect(row("empty")).toHaveCount(0);
  assert.equal(await exists(path.join(app.root, "personal/empty")), false);
  // A file that is no asset.
  await go(page, "/library/files?bundle=personal&path=notes");
  await (await choose("todo.txt", "Delete")).click();
  await page.getByRole("dialog").getByRole("button", { name: "Cancel" }).click();
  assert.equal(await exists(path.join(app.root, "personal/notes/todo.txt")), true, "cancelling deletes nothing");
  await expect(page.getByRole("button", { name: "Actions for todo.txt" })).toBeFocused();
  await (await choose("todo.txt", "Delete")).click();
  await Promise.all([
    answered(page, "/api/desktop/files/delete"),
    page.getByRole("dialog").getByRole("button", { name: "Delete", exact: true }).click(),
  ]);
  await expect(row("todo.txt")).toHaveCount(0);
  await expect(page.locator(".files-content")).toBeFocused();
  assert.equal(await exists(path.join(app.root, "personal/notes/todo.txt")), false);
  // An asset is archived, not deleted, and the archive is recoverable.
  await go(page, "/library/files?bundle=personal&path=knowledge");
  const asset = await choose("review-example.md", "Delete");
  await expect(asset).toHaveAttribute("aria-disabled", "true");
  await expect(asset).toContainText(said(await reasonOf(app, "personal", "knowledge", "review-example.md", "delete")));
  await Promise.all([answered(page, "/api/asset/retire"), page.getByRole("menuitem", { name: /^Archive/ }).click()]);
  await expect(page.getByRole("status").filter({ hasText: "review-example.md archived" })).toBeAttached();
  await expect(row("review-example")).toHaveCount(0);
  assert.equal(await exists(path.join(app.root, "personal/knowledge/review-example.md")), false);
  await page
    .getByRole("status")
    .filter({ hasText: "review-example.md archived" })
    .getByRole("button", { name: "Undo" })
    .click();
  await expect(row("review-example").locator(".file-link")).toBeFocused();
});

const uncommitted = async (app, bundle) =>
  (await app.call("/api/bundles")).body.data.bundles.find((entry) => entry.name === bundle).git?.uncommitted;

const commitButton = (page) => page.getByRole("button", { name: /^Commit/ });
const pushButton = (page) => page.getByRole("button", { name: /^Push / });

test("Commit lists every file it would record and asks for a message; nothing commits before that, and with nothing to commit there is no button", async (t) => {
  const { app, page } = await session(t, { git: true });
  const write = (file, text) => fs.writeFile(path.join(app.root, "personal/knowledge", file), text);
  await write("new-note.md", "# New note\n");
  await write("another.md", "# Another\n");
  await fs.appendFile(app.documentPath, "\nOne more line.\n");
  await fs.rm(path.join(app.root, "personal/knowledge/review-example.md"));
  assert.equal(await uncommitted(app, "personal"), 4);
  const last = async () =>
    (await app.call("/api/bundles")).body.data.bundles.find((b) => b.name === "personal").git.lastCommit;
  const before = await last();
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await page.getByRole("button", { name: "Commit 4 files…" }).click();
  const dialog = page.getByRole("dialog", { name: "Commit changes in personal" });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "knowledge/another.md Added",
    "knowledge/new-note.md Added",
    "knowledge/restore-laptop.md Modified",
    "knowledge/review-example.md Deleted",
  ]);
  const message = dialog.getByLabel("Message");
  await expect(message).toBeFocused();
  await expect(message).toHaveValue("Update 4 files");
  // Closed without an answer, it records nothing.
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(commitButton(page)).toBeFocused();
  assert.equal((await last()).sha, before.sha, "nothing was committed");
  await commitButton(page).click();
  await message.fill("Tidy the notes");
  await Promise.all([
    answered(page, "/api/bundles/commit"),
    dialog.getByRole("button", { name: "Commit 4 files" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "4 files committed" })).toBeVisible();
  const after = await last();
  assert.notEqual(after.sha, before.sha, "one commit was made");
  assert.equal(after.subject, "Tidy the notes");
  assert.equal(await uncommitted(app, "personal"), 0);
  await expect(commitButton(page)).toHaveCount(0);
  // This repository has no remote, so nothing waits for one.
  await expect(pushButton(page)).toHaveCount(0);
  // The count is read again after any file operation here, and the button is back with it.
  await fs.appendFile(app.documentPath, "\nAnd another.\n");
  await page.getByRole("button", { name: "New folder", exact: true }).click();
  await page.getByRole("dialog", { name: "New folder" }).getByLabel("Name").fill("drafts");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Commit 1 file…" })).toBeVisible();
  // A bundle that is not a Git repository has none.
  await go(page, "/library/files?bundle=shared&path=knowledge");
  await expect(page.locator(".folder-table")).toBeVisible();
  await expect(commitButton(page)).toHaveCount(0);
});

test("Commit names the env and secret files it would put into Git, and lists them first", async (t) => {
  const { app, page } = await session(t, { git: true });
  const put = async (file) => {
    await fs.mkdir(path.dirname(path.join(app.root, "personal", file)), { recursive: true });
    await fs.writeFile(path.join(app.root, "personal", file), "EXAMPLE=synthetic\n");
  };
  await fs.writeFile(path.join(app.root, "personal/knowledge/a-note.md"), "# A note\n");
  await go(page, "/library/files?bundle=personal&path=knowledge");
  const dialog = page.getByRole("dialog", { name: "Commit changes in personal" });
  await commitButton(page).click();
  await expect(dialog.getByRole("listitem")).toHaveCount(1);
  await expect(dialog).not.toContainText("secrets");
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await put("env/review.env");
  await put("secrets/review-token");
  await commitButton(page).click();
  await expect(dialog).toContainText(
    "This commit includes environment files or secrets: env/review.env, secrets/review-token",
  );
  await expect(dialog.getByRole("listitem")).toHaveText([
    "env/review.env Added",
    "secrets/review-token Added",
    "knowledge/a-note.md Added",
  ]);
});

test("Edit from a search result: Close and Save return to it, and the message and the page offer the commit", async (t) => {
  const { app, page } = await session(t, { git: true });
  const editor = documentEditor(page);
  await go(page, "/library/search?q=laptop");
  await page.locator(".library-hit-content").filter({ hasText: "Restore a laptop" }).click();
  await expect(page.getByRole("heading", { name: "Restore a laptop", level: 1 })).toBeVisible();
  const result = page.url();
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await editor.type("Kept for later.");
  await page.getByRole("link", { name: "Close", exact: true }).click();
  await page.getByRole("button", { name: "Leave and keep draft", exact: true }).click();
  await expect(page).toHaveURL(result);
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(editor.body).toContainText("Kept for later.");
  await Promise.all([
    answered(page, "/api/desktop/file/save"),
    page.getByRole("button", { name: "Save changes", exact: true }).click(),
  ]);
  await expect(page).toHaveURL(result);
  await expect(page.locator(".document-body")).toContainText("Kept for later.");
  const heading = page.getByRole("heading", { name: "Restore a laptop", level: 1 });
  await page
    .getByRole("status")
    .filter({ hasText: "Changes saved" })
    .getByRole("button", { name: "Commit…", exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: "Commit changes in personal" });
  await expect(dialog.getByRole("listitem")).toHaveText(["knowledge/restore-laptop.md Modified"]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(heading).toBeFocused();
  // The message goes; Files has the button for as long as something waits.
  await page.getByRole("link", { name: "View in folder", exact: true }).click();
  await commitButton(page).click();
  await expect(dialog.getByLabel("Message")).toBeFocused();
  await page.keyboard.type("Keep it for later");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status").filter({ hasText: "1 file committed" })).toBeVisible();
  await expect(commitButton(page)).toHaveCount(0);
  const { lastCommit } = (await app.call("/api/bundles")).body.data.bundles.find(
    (entry) => entry.name === "personal",
  ).git;
  assert.equal(lastCommit.subject, "Keep it for later", "typing replaced the suggested message");
  // The editor is not left behind in the history.
  await page.goBack();
  await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
  assert.equal(await uncommitted(app, "personal"), 0);
});

test("a folder, a file and an asset that are gone are each said once, with one way on", async (t) => {
  const { app, page } = await session(t);
  const files = (query) => `/library/files?${new URLSearchParams({ bundle: "personal", ...query })}`;
  const gone = page.getByRole("alert");
  await go(page, files({ path: "knowledge/not-there" }));
  await expect(gone).toContainText("This folder no longer exists");
  await expect(page.getByRole("button", { name: "Create asset", exact: true })).toHaveCount(0);
  await expect(gone.getByRole("button")).toHaveText("Open personal");
  await go(page, files({ path: "knowledge", file: "knowledge/not-there.md", open: "1" }));
  await expect(gone).toContainText("This file no longer exists");
  await expect(gone).toHaveCount(1);
  await gone.getByRole("link", { name: "Open knowledge", exact: true }).click();
  await expect(page.locator(".folder-table")).toBeVisible();
  await go(page, `/library/asset?${new URLSearchParams({ ref: "personal//knowledge/not-there", view: "edit" })}`);
  await expect(page.locator(".document-text")).toHaveText(
    /^\s*This asset no longer exists\. It may have been renamed or archived\.\s*Search the library\s*$/,
  );
  assert.ok(await exists(app.documentPath));
});

test("on a phone the rows of the tree and of the folder are as high as a finger needs", async (t) => {
  const { page } = await session(t, {}, { width: 390, height: 844 });
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await expect(page.locator(".folder-table")).toBeVisible();
  const heights = (rows) => rows.evaluateAll((all) => all.map((row) => row.getBoundingClientRect().height));
  const folder = await heights(page.locator(".file-link"));
  await page.getByRole("button", { name: "Folders", exact: true }).click();
  const tree = page.getByRole("treeitem");
  await expect(tree.first()).toBeVisible();
  for (const height of [...folder, ...(await heights(tree))]) assert.ok(height >= 44, `${height}`);
});

/** Git in a repository of the fixture, and a bare one there that stands in for the remote: nothing leaves this computer. */
function withOrigin(app) {
  const personal = path.join(app.root, "personal"),
    bare = path.join(app.root, "origin.git");
  const git = (cwd, ...args) =>
    execFileSync("git", ["-c", "user.name=Test", "-c", "user.email=test@example.test", "-C", cwd, ...args], {
      encoding: "utf8",
    }).trim();
  git(app.root, "init", "--quiet", "--bare", bare);
  git(personal, "remote", "add", "origin", bare);
  const branch = git(personal, "symbolic-ref", "--short", "HEAD");
  return {
    git,
    personal,
    bare,
    branch,
    sent: () => git(bare, "rev-parse", branch) === git(personal, "rev-parse", "HEAD"),
  };
}
/** A commit that akm makes and leaves here, as accepting and archiving do. */
async function commitHere(app, name) {
  await fs.writeFile(path.join(app.root, "personal/knowledge", name), `# ${name}\n`);
  const { body } = await app.call("/api/bundles/commit", { bundle: "personal", push: false });
  assert.equal(body.data.committed, true);
}

test("a commit whose push failed says so plainly with akm's whole answer, and Try again sends it", async (t) => {
  const { app, page } = await session(t, { git: true });
  const { git, personal, bare, branch, sent } = withOrigin(app);
  git(personal, "push", "--quiet", "origin", branch);
  await fs.rename(bare, `${bare}.away`);
  await fs.writeFile(path.join(app.root, "personal/knowledge/new-note.md"), "# New note\n");
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await commitButton(page).click();
  const dialog = page.getByRole("dialog", { name: "Commit changes in personal" });
  await expect(dialog).toContainText(`The commit is also pushed to origin/${branch}.`);
  await expect(dialog.getByLabel("Message")).toHaveValue("Add knowledge/new-note.md");
  await dialog.getByRole("button", { name: "Commit 1 file" }).click();
  const failed = page.getByRole("dialog", { name: "Committed, not pushed" });
  await expect(failed.getByRole("alert")).toHaveText("origin could not be reached.");
  await expect(failed.locator("pre")).toContainText("could not fetch origin");
  await expect(failed.locator("pre")).toContainText(bare);
  // Closed, the commit still waits where the Commit button was. Asked for again, the answer is the same one.
  await failed.getByRole("button", { name: "Close" }).click();
  await expect(failed).toHaveCount(0);
  await expect(commitButton(page)).toHaveCount(0);
  await pushButton(page).click();
  await expect(failed.getByRole("alert")).toHaveText("origin could not be reached.");
  await page.keyboard.press("Escape");
  await expect(pushButton(page)).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(failed).toBeVisible();
  await fs.rename(`${bare}.away`, bare);
  assert.equal(sent(), false);
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(page.getByRole("status").filter({ hasText: "Pushed to origin" })).toBeVisible();
  await expect(failed).toHaveCount(0);
  await expect(pushButton(page)).toHaveCount(0);
  assert.equal(sent(), true, "origin has the commit");
});

test("a commit that was left here is counted in Files, in the list of bundles and on the bundle's page, and one press sends it", async (t) => {
  const { app, page } = await session(t, { git: true });
  const { git, personal, bare, branch, sent } = withOrigin(app);
  // A branch that origin has never seen waits as a whole.
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await page.getByRole("button", { name: `Push branch ${branch}` }).click();
  await expect(page.getByRole("status").filter({ hasText: "Pushed to origin" })).toBeVisible();
  await expect(pushButton(page)).toHaveCount(0);
  assert.equal(sent(), true);

  await commitHere(app, "first.md");
  await go(page, "/settings/bundles");
  const row = page.getByRole("row").filter({ has: page.getByRole("link", { name: "personal", exact: true }) });
  await expect(row).toContainText("1 commit to push");
  await row.getByRole("link", { name: "personal", exact: true }).click();
  const waiting = page.locator("dt", { hasText: "To push" }).locator("+ dd");
  await expect(waiting).toContainText("1 commit");
  await waiting.getByRole("link", { name: "Open in Files" }).click();
  await expect(page.getByRole("button", { name: "Push 1 commit" })).toBeVisible();
  await go(page, "/library/files?bundle=personal&path=knowledge");

  // Someone else pushed in the meantime: the page says so, and Try again merges as akm does before its own push.
  const other = path.join(app.root, "other");
  git(app.root, "clone", "--quiet", "--branch", branch, bare, other);
  await fs.writeFile(path.join(other, "knowledge/theirs.md"), "# Theirs\n");
  git(other, "add", ".");
  git(other, "commit", "--quiet", "-m", "Theirs");
  git(other, "push", "--quiet", "origin", branch);
  await pushButton(page).click();
  const failed = page.getByRole("dialog", { name: "Committed, not pushed" });
  const theirs = page.getByRole("tree", { name: "Bundle files" }).getByRole("treeitem", { name: "theirs.md" });
  await expect(failed.getByRole("alert")).toHaveText(
    "origin has newer commits. Try again gets them first, then pushes.",
  );
  await failed.getByRole("button", { name: "Try again" }).click();
  await expect(failed).toHaveCount(0, { timeout: 30000 });
  await expect(pushButton(page)).toHaveCount(0);
  assert.equal(sent(), true);
  await expect(theirs).toBeVisible();
  assert.equal(await exists(path.join(personal, "knowledge/first.md")), true);

  await go(page, "/settings/bundles");
  await expect(row).toContainText("Nothing");
});

test("when akm could not list the changes the count is unknown, never zero, and Commit is off with the reason", async (t) => {
  const { app, page } = await session(t, { git: true });
  const unknown = (pattern, change) =>
    page.route(pattern, async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      change(body.data);
      await route.fulfill({ response, json: body });
    });
  await unknown("**/api/bundles/status?*", (data) => Object.assign(data, { uncommitted: null, uncommittedFiles: [] }));
  await page.goto(`${app.origin}/library/files?bundle=personal&path=knowledge`);
  await expect(commitButton(page)).toHaveAttribute("aria-disabled", "true");
  await expect(commitButton(page)).toHaveAccessibleDescription("akm could not list the files to commit.");
  await expect(page.locator(".files-location")).not.toContainText("0 files");
});

test("in env/ and secrets/ Create asset starts with what akm says the folder takes and goes on in the protected editor with the name", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      for (const folder of ["env", "secrets"]) await fs.mkdir(path.join(fixture.root, "personal", folder));
    },
  });
  for (const [folder, kind] of [
    ["env", "env"],
    ["secrets", "secret"],
  ]) {
    const verdict = (await folderOf(app, folder)).newFile;
    assert.deepEqual([verdict.type, verdict.through], [kind, "protected-editor"]);
    const dialog = await createIn(page, "personal", folder);
    await expect(dialog.getByLabel("Type")).toHaveValue(kind);
    await dialog.getByLabel("Name").fill("service");
    await dialog.getByRole("button", { name: "Continue" }).click();
    await expect(page).toHaveURL(new RegExp(`new-sensitive\\?kind=${kind}`));
    await expect(page.locator(".sensitive-editor form")).toBeVisible();
    await expect(page.getByLabel("File name")).toHaveValue("service");
    assert.deepEqual(
      await fs.readdir(path.join(app.root, "personal", folder)),
      [],
      "nothing is made before it is saved",
    );
  }
});

test("Settings counts a bundle's uncommitted files as the Files header does, from akm's one number", async (t) => {
  const { app, page } = await session(t, { git: true });
  await fs.writeFile(path.join(app.root, "personal/knowledge/one.md"), "# One\n");
  await fs.writeFile(path.join(app.root, "personal/knowledge/two.md"), "# Two\n");
  assert.equal(await uncommitted(app, "personal"), 2);
  await go(page, "/settings/bundles");
  // The count is in the bundle's row of the list, and on its own page beside the link to the files.
  await expect(page.getByRole("row", { name: /^personal/ }).getByRole("cell", { name: "2 files" })).toBeVisible();
  await page.getByRole("link", { name: "personal", exact: true }).click();
  await expect(page.getByRole("definition").filter({ hasText: "2 files" })).toBeVisible();
});

test("Create asset, for a search with no results, makes a knowledge file in akm's write target through the same create as New, and opens the editor", async (t) => {
  const { app, page } = await session(t);
  await go(page, "/library/search?q=zzqqxx+nothing+matches");
  await page.getByRole("button", { name: "Create asset" }).click();
  const form = page.getByRole("dialog", { name: "Create asset" });
  await expect(form.getByRole("textbox", { name: "Name" })).toHaveValue("zzqqxx-nothing-matches");
  await form.getByRole("button", { name: "Create asset" }).click();
  await expect(page.getByRole("button", { name: "Save changes" })).toBeVisible();
  const writeTarget = (await app.call("/api/bundles")).body.data.writeTarget.name;
  const place = (await folderOf(app, "knowledge", writeTarget)).entries.find(
    (entry) => entry.name === "zzqqxx-nothing-matches.md",
  );
  assert.ok(place, "the file is in the knowledge folder of the write target");
  // The file has a file name; the title is what the person searched for.
  await expect(documentEditor(page).body).toContainText("zzqqxx nothing matches");
  assert.equal(place.assets[0].type, "knowledge");
});

test("the editor has one status and leaves committing to the folder", async (t) => {
  const { app, page } = await session(t, { git: true });
  await fs.writeFile(path.join(app.root, "personal/knowledge/loose.md"), "# Loose\n");
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await expect(commitButton(page)).toBeVisible();
  await go(
    page,
    `/library/files?${new URLSearchParams({ bundle: "personal", path: "knowledge", file: "knowledge/restore-laptop.md", ref: app.refs.document, open: "1", view: "edit" })}`,
  );
  await expect(page.locator(".markdown-editor")).toBeVisible();
  await expect(commitButton(page)).toHaveCount(0);
  await expect(page.locator(".document-head")).toHaveText(/^\s*restore-laptop\s*Knowledge in personal\s*$/);
  await expect(page.locator(".editor-bar")).toHaveText(/^\s*Write\s*Markdown\s*Cancel\s*Save changes\s*$/);
});

test("an address that names only the asset opens its draft, and does not ask about leaving it", async (t) => {
  const { app, page } = await session(t);
  const address = `/library/asset?${new URLSearchParams({ ref: app.refs.document, view: "edit" })}`;
  const editor = documentEditor(page);
  await go(page, address);
  await expect(editor.body).toBeVisible();
  await editor.type("Kept draft");
  await page.evaluate((to) => window.location.assign(to), address);
  await expect(editor.body).toContainText("Kept draft");
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a skill copies as its folder, from its page and from the tree, and the dialog says so first", async (t) => {
  const { app, page } = await session(t);
  const target = (name) => path.join(app.root, "shared", name);
  const arrived = async (folder) => {
    for (const file of ["SKILL.md", "references/checklist.md", "scripts/check.sh"])
      assert.ok(await exists(path.join(target(folder), file)), `${folder}/${file}`);
    assert.match(
      await fs.readFile(path.join(target(folder), "SKILL.md"), "utf8"),
      /personal\/\/skills\/backup-check/,
      "sources on the manifest",
    );
  };
  // From its page: the dialog names the folder and offers the folder's name.
  await go(
    page,
    opened(app.refs.skill, "skills/backup-check", "SKILL.md").replace(
      /&ref=[^&]*/,
      `&ref=${encodeURIComponent(app.refs.skill)}`,
    ),
  );
  await page.getByRole("button", { name: "Copy to…", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "Copy SKILL.md" });
  await expect(dialog).toContainText("copies the whole folder skills/backup-check");
  await expect(dialog.getByRole("textbox", { name: "Name of the copy" })).toHaveValue("backup-check");
  await dialog.getByRole("treeitem", { name: "shared", exact: true }).click();
  await Promise.all([
    answered(page, "/api/desktop/files/copy"),
    dialog.getByRole("button", { name: "Copy here", exact: true }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await arrived("backup-check");
  // From the tree, under another name; the same copy twice is refused.
  await go(page, "/library/files?bundle=personal&path=skills/backup-check");
  await page.getByRole("button", { name: "Actions for SKILL.md", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Copy to…/ }).click();
  const again = page.getByRole("dialog", { name: "Copy SKILL.md" });
  await expect(again).toContainText("copies the whole folder");
  await again.getByRole("treeitem", { name: "shared", exact: true }).click();
  await again.getByRole("textbox", { name: "Name of the copy" }).fill("backup-check-b");
  await Promise.all([
    answered(page, "/api/desktop/files/copy"),
    again.getByRole("button", { name: "Copy here", exact: true }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Copied" })).toBeVisible();
  await arrived("backup-check-b");
  await page.getByRole("button", { name: "Actions for SKILL.md", exact: true }).click();
  await page.getByRole("menuitem", { name: /^Copy to…/ }).click();
  const third = page.getByRole("dialog", { name: "Copy SKILL.md" });
  await third.getByRole("treeitem", { name: "shared", exact: true }).click();
  await Promise.all([
    answered(page, "/api/desktop/files/copy"),
    third.getByRole("button", { name: "Copy here", exact: true }).click(),
  ]);
  await expect(third.getByRole("alert")).toBeVisible();
});

test("the tree is as it was left when the person comes back to Files", async (t) => {
  const { page } = await session(t, { assetCount: 60 }, { width: 1280, height: 600 });
  await go(page, "/library/files?bundle=personal&path=knowledge");
  const tree = page.getByRole("tree", { name: "Bundle files" });
  const pane = page.locator(".tree-scroll");
  await tree.getByRole("treeitem", { name: "skills" }).locator("[data-expander]").click();
  await expect(tree.getByRole("treeitem", { name: "backup-check" })).toBeAttached();
  await pane.evaluate((element) => (element.scrollTop = 300));
  await go(page, "/library/search");
  await expect(page.getByRole("region", { name: "Search results" })).toBeVisible();
  // Nothing is answered: the tree is what the window kept of it.
  await page.route("**/api/bundles/files?*", () => {});
  await go(page, "/library/files?bundle=personal&path=knowledge");
  await expect(tree.getByRole("treeitem", { name: "backup-check" })).toBeAttached();
  await expect.poll(() => pane.evaluate((element) => element.scrollTop)).toBe(300);
});
