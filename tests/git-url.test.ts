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

  test.each(["#a..b", "#a%20b", "#%E0%A4%A", "/tree/a..b"])("%s is refused", (suffix) => {
    expect(() => parseGitRepoUrl(`https://github.com/o/r${suffix}`)).toThrow(/unusable ref/);
  });
});
