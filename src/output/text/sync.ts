// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { formatSyncPlain } from "./helpers";
import type { TextFormatterEntry } from "./registry";

/** The primary bundle's line, then one per other writable git bundle a bare sync published. */
function formatSync(r: Record<string, unknown>): string {
  const bundles = Array.isArray(r.bundles) ? (r.bundles as Record<string, unknown>[]) : [];
  const line = (b: Record<string, unknown>) =>
    typeof b.error === "string" ? `sync: ${b.name} — failed: ${b.error}` : formatSyncPlain(b);
  return [formatSyncPlain(r), ...bundles.map(line)].join("\n");
}

export const syncFormatters: TextFormatterEntry[] = [{ command: "sync", handler: formatSync }];
