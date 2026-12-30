// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { fencedRegions, readMarkdown } from "../../src/core/asset/markdown-document";

describe("readMarkdown", () => {
  test("a code block in a list or quote ends where it is closed, and what follows is text", () => {
    for (const block of [
      "- ```sh\n  KEY = 'secret-value'\n  ```",
      "> ~~~\n> KEY = 'secret-value'\n> ~~~",
      "1. > ```\n   > KEY = 'secret-value'\n   > ```",
    ]) {
      const { text, lines, headings } = readMarkdown(`Before.\n\n${block}\n\n# After\n\nAbout penguins.`);
      expect(text).toBe("Before. After About penguins. KEY");
      expect(lines).toBe("Before.\n\n\n\n\n\n# After\n\nAbout penguins.");
      expect(headings).toEqual([{ level: 1, text: "After", line: 7 }]);
    }
  });

  test("inline code keeps a placeholder; an HTML tag, a comment and a link target are not text", () => {
    const { text, lines } = readMarkdown(
      "Run `akm add <ref>` <b>now</b><!-- note --> from [the\nguide](https://example.test/?token=x) or <https://example.test>.",
    );
    expect(text).toBe("Run akm add <ref> now from the guide or .");
    expect(lines).toBe("Run `akm add <ref>`  now   from the\nguide or .");
  });

  test("every line keeps its number, whatever runs over a line, and its list, quote and heading markers", () => {
    const { lines, headings } = readMarkdown(
      "---\ntitle: T\n---\n\n1. one `two\n   three` four\n   five\n   > six **seven**\n\n## Eight ##\n\n| a | b |\n|---|---|\n| [c](d.md) | e |",
    );
    expect(lines.split("\n")).toEqual([
      "",
      "",
      "",
      "",
      "1. one `two three` four",
      "",
      "   five",
      "   > six **seven**",
      "",
      "## Eight",
      "",
      "| a | b |",
      "|---|---|",
      "| c | e |",
    ]);
    expect(headings).toEqual([{ level: 2, text: "Eight", line: 10 }]);
  });

  test("a frontmatter block nested at the top of the body is not text", () => {
    expect(readMarkdown("---\na: 1\n---\n\n---\nsource: hook\n---\nBody.").text).toBe("Body.");
  });

  test("a comment that is never closed hides the rest of the file", () => {
    expect(readMarkdown("Shown.\n\n<!-- HIDDEN\n\nHIDDEN too").text).toBe("Shown.");
  });

  test("a word list of 100,000 lines is read like any file", () => {
    const { text, totalLines } = readMarkdown("word\n".repeat(100_000));
    expect(totalLines).toBe(100_001);
    expect(text.length).toBe(499_999);
  });
});

test("fencedRegions finds the blocks in lists and quotes, by the lines they take", () => {
  expect(fencedRegions("- ```\n  a\n  ```\n\n> ~~~\n> b\n\ntext")).toEqual([
    { start: 0, end: 2 },
    { start: 4, end: 5 },
  ]);
});
