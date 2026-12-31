// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import path from "node:path";
import { relativeFileLinks } from "../../asset/markdown-document";
import type { FileContext } from "./file-context";
import { protectedTypeOf } from "./place-rules";

/**
 * What the text of a Markdown file links to, as refs: a relative link by the concept `identify` gives the path it names,
 * and a `[[ref]]` as written. An env or secret file is never read for links.
 */
export function textLinks(
  file: Pick<FileContext, "relPath" | "ext" | "markdown">,
  identify: (key: string) => string | null,
): string[] {
  if (file.ext !== ".md" || protectedTypeOf(file.relPath) !== undefined) return [];
  const { links, refs } = file.markdown();
  const folder = path.posix.dirname(file.relPath);
  const linked = relativeFileLinks(links).flatMap((link) => {
    const target = path.posix.join(folder, link.file);
    return target.startsWith("../") ? [] : (identify(target) ?? []);
  });
  return [...linked, ...refs];
}
