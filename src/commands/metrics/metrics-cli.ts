// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { defineJsonCommand, output } from "../../cli/shared";
import { getOutputMode, type OutputMode } from "../../output/context";
import { akmMetrics, DEFAULT_SINCE } from "./metrics";
import "./md-report";

/** Whether the report carries the raw window rows: `--detail full` includes them. */
export function metricsIncludeRows(mode: Pick<OutputMode, "detail">): boolean {
  return mode.detail === "full";
}

/** What `akm doctor metrics` (and the Deprecated `akm metrics`) reports. */
export const METRICS_DESCRIPTION =
  "Experimental: report asset usage, feedback, utility, LLM usage, tasks, proposals and workflow spend from local records. Read-only.";

export const metricsCommand = defineJsonCommand({
  meta: {
    name: "metrics",
    description: `Deprecated, removed in 0.11: use \`akm doctor metrics\`. ${METRICS_DESCRIPTION}`,
  },
  args: {
    since: {
      type: "string",
      description: `Window start: ISO, date, epoch ms, or 24h / 7d / 30d (default ${DEFAULT_SINCE})`,
    },
  },
  async run({ args }) {
    output(
      "metrics",
      await akmMetrics({
        since: args.since,
        includeRows: metricsIncludeRows(getOutputMode()),
      }),
    );
  },
});
