// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { after } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, answered, documentEditor, go, launchFixture } from "./support.mjs";

export const lesson =
  "---\ndescription: Restore in order\nwhen_to_use: Before restoring a laptop\ntags: [backup, restore]\ncustom_key: kept as written\nupdated: 2026-11-01\n---\n# Restore order\n\nRestore the disk first.\n";
export const task = "version: 4\nname: nightly\nrun: echo nightly\n";
export const script = '#!/bin/sh\nprintf "hello from the script\\n"\n';

/** A library with a lesson, a workflow, a script and a task of its own, and a claude bundle. */
export async function kinds(fixture) {
  const put = async (relative, content) => {
    await fs.mkdir(path.dirname(path.join(fixture.root, relative)), { recursive: true });
    await fs.writeFile(path.join(fixture.root, relative), content);
  };
  await put("personal/lessons/restore-order.md", lesson);
  await put("personal/scripts/hello.sh", script);
  await put("personal/tasks/nightly.yml", task);
  const config = path.join(fixture.root, "config/config.json");
  const json = JSON.parse(await fs.readFile(config, "utf8"));
  json.bundles.claude = {
    path: path.join(fixture.root, "claude"),
    writable: true,
    adapter: "claude",
  };
  await fs.writeFile(config, JSON.stringify(json));
  await put("claude/commands/review.md", "---\ndescription: Review a change\n---\n# Review\n\nLook at the diff.\n");
  akm(fixture, ["workflow", "create", "release-check"]);
  akm(fixture, ["index", "--full"]);
}

async function session(t, options = {}, viewport = { width: 1280, height: 860 }) {
  const app = await launchFixture({ configureFixture: kinds, ...options });
  t.after(() => app.stop());
  return browse(t, app, viewport);
}
// The tests that only read share one workspace; each starts its own browser.
let shared;
after(async () => (await shared?.catch(() => null))?.stop());
function readingSession(t) {
  shared ??= launchFixture({ configureFixture: kinds });
  return shared.then((app) => browse(t, app));
}
async function browse(t, app, viewport = { width: 1280, height: 860 }) {
  const browser = await chromium.launch({ headless: true });
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport });
  await page.goto(app.url);
  return { app, page };
}
const open = (page, bundle, folder, name, ref) =>
  go(
    page,
    `/library/files?${new URLSearchParams({ bundle, path: folder, file: `${folder}/${name}`, ref, open: "1" })}`,
  );

test("every kind shows its description, tags and date in the header, the other keys under it, and Source is the whole file", async (t) => {
  const { app, page } = await readingSession(t);
  await open(page, "personal", "lessons", "restore-order.md", "personal//lessons/restore-order");
  const properties = page.getByRole("region", { name: "Properties" });
  const header = page.locator(".files-inspector .page-header");
  await expect(header).toContainText("Restore in order");
  await expect(header).toContainText("Tags: backup, restore");
  await expect(header).toContainText("Updated ");
  await expect(properties).toContainText("kept as written");
  assert.deepEqual(
    (await properties.locator("dt").allTextContents()).sort(),
    ["Custom key", "When to use"],
    "what the header says is not said again",
  );
  await page.getByRole("link", { name: "Source", exact: true }).click();
  const source = page.getByRole("group", { name: "Source" });
  assert.equal((await source.innerText()).trim(), lesson.trim(), "the source is the whole file, frontmatter included");
  // A workflow reads with its steps.
  const workflow = (await app.call("/api/search?q=release&type=workflow&belief=all")).body.data.hits[0].ref;
  await open(page, "personal", "workflows", "release-check.md", workflow);
  await expect(page.getByRole("region", { name: "Properties" })).toContainText("first-step");
  await expect(page.locator(".document-body")).toContainText("first-step");
});

test("a script reads as code and a task as YAML with its lines", async (t) => {
  const { page } = await readingSession(t);
  await open(page, "personal", "scripts", "hello.sh", "personal//scripts/hello.sh");
  await expect(page.locator(".document-body pre")).toContainText("hello from the script");
  await expect(page.getByText("This asset has no body.")).toHaveCount(0);
  await open(page, "personal", "tasks", "nightly.yml", "personal//tasks/nightly");
  await expect(page.locator(".document-body pre")).toContainText("run: echo nightly");
  const text = await page.locator(".document-body pre").innerText();
  assert.equal(text, task, "the YAML keeps its line breaks");
});

test("another adapter's bundle shows its properties, and a frontmatter that does not parse says why", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await kinds(fixture);
      await fs.writeFile(
        path.join(fixture.root, "personal/lessons/broken.md"),
        "---\ndescription: Broken\nwhen_to_use: [unclosed\n---\n# Broken\n",
      );
    },
  });
  const read = async (bundle, file, content) =>
    await app.call("/api/documents/frontmatter", { bundle, path: file, content });
  await open(page, "claude", "commands", "review.md", "claude//commands/review");
  // Another adapter's bundle reads the same: akm reads the frontmatter and the page is Markdown.
  await expect(page.locator(".files-inspector .page-header")).toContainText("Review a change");
  await expect(page.locator(".document-body")).toContainText("Look at the diff.");
  await go(
    page,
    `/library/files?${new URLSearchParams({ bundle: "personal", path: "lessons", file: "lessons/broken.md", open: "1" })}`,
  );
  const broken = (
    await read(
      "personal",
      "lessons/broken.md",
      await fs.readFile(path.join(app.root, "personal/lessons/broken.md"), "utf8"),
    )
  ).body.data.error;
  assert.ok(broken.reason);
  // Said once: why search does not find the file is the same reason.
  const why = page.locator(".files-inspector .notice");
  await expect(why).toHaveCount(1);
  await expect(why).toContainText("akm could not read this file as an asset");
  await expect(why).toContainText(broken.reason);
  await expect(why).toContainText(`line ${broken.line}`);
});

const edit = (page, ref, bundle, folder, name) =>
  go(
    page,
    `/library/edit?${new URLSearchParams({
      ref,
      returnTo: `/library/files?${new URLSearchParams({ bundle, path: folder, file: `${folder}/${name}`, ref, open: "1" })}`,
    })}`,
  );
const lessonPath = (app) => path.join(app.root, "personal/lessons/restore-order.md");

const lessonEditor = async (page) => {
  await edit(page, "personal//lessons/restore-order", "personal", "lessons", "restore-order.md");
  const editor = documentEditor(page);
  await expect(editor.body).toBeVisible();
  return editor;
};
const saveButton = (page) => page.getByRole("button", { name: "Save changes", exact: true });
const save = (page) => Promise.all([answered(page, "/api/desktop/file/save"), saveButton(page).click()]);
const savedToast = (page) => expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();

test("the properties are one line above the document; it opens to the fields in use, by their plain names, and every other one is offered", async (t) => {
  const { page } = await session(t);
  const editor = await lessonEditor(page);
  const line = page.getByRole("button", { name: "Properties, 4 set", exact: true });
  await expect(line).toHaveAttribute("aria-expanded", "false");
  await expect(page.getByRole("group", { name: "Properties", exact: true })).toHaveCount(0);
  const document = await editor.body.boundingBox();
  assert.ok(document.y < 430, `the document starts in the upper half of the window (${document.y})`);
  await expect(editor.body).toContainText("Restore the disk first.");
  await expect(editor.body).not.toContainText("description:");
  const form = await editor.fields();
  // The date akm writes itself is not asked for.
  assert.deepEqual(await form.locator("label").allTextContents(), ["Description", "Tags", "When to use", "custom_key"]);
  await expect(form.getByLabel("Description")).toHaveValue("Restore in order");
  await expect(form.getByLabel("Tags", { exact: true })).toHaveValue("backup, restore");
  await form.getByRole("button", { name: "Add property" }).click();
  const offered = form.getByRole("group", { name: "Property to add" });
  assert.deepEqual(await offered.getByRole("button").allTextContents(), [
    "Project",
    "Other names",
    "Extra search words",
    "Related assets",
    "Replaced by",
    "Contradicted by",
    "Status",
    "Add",
  ]);
  await page.keyboard.press("Escape");
  await expect(offered).toHaveCount(0);
  await expect(form.getByRole("button", { name: "Add property" })).toBeFocused();
  // A field that is empty says what it is for; one akm requires is counted as missing and cannot be taken away.
  await form.getByLabel("Description").fill("");
  await expect(page.getByRole("button", { name: "Properties, 3 set, 1 missing", exact: true })).toBeVisible();
  await expect(form.getByLabel("Description")).toBeFocused();
  await expect(form.getByLabel("Description")).toHaveAccessibleDescription(
    "Required. What the asset is, in one sentence.",
  );
  await expect(form.getByRole("button", { name: "Remove Description" })).toHaveCount(0);
});

test("properties are changed, added and removed through akm; unknown keys and the body stay as written", async (t) => {
  const { app, page } = await session(t);
  const editor = await lessonEditor(page);
  const form = await editor.fields();
  await form.getByLabel("Description").fill("Restore a laptop in order");
  const add = async (choose, label, value) => {
    await form.getByRole("button", { name: "Add property" }).click();
    await choose(form.getByRole("group", { name: "Property to add" }));
    await expect(form.getByLabel(label, { exact: true })).toBeFocused();
    await page.keyboard.type(value);
  };
  await add(
    (all) => all.getByRole("button", { name: "Extra search words" }).click(),
    "Extra search words",
    "disk, order",
  );
  await add(
    async (all) => {
      await all.getByLabel("Name of another property").fill("owner");
      await page.keyboard.press("Enter");
    },
    "owner",
    "ops",
  );
  await form.getByRole("button", { name: "Remove custom_key" }).click();
  await expect(form.getByLabel("custom_key")).toHaveCount(0);
  await save(page);
  await savedToast(page);
  assert.equal(
    await fs.readFile(lessonPath(app), "utf8"),
    "---\ndescription: Restore a laptop in order\nwhen_to_use: Before restoring a laptop\ntags: [backup, restore]\nupdated: 2026-11-01\nsearchHints:\n  - disk\n  - order\nowner: ops\n---\n# Restore order\n\nRestore the disk first.\n",
  );
});

test("a property is unsaved from its first keystroke, and Ctrl+S from inside the field saves the last one", async (t) => {
  const { app, page } = await session(t);
  const editor = await lessonEditor(page);
  const description = (await editor.fields()).getByLabel("Description");
  await expect(saveButton(page)).toBeDisabled();
  await description.focus();
  await page.keyboard.press("End");
  await page.keyboard.press("!");
  await expect(description).toBeFocused();
  await expect(saveButton(page)).toBeEnabled({ timeout: 200 });
  await expect(page.locator(".editor-status")).toHaveText("Unsaved changes");
  // The draft holds it: leaving asks, and coming back restores it.
  await expect(page.locator(".markdown-editor")).toBeVisible();
  await page.waitForTimeout(600);
  await page.reload();
  await expect(page.locator(".editor-status")).toHaveText("Unsaved draft restored");
  const again = (await documentEditor(page).fields()).getByLabel("Description");
  await expect(again).toHaveValue("Restore in order!");
  await again.focus();
  await page.keyboard.press("End");
  // No pause and no blur between the last key and the save.
  await page.keyboard.type("?");
  await Promise.all([answered(page, "/api/desktop/file/save"), page.keyboard.press("Control+s")]);
  await savedToast(page);
  assert.equal(await fs.readFile(lessonPath(app), "utf8"), lesson.replace("Restore in order", "Restore in order!?"));
});

test("text typed below while akm writes a property into the file is kept, and so is the property", async (t) => {
  const { app, page } = await session(t);
  const editor = await lessonEditor(page);
  let answer = () => {};
  const held = new Promise((resolve) => {
    answer = resolve;
  });
  let asked = 0;
  await page.route("**/api/documents/apply-frontmatter", async (route) => {
    asked++;
    await held;
    await route.continue();
  });
  await (await editor.fields()).getByLabel("Description").fill("A longer description than there was before");
  await expect.poll(() => asked).toBe(1);
  await editor.type("Typed meanwhile.");
  answer();
  await save(page);
  await savedToast(page);
  const text = await fs.readFile(lessonPath(app), "utf8");
  assert.equal(
    text,
    `${lesson.replace("Restore in order", "A longer description than there was before")}\nTyped meanwhile.\n`,
  );
});

test("a property akm refuses stops the save and says why; nothing is written until it is taken back", async (t) => {
  const { app, page } = await session(t);
  const editor = await lessonEditor(page);
  const form = await editor.fields();
  await form.getByRole("button", { name: "Add property" }).click();
  await form.getByLabel("Name of another property").fill("two words: no");
  await form.getByRole("button", { name: "Add", exact: true }).click();
  await page.keyboard.type("x");
  const alert = page.getByRole("alert").filter({ hasText: "This property could not be set. The draft is kept." });
  await expect(alert).toBeVisible();
  let saves = 0;
  page.on("request", (request) => {
    if (request.url().endsWith("/api/desktop/file/save")) saves++;
  });
  await saveButton(page).click();
  await expect(alert).toBeVisible();
  await page.waitForTimeout(300);
  assert.equal(saves, 0);
  assert.equal(await fs.readFile(lessonPath(app), "utf8"), lesson);
  await form.getByLabel("Description").fill("Restore a laptop in order");
  await form.getByRole("button", { name: "Remove two words: no" }).click();
  await save(page);
  await savedToast(page);
  assert.equal(
    await fs.readFile(lessonPath(app), "utf8"),
    lesson.replace("Restore in order", "Restore a laptop in order"),
  );
});

test("Discard draft takes back a property that akm was still writing", async (t) => {
  const { app, page } = await session(t);
  const editor = await lessonEditor(page);
  const description = (await editor.fields()).getByLabel("Description");
  await description.fill("Something else");
  await page.getByRole("button", { name: "Discard draft…", exact: true }).click();
  await page.getByRole("button", { name: "Discard draft", exact: true }).click();
  await expect(description).toHaveValue("Restore in order");
  await expect(saveButton(page)).toBeDisabled();
  await page.waitForTimeout(700);
  await expect(description).toHaveValue("Restore in order");
  await expect(page.locator(".editor-status")).toHaveText("");
  assert.equal(await editor.text(), lesson);
  assert.equal(await fs.readFile(lessonPath(app), "utf8"), lesson);
});

test("the title is the first property, and akm's record of an accepted change reads as who and when", async (t) => {
  const { app, page } = await session(t);
  await fs.writeFile(
    lessonPath(app),
    lesson.replace(
      "updated:",
      "generated:\n  by: akm/0.9.19\n  at: 2020-03-05T10:00:00Z\nverified:\n  - by: human:sam\ntitle: In order\nupdated:",
    ),
  );
  await edit(page, "personal//lessons/restore-order", "personal", "lessons", "restore-order.md");
  const form = await documentEditor(page).fields();
  await expect(form.locator("label").first()).toHaveText("Title");
  await expect(form).toContainText(/Written by\s*akm\/0\.9\.19, Mar 5, 2020/);
  await expect(form).toContainText(/Checked by\s*sam/);
  // The asset's page says the same in the same words.
  await go(page, `/library/asset?ref=${encodeURIComponent("personal//lessons/restore-order")}`);
  const properties = page.getByRole("region", { name: "Properties" });
  await properties.getByText(/more propert/).click();
  await expect(properties).toContainText(/Written by\s*akm\/0\.9\.19, Mar 5, 2020/);
  await expect(properties).toContainText(/Checked by\s*sam/);
});

test("a value one field cannot hold is edited as text, where it stays as written", async (t) => {
  const { app, page } = await session(t);
  const ref = (await app.call("/api/search?q=release&type=workflow&belief=all")).body.data.hits[0].ref;
  await edit(page, ref, "personal", "workflows", "release-check.md");
  const form = await documentEditor(page).fields();
  await expect(form.getByRole("textbox", { name: "Steps" })).toHaveCount(0);
  await form.getByRole("button", { name: "Edit as text: Steps" }).click();
  const box = page.getByRole("textbox", { name: "Markdown, with its properties" });
  await expect(box).toBeFocused();
  await expect(box).toHaveValue(await fs.readFile(path.join(app.root, "personal/workflows/release-check.md"), "utf8"));
});

test("a frontmatter the form cannot express opens as text with akm's reason, and the text view is the whole file", async (t) => {
  const { app, page } = await session(t, {
    configureFixture: async (fixture) => {
      await kinds(fixture);
      await fs.writeFile(
        path.join(fixture.root, "personal/lessons/broken.md"),
        "---\ndescription: Broken\nwhen_to_use: [unclosed\n---\n# Broken\n",
      );
    },
  });
  const broken = (
    await app.call("/api/documents/frontmatter", {
      bundle: "personal",
      path: "lessons/broken.md",
      content: await fs.readFile(path.join(app.root, "personal/lessons/broken.md"), "utf8"),
    })
  ).body.data.error;
  await go(
    page,
    `/library/edit?${new URLSearchParams({ bundle: "personal", file: "lessons/broken.md", returnTo: "/library/files?bundle=personal&path=lessons" })}`,
  );
  const box = page.getByRole("textbox", { name: "Markdown, with its properties" });
  await expect(box).toHaveValue(/^---\ndescription: Broken\nwhen_to_use: \[unclosed/);
  await expect(page.getByRole("button", { name: /^Properties, / })).toHaveCount(0);
  const reason = page.getByRole("status").filter({ hasText: "akm cannot read these properties" });
  await expect(reason).toContainText(broken.reason);
  const fields = page.getByRole("button", { name: "Edit properties as fields" });
  await expect(fields).toHaveAttribute("aria-disabled", "true");
  await expect(fields).toHaveAccessibleDescription(new RegExp(`Line ${broken.line}$`));
  await reason.getByRole("button", { name: `Line ${broken.line}` }).click();
  await expect(box).toBeFocused();
  // Mended, it stays the box the person types in until they ask for the fields.
  await box.fill("---\ndescription: Mended\nwhen_to_use: Always\n---\n# Broken\n");
  await expect(fields).not.toHaveAttribute("aria-disabled", "true");
  await expect(box).toBeVisible();
  await fields.click();
  await expect((await documentEditor(page).fields()).getByLabel("Description")).toHaveValue("Mended");
  await expect(documentEditor(page).body).not.toContainText("description");
});

test("save checks: findings are listed with their lines and jump to them; one that would stop akm reading the asset stops the save, and Save anyway saves it", async (t) => {
  const { app, page } = await session(t);
  const box = await (await lessonEditor(page)).asText();
  const checks = page.getByRole("complementary", { name: "Checks" });
  const problems = page.getByRole("button", { name: /^\d+ problems?$/ });
  // Nothing is said while nothing is wrong.
  await expect(checks).toHaveCount(0);
  await expect(problems).toHaveCount(0);
  // A finding that does not stop akm reading the asset is listed and does not block the save. The date that akm writes
  // itself, which the form does not ask for either, is no problem of the person's.
  const noUpdated = `${lesson.replace("updated: 2026-11-01\n", "")}\nSee personal//knowledge/not-there.\n`;
  const { findings } = (
    await app.call("/api/documents/check", { bundle: "personal", path: "lessons/restore-order.md", content: noUpdated })
  ).body.data;
  assert.deepEqual(findings.map((finding) => finding.issue).sort(), ["missing-ref", "missing-updated"]);
  await box.fill(noUpdated);
  await expect(problems).toHaveText("1 problem");
  await problems.click();
  await expect(checks.getByRole("listitem")).toContainText(
    findings.find((finding) => finding.issue === "missing-ref").detail,
  );
  await Promise.all([
    answered(page, "/api/desktop/file/save"),
    page.getByRole("button", { name: "Save changes" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
  const original = await fs.readFile(lessonPath(app), "utf8");
  assert.equal(original, noUpdated, "a finding that leaves the asset readable does not block the save");
  // The saved file opens before another one is asked for.
  await expect(page).toHaveURL(/\/library\/files\?/);
  await (await lessonEditor(page)).asText();
  // A text akm cannot read stops the save.
  await box.fill(noUpdated.replace("tags: [backup, restore]", "tags: [backup, restore"));
  const reason = page.getByRole("status").filter({ hasText: "akm cannot read these properties" });
  await expect(reason).toBeVisible();
  const reasonLine = reason.getByRole("button", { name: /^Line \d+$/ });
  const unreadable = (
    await app.call("/api/documents/check", {
      bundle: "personal",
      path: "lessons/restore-order.md",
      content: noUpdated.replace("tags: [backup, restore]", "tags: [backup, restore"),
    })
  ).body.data;
  assert.equal(unreadable.readable, false);
  await page.getByRole("button", { name: "Save changes" }).click();
  const stopped = page.getByRole("alert").filter({ hasText: "Not saved." });
  await expect(stopped).toContainText(unreadable.unreadable.reason);
  assert.equal(await fs.readFile(lessonPath(app), "utf8"), original, "nothing was written");
  await stopped.getByRole("button", { name: "Keep editing" }).click();
  await expect(stopped).toHaveCount(0);
  await reasonLine.click();
  await expect(box).toBeFocused();
  assert.equal(
    await box.evaluate((area) => area.value.slice(0, area.selectionStart).split("\n").length),
    unreadable.unreadable.line,
    "the cursor is on the line akm names",
  );
  await page.getByRole("button", { name: "Save changes" }).click();
  await Promise.all([
    answered(page, "/api/desktop/file/save"),
    page.getByRole("alert").filter({ hasText: "Not saved." }).getByRole("button", { name: "Save anyway" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
  assert.match(await fs.readFile(lessonPath(app), "utf8"), /tags: \[backup, restore\n/);
  // The page says why akm cannot read the frontmatter: akm's own reason.
  await expect(page.getByRole("alert").filter({ hasText: "The properties cannot be read" })).toContainText(
    unreadable.unreadable.reason,
  );
});

test("a workflow that would not compile stops the save; saved anyway it drops out of the index and is shown as not indexed with akm's reason", async (t) => {
  const { app, page } = await session(t);
  const ref = (await app.call("/api/search?q=release&type=workflow&belief=all")).body.data.hits[0].ref;
  const file = path.join(app.root, "personal/workflows/release-check.md");
  const before = await fs.readFile(file, "utf8");
  const broken = before.replace(/steps:[\s\S]*?\n---/, "steps: nope\n---");
  assert.notEqual(broken, before);
  await edit(page, ref, "personal", "workflows", "release-check.md");
  await (await documentEditor(page).asText()).fill(broken);
  const verdict = (
    await app.call("/api/documents/check", { bundle: "personal", path: "workflows/release-check.md", content: broken })
  ).body.data;
  assert.equal(verdict.readable, false);
  // Each finding is listed with the line akm gives, and the button puts the cursor there.
  const lined = verdict.findings.find((finding) => finding.line);
  await page.getByRole("button", { name: /^\d+ problems?$/ }).click();
  const checks = page.getByRole("complementary", { name: "Checks" });
  await checks
    .getByRole("button", { name: `Line ${lined.line}`, exact: true })
    .first()
    .click();
  const box = page.getByRole("textbox", { name: "Markdown, with its properties" });
  await expect(box).toBeFocused();
  assert.equal(await box.evaluate((area) => area.value.slice(0, area.selectionStart).split("\n").length), lined.line);
  await page.getByRole("button", { name: "Save changes" }).click();
  // akm names the file by its path in the bundle, not the scratch folder the check ran in.
  assert.doesNotMatch(verdict.unreadable.reason, /akm-check-/);
  const reason = verdict.unreadable.reason.split("\n").slice(1).join("\n").trim();
  assert.match(reason, /^Workflow has errors/);
  await expect(page.getByRole("alert").filter({ hasText: "Not saved." })).toContainText(reason.split("\n")[1]);
  assert.equal(await fs.readFile(file, "utf8"), before);
  await Promise.all([
    answered(page, "/api/desktop/file/save"),
    page.getByRole("button", { name: "Save anyway" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "search does not find it" })).toContainText(
    reason.split("\n")[1],
  );
  assert.equal(await fs.readFile(file, "utf8"), broken);
});

test("a text akm cannot check is saved, and the page says it could not check", async (t) => {
  const { app, page } = await session(t);
  await edit(page, "claude//commands/review", "claude", "commands", "review.md");
  const refused = (
    await app.call("/api/documents/check", { bundle: "claude", path: "commands/review.md", content: "x" })
  ).body.error;
  await page.getByRole("button", { name: "Not checked", exact: true }).click();
  await expect(page.getByRole("complementary", { name: "Checks" })).toContainText(
    `akm could not check this text: ${refused}`,
  );
  await documentEditor(page).type("Look closely.");
  await Promise.all([
    answered(page, "/api/desktop/file/save"),
    page.getByRole("button", { name: "Save changes" }).click(),
  ]);
  await expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();
  assert.match(await fs.readFile(path.join(app.root, "claude/commands/review.md"), "utf8"), /Look closely/);
});

test("an asset with no file in a bundle is read from the text akm returned, from the body start akm gives", async (t) => {
  const { app, page } = await readingSession(t);
  const ref = "registry//knowledge/remote-guide";
  await page.route("**/api/asset?*", async (route) => {
    const real = await (
      await route.fetch({ url: `${app.origin}/api/asset?ref=${encodeURIComponent(app.refs.document)}` })
    ).json();
    const content = "---\ndescription: From a registry\ncustom: x\n---\n# Remote guide\n\nRead this remote text.\n";
    await route.fulfill({
      json: {
        ...real,
        data: {
          ...real.data,
          location: null,
          actions: null,
          durableRef: ref,
          bodyStart: content.indexOf("# Remote guide"),
          asset: { ref, type: "knowledge", name: "remote-guide", content },
        },
      },
    });
  });
  await go(page, `/library/asset?ref=${encodeURIComponent(ref)}`);
  await expect(page.locator(".document-body")).toContainText("Read this remote text.");
  await expect(page.locator(".document-body")).not.toContainText("From a registry");
  await expect(page.locator(".document-body")).not.toContainText("custom");
});
