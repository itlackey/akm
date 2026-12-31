// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { runWithJsonErrors } from "../cli/command";
import { defineCommand } from "../cli/command-traits";
import { stdout } from "../core/stdio";
import { EMBEDDED_HINTS, EMBEDDED_HINTS_FULL } from "../output/cli-hints";
import { parseDetailLevel } from "../output/context";

export const hintsCommand = defineCommand({
  help: { section: "SYSTEM", order: 140 },
  bypassConfig: true,
  formatExempt: true,
  meta: {
    name: "hints",
    description:
      "Print agent instructions on how to use akm — the short guide by default; pass --detail full for the complete one",
  },
  args: {
    detail: {
      type: "string",
      description:
        "Hints detail level (brief|normal|full). `brief` (default) prints the short guide; `normal`/`full` print the complete guide (Deprecated, removed in 0.11).",
      default: "brief",
    },
  },
  run({ args }) {
    return runWithJsonErrors(() => {
      const detail = parseDetailLevel(args.detail as string | undefined) ?? "brief";
      stdout().write(detail === "brief" ? EMBEDDED_HINTS : EMBEDDED_HINTS_FULL);
    });
  },
});
