// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import assert from "node:assert/strict";
import test from "node:test";
import { inline, markdown } from "../src/lib/ui/markdown.js";

test("preview renders basic and nested emphasis without treating unmatched markers as markup", () => {
  for (const [source, expected] of [
    ["*italic*", "<em>italic</em>"],
    ["**bold**", "<strong>bold</strong>"],
    ["***both***", "<strong><em>both</em></strong>"],
    ["**bold *inside***", "<strong>bold <em>inside</em></strong>"],
    ["*italic **inside***", "<em>italic <strong>inside</strong></em>"],
    ["*open", "*open"],
    ["**open", "**open"],
    ["* spaced *", "* spaced *"],
    ["\\*literal*", "\\*literal*"],
  ])
    assert.equal(inline(source).text, expected, source);
});

test("preview uses matching-length code runs and never interprets Markdown inside code", () => {
  assert.equal(inline("`**literal**`").text, "<code>**literal**</code>");
  assert.equal(inline("`` use `x` ``").text, "<code>use `x`</code>");
  assert.equal(inline("`not closed``").text, "`not closed``");
  assert.equal(inline("`<script>x</script>`").text, "<code>&lt;script&gt;x&lt;/script&gt;</code>");
});

test("preview draws a heading, lists, emphasis, a quote, and code faithfully", () => {
  for (const [source, tag] of [
    ["## Keep the backup.", "h2"],
    ["**Keep the backup.**", "strong"],
    ["*Keep the backup.*", "em"],
    ["- Keep the backup.", "ul"],
    ["1. Keep the backup.", "ol"],
    ["> Keep the backup.", "blockquote"],
    ["`Keep the backup.`", "code"],
  ]) {
    const rendered = markdown(source).text;
    assert.ok(rendered.includes(`<${tag}>`), `${source}: ${rendered}`);
    assert.ok(rendered.includes("Keep the backup."));
  }
  assert.match(
    markdown("> First\n>\n> - one\n> - two\n\nAfter").text,
    /<blockquote>.*<p>First<\/p>.*<ul>.*<\/blockquote><p>After<\/p>/,
  );
  assert.match(markdown("> outer\n> > inner").text, /<blockquote>.*<blockquote>.*inner/);
});

test("all new formatting preserves escaped HTML and the existing URL policy", () => {
  const rendered = markdown(
    "> **<script>alert(1)</script>**\n> *<img src=x onerror=alert(1)>*\n> [bad](javascript:alert)\n> [bad](data:text/html,script)\n> [good](https://example.com/)",
  ).text;
  assert.ok(rendered.includes("&lt;script&gt;"));
  assert.ok(rendered.includes("&lt;img"));
  assert.ok(!/<script|<img|href="(?:javascript|data):/.test(rendered));
  assert.ok(rendered.includes('href="https://example.com/" target="_blank" rel="noopener noreferrer"'));
  assert.equal(
    inline("[[knowledge/example|<unsafe>]]", { bundle: "personal" }).text,
    '<a href="/library/asset?ref=personal%2F%2Fknowledge%2Fexample"><code>&lt;unsafe&gt;</code></a>',
  );
});

test("a link whose file is gone says so beside its words, and only when the reader knows", () => {
  const source = "See [the *old* plan](old&plan.md).";
  assert.match(
    markdown(source, { brokenLinks: ["old&plan.md"] }).text,
    /<span class="broken-link">the <em>old<\/em> plan <small>\(broken link: old&amp;plan\.md\)<\/small><\/span>/,
  );
  assert.ok(!markdown(source).text.includes("broken"));
});

test("preview does not mutate frontmatter or source bytes and retains indexed heading/link context", () => {
  const source =
    '---\r\ntitle: "Safe guide"\r\ncustom: [unchanged, metadata]\r\n---\r\n# Safe guide\r\n\r\n> *Read this*\r\n';
  const snapshot = source;
  // akm says where the body starts; the preview renders from there and numbers its lines from the file's.
  const bodyStart = source.indexOf("# Safe guide");
  const rendered = markdown(source.slice(bodyStart).replace(/\r\n?/g, "\n"), {
    startLine: source.slice(0, bodyStart).split(/\r\n?|\n/).length,
    headings: [{ line: 5, slug: "safe-guide" }],
  }).text;
  assert.ok(rendered.includes('id="h-safe-guide"'));
  assert.ok(rendered.includes("<em>Read this</em>"));
  assert.equal(source, snapshot);
});
