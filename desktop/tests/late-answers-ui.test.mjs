// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

// The Library when akm's answers come late, or are other than the last ones: a page opens after 150 ms with what it
// has, and what comes after that must still reach it.
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { after, before, test } from "node:test";
import { chromium, expect } from "@playwright/test";
import { answered, documentEditor, go, launchFixture } from "./support.mjs";

let app, browser;
before(async () => {
  app = await launchFixture({ git: true });
  browser = await chromium.launch();
});
after(async () => {
  await browser?.close();
  await app?.stop();
});

async function window(t) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 860 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(async () => {
    await page.close();
    assert.deepEqual(errors, [], "no browser runtime errors");
  });
  await page.goto(app.url);
  await expect(page.locator(".home, main h1").first()).toBeVisible();
  return page;
}
/** Answers to `pathname` wait until `release` is called: a disk that sleeps, a large bundle. */
async function hold(page, pathname) {
  let release;
  const released = new Promise((resolve) => (release = resolve));
  await page.route(
    (url) => url.pathname === `/api${pathname}`,
    async (route) => {
      await released;
      await route.continue().catch(() => {});
    },
  );
  return release;
}
const slow = (page, pathname, ms) =>
  page.route(
    (url) => url.pathname === `/api${pathname}`,
    async (route) => {
      await new Promise((resolve) => setTimeout(resolve, ms));
      await route.continue().catch(() => {});
    },
  );
const server = (route) => app.origin + route;
const inBundle = (file) => path.join(app.root, "personal", file);
async function write(file, content) {
  await fs.mkdir(path.dirname(inBundle(file)), { recursive: true });
  await fs.writeFile(inBundle(file), content);
}
/** The window is opened again, and `pathname` was read for it. */
async function back(page, pathname) {
  await Promise.all([
    page.waitForResponse((response) => new URL(response.url()).pathname === `/api${pathname}`),
    page.evaluate(() => window.dispatchEvent(new Event("focus"))),
  ]);
  await page.waitForLoadState("networkidle");
}
const files = (query) => `/library/files?${new URLSearchParams({ bundle: "personal", ...query })}`;
const document = (page) => page.getByRole("region", { name: "Asset workspace" });
const tree = (page) => page.getByRole("tree", { name: "Bundle files" });
const node = (page, name) => tree(page).getByRole("treeitem", { name, exact: true });
/** Every text the document's pane has shown, however shortly. */
const watched = (page) =>
  page.evaluateHandle(() => {
    const seen = new Set();
    const look = () => seen.add(document.querySelector(".files-content")?.textContent ?? "");
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true });
    return { get: () => [...seen].join("\n") };
  });

test("a file that was made after its folder was read opens, whatever the folder says", async (t) => {
  const page = await window(t);
  await go(page, files({ path: "knowledge" }));
  await expect(page.locator(".folder-table")).toBeVisible();
  await write("knowledge/outside.txt", "Written by another program.\n");
  await write("env/outside.env", "TOKEN=synthetic\n");
  await hold(page, "/bundles/files");
  await go(page, files({ path: "knowledge", file: "knowledge/outside.txt", open: "1" }));
  await expect(document(page)).toContainText("Written by another program.");
  await go(page, files({ path: "env", file: "env/outside.env", open: "1" }));
  await expect(document(page).getByRole("region", { name: "Protected file" })).toContainText("outside.env");
  await expect(document(page)).not.toContainText("synthetic");
});

test("a file whose answer is late is on its way, not gone", async (t) => {
  await write("knowledge/slow.txt", "Slow words.\n");
  const page = await window(t);
  const release = await hold(page, "/desktop/document");
  await go(page, files({ path: "knowledge", file: "knowledge/slow.txt", open: "1" }));
  await expect(document(page).getByText("Opening the file…")).toBeAttached();
  release();
  await expect(document(page)).toContainText("Slow words.");
});

test("a rename of the open file never says that it is gone", async (t) => {
  await write("knowledge/before.txt", "The same words.\n");
  const page = await window(t);
  await go(page, files({ path: "knowledge", file: "knowledge/before.txt", open: "1" }));
  await expect(document(page)).toContainText("The same words.");
  const shown = await watched(page);
  await slow(page, "/bundles/files", 400);
  await slow(page, "/desktop/document", 100);
  await node(page, "before.txt").focus();
  await page.keyboard.press("F2");
  await page.getByRole("textbox", { name: "New name for before.txt" }).fill("after.txt");
  await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
  await expect(page).toHaveURL(/after\.txt/);
  await expect(node(page, "after.txt")).toBeVisible();
  await expect(document(page)).toContainText("The same words.");
  assert.doesNotMatch(await shown.evaluate((seen) => seen.get()), /no longer exists/);
});

for (const [kind, file, address] of [
  [
    "an asset",
    "knowledge/kept-asset.md",
    files({ path: "knowledge", file: "knowledge/kept-asset.md", ref: "personal//knowledge/kept-asset", open: "1" }),
  ],
  ["a file", "knowledge/kept-file.txt", files({ path: "knowledge", file: "knowledge/kept-file.txt", open: "1" })],
]) {
  const text = "---\ntitle: Kept\n---\n# Kept\n\nThe first text.\n";
  /** The page of the file, and Edit pressed while the read that Edit makes waits. */
  async function editing(t) {
    const page = await window(t);
    // Desktop's own save indexes it.
    await write(file, "");
    const place = { bundle: "personal", file };
    const { revision } = (await app.call(`/api/desktop/file?${new URLSearchParams(place)}`)).body.data;
    await app.call("/api/desktop/file/save", { ...place, revision, content: text });
    await go(page, address);
    await expect(document(page)).toContainText("The first text.");
    await page.waitForLoadState("networkidle");
    const release = await hold(page, "/desktop/document");
    await page.getByRole("link", { name: "Edit", exact: true }).click();
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toBeVisible();
    const editor = documentEditor(page);
    const box = kind === "an asset" ? editor.body : page.getByRole("textbox", { name: "Text", exact: true });
    await expect(box).toBeVisible();
    const type = async (words) => {
      if (kind === "an asset") return editor.type(words);
      await box.press("Control+End");
      await box.pressSequentially(words);
    };
    const typed = () => (kind === "an asset" ? editor.text() : box.inputValue());
    return { page, box, release, type, typed };
  }

  test(`${kind} that is gone while a person writes in it stays open with what they wrote`, async (t) => {
    const { page, box, release, type, typed } = await editing(t);
    await type("Words nobody else has.");
    const before = await box.elementHandle();
    await fs.rm(inBundle(file));
    release();
    await expect(page.getByRole("alert")).toContainText("could not be read again. Your text is still here.");
    assert.ok(await before.evaluate((element) => element.isConnected), "the editor is the same one");
    assert.match(await typed(), /Words nobody else has\./);
    // The file came back, and the text can be saved.
    await write(file, text);
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    assert.match(await fs.readFile(inBundle(file), "utf8"), /Words nobody else has\./);
  });

  test(`${kind} that changed before Edit was pressed is edited as it is now, and saved with two requests`, async (t) => {
    const { page, box, release, type } = await editing(t);
    await write(file, text.replace("first", "second"));
    release();
    if (kind === "an asset") await expect(box).toContainText("The second text.");
    else await expect(box).toHaveValue(/The second text\./);
    await type("Then mine.");
    await expect(page.getByRole("region", { name: "Newer version" })).toHaveCount(0);
    const asked = [];
    page.on("request", (request) => {
      const { pathname } = new URL(request.url());
      if (/desktop\/(document|file)/.test(pathname)) asked.push(pathname.replace("/api/desktop/", ""));
    });
    await Promise.all([
      answered(page, "/api/desktop/file/save"),
      page.getByRole("button", { name: "Save changes", exact: true }).click(),
    ]);
    await expect(page.getByRole("button", { name: "Save changes", exact: true })).toHaveCount(0);
    await expect(document(page)).toContainText("Then mine.");
    await page.waitForLoadState("networkidle");
    assert.deepEqual(asked, ["file/save", "document"]);
    assert.match(await fs.readFile(inBundle(file), "utf8"), /The second text\.[\s\S]*Then mine\./);
  });

  test(`${kind} that changed while a person wrote keeps both texts`, async (t) => {
    const { page, release, type, typed } = await editing(t);
    await type("Then mine.");
    await write(file, text.replace("first", "second"));
    release();
    await expect(page.getByRole("region", { name: "Newer version" })).toBeVisible();
    assert.match(await typed(), /The first text\.[\s\S]*Then mine\./);
  });
}

test("Commit is there when the list of bundles was late", async (t) => {
  await write("knowledge/to-commit.md", "# To commit\n");
  const page = await window(t);
  await slow(page, "/bundles", 500);
  await page.goto(server(files({ path: "knowledge" })));
  await expect(page.getByRole("button", { name: /^Commit \d+ files?…$/ })).toBeVisible();
});

test("Files draws the shell while the list of bundles is on its way, and opens its first bundle when it is there", async (t) => {
  const page = await window(t);
  const release = await hold(page, "/bundles");
  for (const address of [
    files({ path: "knowledge" }),
    "/library/new-sensitive?bundle=personal&kind=env",
    "/library/files",
  ]) {
    await page.goto(server(address));
    await expect(page.getByRole("navigation", { name: "Primary navigation" }), address).toBeVisible();
  }
  release();
  await expect(page).toHaveURL(/bundle=personal/);
  await expect(page.locator(".folder-table")).toBeVisible();
});

test("Files opens its first bundle once a list of bundles that failed is there", async (t) => {
  const page = await window(t);
  await page.route(
    (url) => url.pathname === "/api/bundles",
    (route) => route.fulfill({ status: 500, json: { ok: false, error: "Synthetic failure" } }),
  );
  await page.goto(server("/library/files"));
  const again = page.getByRole("button", { name: "Try again" });
  await expect(again).toBeVisible();
  await page.unrouteAll();
  await again.click();
  await expect(page.locator(".folder-table")).toBeVisible();
  await expect(page).toHaveURL(/bundle=personal/);
});

test("an address that names only the asset waits for its file, however long that takes", async (t) => {
  const page = await window(t);
  await slow(page, "/desktop/document", 500);
  await go(page, `/library/files?${new URLSearchParams({ ref: app.refs.memory, open: "1" })}`);
  await expect(page).toHaveURL(/file=memories%2Fbackup-preference\.md/);
  await expect(node(page, "backup-preference.md")).toHaveAttribute("aria-selected", "true");
});

test("hidden files are listed exactly while the box is ticked, whatever is on its way", async (t) => {
  await write("knowledge/.hidden-note.md", "# Hidden\n");
  const page = await window(t);
  await go(page, files({ path: "knowledge" }));
  await expect(node(page, "restore-laptop.md")).toBeVisible();
  await slow(page, "/bundles/files", 300);
  const box = page.getByRole("checkbox", { name: "Show hidden files" });
  await box.check();
  await expect(node(page, ".hidden-note.md")).toBeVisible();
  await box.uncheck();
  await expect(node(page, ".hidden-note.md")).toHaveCount(0);
  await page.waitForTimeout(700);
  await expect(node(page, ".hidden-note.md")).toHaveCount(0);
  await expect(page.locator(".folder-table")).not.toContainText(".hidden-note.md");
  await box.check();
  await box.uncheck();
  await page.waitForTimeout(700);
  await expect(node(page, ".hidden-note.md")).toHaveCount(0);
});

test("a folder that is renamed and renamed back has its files again", async (t) => {
  await write("archive/inside.md", "# Inside\n");
  const page = await window(t);
  await go(page, files({ path: "" }));
  const rename = async (from, to) => {
    await node(page, from).focus();
    await page.keyboard.press("F2");
    await page.getByRole("textbox", { name: `New name for ${from}` }).fill(to);
    await Promise.all([answered(page, "/api/desktop/files/move"), page.keyboard.press("Enter")]);
    await expect(node(page, to)).toBeVisible();
    await expect(node(page, from)).toHaveCount(0);
    await page.waitForLoadState("networkidle");
  };
  await node(page, "archive").locator("[data-expander]").click();
  await expect(node(page, "inside.md")).toBeVisible();
  await rename("archive", "elsewhere");
  await rename("elsewhere", "archive");
  if ((await node(page, "archive").getAttribute("aria-expanded")) === "false")
    await node(page, "archive").locator("[data-expander]").click();
  await expect(node(page, "inside.md")).toBeVisible();
});

test("a search that finds the same gives the same answer", async () => {
  const search = async () => (await app.call("/api/search?q=backup")).body.data;
  assert.deepEqual(await search(), await search());
});

test("a page and an editor stay as they are when the window is opened again, and have what changed meanwhile", async (t) => {
  const page = await window(t);
  await go(page, files({ path: "" }));
  await node(page, "knowledge").locator("[data-expander]").click();
  await expect(node(page, "restore-laptop.md")).toBeVisible();
  const filter = page.getByRole("searchbox", { name: "Filter this folder" });
  await filter.fill("kn");
  await write("knowledge/while-away.md", "# While away\n");
  await back(page, "/bundles/files");
  await expect(node(page, "while-away.md")).toBeVisible();
  await expect(filter).toHaveValue("kn");

  const file = "knowledge/restore-laptop.md";
  await go(page, `${files({ path: "knowledge", file, ref: app.refs.document, open: "1" })}&view=edit`);
  const editor = documentEditor(page);
  await expect(editor.body).toBeVisible();
  await page.waitForLoadState("networkidle");
  const body = await editor.body.elementHandle();
  await fs.appendFile(app.documentPath, "\nAdded elsewhere.\n");
  await back(page, "/desktop/document");
  await expect(editor.body).toContainText("Added elsewhere.");
  await editor.type("My words.");
  await back(page, "/desktop/document");
  await expect(editor.body).toContainText("My words.");
  assert.ok(await body.evaluate((element) => element.isConnected), "the editor is the same one");
});

test("what is typed into a protected file, which is kept nowhere else, outlasts the file", async (t) => {
  await write("env/away.env", "TOKEN=synthetic\n");
  const page = await window(t);
  await go(page, files({ path: "env", file: "env/away.env", open: "1" }));
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const secret = page.getByRole("textbox", { name: "File contents" });
  await secret.fill("TOKEN=changed");
  await fs.rm(inBundle("env/away.env"));
  await back(page, "/desktop/document");
  await expect(secret).toHaveValue("TOKEN=changed");
  await expect(page.getByText("This file could not be read again. Your text is still here.")).toBeVisible();
});

test("a protected file that nobody edits is gone when it is gone", async (t) => {
  const page = await window(t);
  await write("env/read.env", "TOKEN=synthetic\n");
  const place = { path: "env", file: "env/read.env", open: "1" };
  await go(page, files(place));
  await expect(page.getByRole("button", { name: "Show", exact: true })).toBeVisible();
  await fs.rm(inBundle("env/read.env"));
  await back(page, "/desktop/document");
  await expect(page.getByRole("button", { name: "Show", exact: true })).toHaveCount(0);
  await expect(document(page)).toContainText("no longer");
});
