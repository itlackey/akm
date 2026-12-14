// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import { ConfigError } from "./errors";

/**
 * Strip JavaScript-style comments from a JSON string (JSONC support).
 * Handles `//` line comments, which end at a line feed or a carriage return,
 * and `/* *​/` block comments while preserving comment-like sequences inside
 * quoted strings. A leading UTF-8 byte-order mark, which Windows PowerShell 5.1 writes, is dropped too.
 */
export function stripJsonComments(text: string): string {
  let result = "";
  let i = Number(text.startsWith("\uFEFF"));
  let inString = false;
  while (i < text.length) {
    if (inString) {
      if (text[i] === "\\") {
        result += text[i] + (text[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (text[i] === '"') {
        inString = false;
      }
      result += text[i];
      i++;
      continue;
    }
    if (text[i] === '"') {
      inString = true;
      result += text[i];
      i++;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "/") {
      while (i < text.length && text[i] !== "\n" && text[i] !== "\r") i++;
      continue;
    }
    if (text[i] === "/" && text[i + 1] === "*") {
      i += 2;
      while (i < text.length && !(text[i] === "*" && text[i + 1] === "/")) i++;
      i += 2;
      continue;
    }
    result += text[i];
    i++;
  }
  return result;
}

export function readTextFile(filePath: string, label = "File"): string {
  // asset-io: config
  const fd = fs.openSync(filePath, "r");
  try {
    const stat = fs.fstatSync(fd);
    if (!stat.isFile()) throw new ConfigError(`${label} is not a regular file: ${filePath}.`, "INVALID_CONFIG_FILE");
    // asset-io: config
    const bytes = fs.readFileSync(fd);
    // Windows PowerShell 5.1's `>` and `Out-File` write UTF-16LE with a byte-order mark.
    return bytes[0] === 0xff && bytes[1] === 0xfe ? bytes.toString("utf16le", 2) : bytes.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}
