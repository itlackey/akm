// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import fs from "node:fs";
import type { IndexDocument } from "../../core/asset/index-document";
import {
  getMarkdownFragmentContent,
  hasMarkdownFragmentContent,
  setMarkdownFragmentContent,
} from "../../core/asset/markdown-projection";

/**
 * A copy of `entry` carrying `filePath`'s size and modification time (and its fragment projection),
 * or `entry` itself when the file cannot be stat'ed.
 */
export function withFileStat(entry: IndexDocument, filePath: string): IndexDocument {
  try {
    // asset-io: disk-usage the indexed file's size and modification time
    const stat = fs.statSync(filePath);
    const held = { ...entry, fileSize: stat.size, fileModified: stat.mtime.toISOString() };
    if (hasMarkdownFragmentContent(entry)) setMarkdownFragmentContent(held, getMarkdownFragmentContent(entry));
    return held;
  } catch {
    return entry;
  }
}
