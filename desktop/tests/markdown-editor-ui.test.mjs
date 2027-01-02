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

/** The guide, as `text`, open in a page of its own. */
async function edit(t, text = guide) {
  await fs.writeFile(file, text);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const errors = [];
  page.on("pageerror", (error) => errors.push(error.message));
  t.after(() => assert.deepEqual(errors, []));
  await page.goto(app.url);
  await go(page, `/library/asset?${new URLSearchParams({ ref: "personal//knowledge/deploy-guide", view: "edit" })}`);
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

test("the editor's code is read before Edit is pressed, and Edit reads no code", async (t) => {
  // Without its diagram, whose drawing has code of its own.
  await fs.writeFile(file, guide.replace(/```mermaid[\s\S]*?```\n/, ""));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(app.url);
  await go(page, `/library/asset?${new URLSearchParams({ ref: "personal//knowledge/deploy-guide" })}`);
  await expect(page.locator(".document-body")).toBeVisible();
  await page.waitForLoadState("networkidle");
  const code = [];
  page.on("request", (request) => request.resourceType() === "script" && code.push(request.url()));
  await page.getByRole("link", { name: "Edit", exact: true }).click();
  await expect(documentEditor(page).body).toBeVisible();
  assert.deepEqual(code, []);
});

test("Write draws the document, Markdown is the whole file, and Write keeps its undo across a look at it", async (t) => {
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
  const box = page.getByRole("textbox", { name: "Markdown, with its properties" });
  await expect(box).toHaveValue(guide.replace("The end.", "The end. Typed."));
  await page.keyboard.press("ArrowLeft");
  await expect(strong).toBeHidden();
  await body.getByRole("textbox").last().click();
  await page.keyboard.press("Control+z");
  assert.equal(await text(), guide);
});

// Every block the two draw: the editor with aragonite's elements, the reader with the page's.
const blocks = `---
title: One of each
---
# First title

Opening words with \`code\` and **bold**, long enough to wrap onto a second line in every view, since a line is only seventy-six characters wide.

## Second title

- a bullet
- one more bullet

1. a number

### Third title

#### Fourth title

> A quote.

- [ ] A task

| Column | Value |
| --- | --- |
| Cell | 1 |

\`\`\`sh
akm search
\`\`\`

Closing words.
`;
const words = [
  "First title",
  "Opening words",
  "Second title",
  "a bullet",
  "one more bullet",
  "a number",
  "Third title",
  "Fourth title",
  "A quote.",
  "A task",
  "Column",
  "Cell",
  "akm search",
  "Closing words.",
];

test("a document has one look: the same sizes, weights, colours and places in Read and Write", async (t) => {
  const { page, body } = await edit(t, blocks);
  /** How each text is set, and where it stands from the first one. */
  const look = (root) =>
    root.evaluate((element, words) => {
      const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
      const texts = [];
      while (walker.nextNode()) texts.push(walker.currentNode);
      let start;
      return words.map((word) => {
        const text = texts.find((node) => node.textContent.trim().startsWith(word));
        if (!text) throw new Error(`no text "${word}" in ${element.textContent}`);
        const { fontSize, fontWeight, lineHeight, color } = getComputedStyle(text.parentElement);
        const range = document.createRange();
        range.selectNodeContents(text);
        const line = range.getClientRects()[0];
        const middle = line.top + line.height / 2;
        start ??= { left: line.left, middle };
        return {
          word,
          set: [fontSize, fontWeight, lineHeight, color].join(" "),
          left: line.left - start.left,
          top: middle - start.middle,
        };
      });
    }, words);
  const write = await look(body);
  await go(page, `/library/asset?${new URLSearchParams({ ref: "personal//knowledge/deploy-guide" })}`);
  await expect(page.locator(".document-body")).toContainText("Closing words.");
  const read = await look(page.locator(".document-body .md"));
  for (const [index, block] of write.entries()) {
    const where = `"${block.word}"`;
    assert.equal(block.set, read[index].set, where);
    assert.ok(Math.abs(block.left - read[index].left) <= 1, `${where}: left ${block.left}, ${read[index].left}`);
    assert.ok(Math.abs(block.top - read[index].top) <= 2, `${where}: top ${block.top}, ${read[index].top}`);
  }
});

test("Tab goes on and writes nothing; in a list and in code it indents, and Escape, then Tab, leaves the text", async (t) => {
  const { page, body, text, status } = await edit(t);
  const inside = () =>
    page.evaluate(() => Boolean(document.activeElement.closest(".markdown-editor [contenteditable]")));
  const help = page.locator(".markdown-editor .help");
  await body.getByRole("textbox", { name: "Heading level 1" }).click();
  await page.keyboard.press("Tab");
  await expect(body.getByRole("textbox").filter({ hasText: "carefully" })).toBeFocused();
  await expect(help).toBeEmpty();
  // The last cell does not add a row.
  await body.getByText("ops", { exact: true }).click();
  await page.keyboard.press("Tab");
  assert.equal(await inside(), false);
  await expect(status).toHaveText("");
  const list = body.getByText("with two items");
  for (const indented of [list, body.getByText("const answer")]) {
    await indented.click();
    await expect(help).toHaveText("Tab indents here. To leave the text, press Escape, then Tab.");
    await page.keyboard.press("Escape");
    await page.keyboard.press("Tab");
    assert.equal(await inside(), false);
    await expect(help).toBeEmpty();
  }
  await list.click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Shift+Tab");
  await expect(page.getByRole("toolbar", { name: "Formatting" }).locator(":focus")).toHaveCount(1);
  assert.equal(await text(), guide);
});

test("a document that is only its title opens with the caret on a line under it, and a click below the text writes there", async (t) => {
  const title = "---\ntitle: New\n---\n\n# New\n";
  const { page, body, text, status } = await edit(t, title);
  const lines = body.getByRole("textbox");
  await expect(lines).toHaveCount(2);
  await expect(lines.last()).toBeFocused();
  // An empty line is no change yet, also after a click in the empty page under it.
  const { x, y, width, height } = await page.locator("#editor-write").boundingBox();
  await page.mouse.click(x + width / 2, y + height - 40);
  await expect(lines).toHaveCount(2);
  await expect(lines.last()).toBeFocused();
  await expect(status).toHaveText("");
  await page.keyboard.type("Written at once.");
  await expect(status).toHaveText("Unsaved changes");
  assert.equal(await text(), `${title}\nWritten at once.\n`);
});

test("the header names the file, and its buttons keep their places as the draft begins", async (t) => {
  const { page, type, status } = await edit(t);
  const header = page.locator(".document-editor");
  const save = header.getByRole("button", { name: "Save changes", exact: true });
  for (const [width, height] of [
    [1280, 900],
    [390, 844],
  ]) {
    await page.setViewportSize({ width, height });
    await expect(header.getByRole("heading", { level: 1 }).first()).toHaveText("deploy-guide");
    await expect(save).toBeDisabled();
    const close = header.getByRole("link", { name: "Close", exact: true });
    const before = [await close.boundingBox(), await save.boundingBox()];
    const text = await page.locator(".markdown-editor").boundingBox();
    await type("More.");
    await expect(status).toHaveText("Unsaved changes");
    assert.deepEqual([await close.boundingBox(), await save.boundingBox()], before, `${width}`);
    assert.equal((await page.locator(".markdown-editor").boundingBox()).x, text.x);
    await header.getByRole("button", { name: "Discard draft…", exact: true }).click();
    await page.getByRole("button", { name: "Discard draft", exact: true }).click();
    await expect(status).toHaveText("");
  }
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

test("maths, the hand-drawn look and the ELK layout are drawn in a diagram", async (t) => {
  const block = (settings, body) => `\`\`\`mermaid\n${settings}flowchart TD\n  ${body}\n\`\`\`\n`;
  const shape = "A --> B\n  A --> C\n  B --> D\n  C --> D\n  A --> D";
  const { body } = await edit(
    t,
    ["", "---\nconfig:\n  look: handDrawn\n---\n", "---\nconfig:\n  layout: elk\n---\n"]
      .map((settings) => block(settings, shape))
      .concat(block("", 'A["$$x^2$$"]'))
      .join("\n"),
  );
  const diagrams = body.getByRole("img", { name: "Mermaid diagram" });
  await expect(diagrams).toHaveCount(4);
  const paths = (n) =>
    diagrams.nth(n).evaluate((all) => [...all.querySelectorAll("path")].map((p) => p.getAttribute("d")));
  await expect(diagrams.nth(3)).not.toContainText("$$");
  const plain = await paths(0);
  assert.notDeepEqual(await paths(1), plain);
  assert.notDeepEqual(await paths(2), plain);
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
