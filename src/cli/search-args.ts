// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { parseAllFlagValues } from "../core/invocation";

export const scopeFilterArg = {
  type: "string",
  description:
    "Frontmatter key=value filter (repeatable); a repeated key matches any value, different keys must all match",
} as const;
/** `--from` is repeatable; citty keeps only the last value, so read every occurrence from argv. */
export function fromValues(parsed: unknown): string | string[] | undefined {
  const all = parseAllFlagValues("--from");
  return all.length > 1 ? all : (parsed as string | undefined);
}
