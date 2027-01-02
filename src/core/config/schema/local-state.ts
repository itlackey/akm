// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `usage` config section: how akm treats its own local data. Read before the
 * config load, from the file itself (see `./peek.ts`).
 */
import { z } from "zod";

/**
 * `usage.capture`: record local-only CLI usage counts in `metrics.db`. Default `true`.
 * `usage.report`: send the daily usage report (docs/reference/data-and-telemetry.md). Default `true`.
 */
export const UsageConfigSchema = z
  .object({
    capture: z.boolean().optional().describe("Count akm's own commands in a file on this computer. Default: true."),
    report: z
      .boolean()
      .optional()
      .describe("Send a daily usage report: counts and a random install id, never content or names. Default: true."),
  })
  .passthrough();
