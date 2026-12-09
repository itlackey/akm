// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { formatSyncPlain } from "./helpers";
import type { TextFormatterEntry } from "./registry";

/** One line per bundle a bare sync published, the primary first; one bundle's sync is its line alone. */
function formatSync(r: Record<string, unknown>): string {
  const bundles = Array.isArray(r.bundles) ? (r.bundles as Record<string, unknown>[]) : [r];
  const line = (b: Record<string, unknown>) =>
    typeof b.error === "string" ? `sync: ${b.name ?? "primary bundle"} — failed: ${b.error}` : formatSyncPlain(b);
  return bundles.map(line).join("\n");
}

export const syncFormatters: TextFormatterEntry[] = [{ command: "sync", handler: formatSync }];
