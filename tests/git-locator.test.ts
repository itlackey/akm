import { describe, expect, test } from "bun:test";
import { formatGitLocator, parseGitLocator } from "../src/sources/providers/git-locator";

describe("git locator", () => {
  // Each stored spelling, the repository and ref it names, and how it is written back.
  const spellings: [string, { url: string; ref?: string }, string][] = [
    ["github:o/r", { url: "https://github.com/o/r" }, "https://github.com/o/r"],
    ["github:o/r#v1", { url: "https://github.com/o/r", ref: "v1" }, "https://github.com/o/r/tree/v1"],
    ["github:o/r.git#v1", { url: "https://github.com/o/r", ref: "v1" }, "https://github.com/o/r/tree/v1"],
    ["https://github.com/o/r/tree/v1", { url: "https://github.com/o/r", ref: "v1" }, "https://github.com/o/r/tree/v1"],
    [
      "https://github.com/o/r/tree/feature/x",
      { url: "https://github.com/o/r", ref: "feature/x" },
      "https://github.com/o/r/tree/feature/x",
    ],
    ["https://github.com/o/r#v1", { url: "https://github.com/o/r", ref: "v1" }, "https://github.com/o/r/tree/v1"],
    ["https://gitlab.example/o/r.git", { url: "https://gitlab.example/o/r.git" }, "https://gitlab.example/o/r.git"],
    [
      "https://gitlab.example/o/r#v1",
      { url: "https://gitlab.example/o/r", ref: "v1" },
      "https://gitlab.example/o/r#v1",
    ],
    [
      "git+https://gitlab.example/o/r#v1",
      { url: "https://gitlab.example/o/r", ref: "v1" },
      "https://gitlab.example/o/r#v1",
    ],
    // `/tree/` names a ref on GitHub only.
    [
      "https://gitlab.example/o/r/tree/v1",
      { url: "https://gitlab.example/o/r/tree/v1" },
      "https://gitlab.example/o/r/tree/v1",
    ],
    ["git@gitlab.example:o/r.git", { url: "git@gitlab.example:o/r.git" }, "git@gitlab.example:o/r.git"],
    ["https://gitlab.example/o/r#", { url: "https://gitlab.example/o/r" }, "https://gitlab.example/o/r"],
  ];

  test.each(spellings)("%s", (stored, locator, written) => {
    expect(parseGitLocator(stored)).toEqual(locator);
    expect(formatGitLocator(parseGitLocator(stored))).toBe(written);
  });
});
