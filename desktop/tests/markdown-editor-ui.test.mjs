// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import test, { after, before } from "node:test";
import { chromium, expect } from "@playwright/test";
import { akm, answered, documentEditor, go, launchFixture } from "./support.mjs";

// Marks, spacing and syntax a rewriting editor would normalise, and akm text that must stay as written.
const guide = `---
title: Deploy guide
description: How to deploy
---
# Deploy guide

Read **carefully**, then *slowly*. Uses $HOME/$USER and [[knowledge/restore-laptop]].

* a star list
* with two items

1) Paren numbers
2) stay as they are

| Step | Owner |
|:--|--:|
| build | ops |

~~~js
const answer = 42;
~~~

\`\`\`mermaid
flowchart LR
  A --> B
\`\`\`

The end.
`;

let app, file;
before(async () => {
  app = await launchFixture({
    configureFixture: async (fixture) => {
      file = path.join(fixture.root, "personal/knowledge/deploy-guide.md");
      await fs.writeFile(file, guide);
      akm(fixture, ["index", "--full"]);
    },
  });
});
after(() => app?.stop());

/** The guide, as `guide`, open in a page of its own. */
async function edit(t) {
  await fs.writeFile(file, guide);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(app.url);
  await go(page, `/library/edit?${new URLSearchParams({ ref: "personal//knowledge/deploy-guide" })}`);
  const editor = documentEditor(page);
  await expect(editor.body).toBeVisible();
  return { page, ...editor, status: page.locator(".editor-status") };
}
const saved = (page) => expect(page.getByRole("status").filter({ hasText: "Changes saved" })).toBeVisible();

test("opening a document changes nothing; an edit changes only the line it is on, and Ctrl+S saves it", async (t) => {
  const { page, body, text, type, status } = await edit(t);
  await expect(body.getByRole("textbox", { name: "Heading level 1" })).toContainText("Deploy guide");
  await expect(status).toHaveText("");
  assert.equal(await text(), guide);
  await type("Then **rest**.");
  await expect(status).toContainText("Unsaved changes");
  await Promise.all([answered(page, "/api/desktop/file/save"), page.keyboard.press("Control+s")]);
  await saved(page);
  assert.equal(await fs.readFile(file, "utf8"), `${guide}\nThen **rest**.\n`);
});

test("Write draws the document, Markdown shows its marks, and undo goes back across both", async (t) => {
  const { page, body, text } = await edit(t);
  const strong = body.getByText("**", { exact: true }).first();
  await expect(body.getByRole("table")).toBeVisible();
  await expect(strong).toBeHidden();
  await body.getByRole("textbox").last().click();
  await page.keyboard.press("End");
  await page.keyboard.type(" Typed.");
  await page.getByRole("tab", { name: "Write", exact: true }).focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.getByRole("tab", { name: "Markdown", exact: true })).toBeFocused();
  await expect(strong).toBeVisible();
  await body.getByRole("textbox").last().click();
  await page.keyboard.press("Control+z");
  assert.equal(await text(), guide);
});

test("the slash menu and the formatting keys write Markdown", async (t) => {
  const { page, text, type } = await edit(t);
  await type("/todo");
  await expect(page.getByRole("listbox")).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.type("Check the backup");
  await page.keyboard.press("Shift+Home");
  await page.keyboard.press("Control+b");
  assert.equal(await text(), `${guide}\n- [ ] **Check the backup**\n`);
});

test("a diagram is drawn, and what is typed in its source box is saved from the keyboard or the button", async (t) => {
  for (const save of [
    (page) => page.keyboard.press("Control+s"),
    (page) => page.getByRole("button", { name: "Save changes", exact: true }).click(),
  ]) {
    const { page, body, status } = await edit(t);
    const diagram = body.getByRole("img", { name: "Mermaid diagram" });
    await expect(diagram).toBeVisible();
    await diagram.hover();
    await body.getByRole("button", { name: "Edit", exact: true }).click();
    const source = body.getByRole("textbox", { name: "Mermaid source" });
    await source.press("Control+End");
    await source.pressSequentially("\n  B --> C");
    await expect(status).toContainText("Unsaved changes");
    await Promise.all([answered(page, "/api/desktop/file/save"), save(page)]);
    await saved(page);
    assert.equal(await fs.readFile(file, "utf8"), guide.replace("  A --> B\n", "  A --> B\n  B --> C\n"));
  }
});

test("the caret stays in view as the arrow keys take it through a list", async (t) => {
  const { page, body, type, paste } = await edit(t);
  await type("x");
  await paste(Array.from({ length: 80 }, (_, n) => `- item ${n}`).join("\n"));
  await expect(body).toContainText("item 79");
  for (const [width, height] of [
    [1280, 700],
    [390, 700],
  ]) {
    await page.setViewportSize({ width, height });
    await body.getByText("item 40", { exact: true }).click();
    for (const [key, item] of [
      ["ArrowUp", "item 5"],
      ["ArrowDown", "item 45"],
    ]) {
      const line = body.getByRole("textbox", { name: /./ }).filter({ hasText: new RegExp(`^${item}$`) });
      for (let n = 0; n < 60 && !(await line.evaluateAll((all) => all.includes(document.activeElement))); n++)
        await page.keyboard.press(key);
      await expect(line).toBeFocused();
      await expect(line, `${key} at ${width}`).toBeInViewport({ ratio: 1 });
    }
  }
});
