// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { describe, expect, test } from "bun:test";
import { parseJsonc } from "../../src/core/common";
import { parseConfigText } from "../../src/core/config/config-io";

// Windows PowerShell 5.1 writes UTF-8 with a byte-order mark (`Set-Content -Encoding UTF8`, `Out-File`), so a
// config.json edited there starts with U+FEFF. JSON.parse rejects it, and akm refused the whole config.
const BOM = "﻿";

describe("config text with a UTF-8 byte-order mark", () => {
  test("parseConfigText reads it", () => {
    expect(parseConfigText(`${BOM}{\n  // a comment\n  "defaultBundle": "main"\n}\n`)).toEqual({
      defaultBundle: "main",
    });
  });

  test("parseJsonc reads it", () => {
    expect(parseJsonc(`${BOM}{"a": [1, 2,],}`)).toEqual({ a: [1, 2] });
  });

  test("a byte-order mark inside a string value is kept", () => {
    expect(parseConfigText(`{"a": "${BOM}x"}`)).toEqual({ a: `${BOM}x` });
  });
});
