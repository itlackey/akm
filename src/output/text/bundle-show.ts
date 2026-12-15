// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { formatBundleShowPlain } from "./helpers";
import type { TextFormatterEntry } from "./registry";

export const bundleShowFormatters: TextFormatterEntry[] = [
  { command: "bundle-show", handler: (r) => formatBundleShowPlain(r) },
  {
    command: "bundle-status",
    handler: (r) => {
      if (r.error) return `${r.name}: ${r.error}`;
      const tracking = `${r.upstream ?? "no tracking ref"} (ahead ${r.ahead ?? "?"}, behind ${r.behind ?? "?"})`;
      return [
        `${r.name} on ${r.branch ?? "detached HEAD"} — ${tracking}`,
        ...(Array.isArray(r.changes) ? r.changes : []),
      ].join("\n");
    },
  },
  {
    command: "bundle-push",
    handler: (r) => `${r.name}: ${r.reason ? `${r.publication} (${r.reason})` : (r.output ?? r.publication)}`,
  },
];
