// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { parseGitRepoUrl } from "../src/sources/git-url";

describe("parseGitRepoUrl on a github.com address", () => {
  test.each([
    ["https://github.com/o/r.git#dev", "dev"],
    ["https://github.com/o/r#dev", "dev"],
    ["https://github.com/o/r/tree/dev", "dev"],
    ["https://github.com/o/r/tree/a#b", "b"],
    ["https://github.com/o/r#release%2F1", "release/1"],
    ["https://github.com/o/r#pkg@1.0.0", "pkg@1.0.0"],
    ["https://github.com/o/r/tree/v1+build.2", "v1+build.2"],
  ])("%s follows %s, at the address the short form stores", (url, ref) => {
    expect(parseGitRepoUrl(url)).toEqual({
      cloneUrl: "https://github.com/o/r",
      ref,
      canonicalUrl: `https://github.com/o/r/tree/${ref}`,
    });
  });

  test("no ref follows the default branch", () => {
    expect(parseGitRepoUrl("https://github.com/o/r.git")).toEqual({
      cloneUrl: "https://github.com/o/r",
      ref: null,
      canonicalUrl: "https://github.com/o/r",
    });
  });

  test.each([
    "#a..b",
    "#a%20b",
    "#%E0%A4%A",
    "/tree/a..b",
    "#-x",
    "#a@{1}",
    "#a~1",
    "#a:b",
    "#a%5Cb",
  ])("%s is refused", (suffix) => {
    expect(() => parseGitRepoUrl(`https://github.com/o/r${suffix}`)).toThrow(/unusable ref/);
  });
});

describe("an address with credentials", () => {
  test.each(["/tree/a..b", "/tree/-x#%E0%A4%A"])("%s is never printed in the error", (suffix) => {
    const attempt = () => parseGitRepoUrl(`https://TOKEN123@github.com/o/r${suffix}`);
    expect(attempt).toThrow();
    try {
      attempt();
    } catch (err) {
      expect(String(err)).not.toContain("TOKEN123");
    }
  });

  test("an unsafe scheme does not print it either", () => {
    for (const url of ["ftp://TOKEN123@h/r"]) {
      expect(() => parseGitRepoUrl(url)).toThrow();
      try {
        parseGitRepoUrl(url);
      } catch (err) {
        expect(String(err)).not.toContain("TOKEN123");
      }
    }
  });
});
