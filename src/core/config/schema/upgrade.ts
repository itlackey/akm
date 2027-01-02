// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** `upgrade` config section: what `akm upgrade` remembers between runs. */
import { z } from "zod";

/**
 * `upgrade.channel`: the release channel akm follows, as the last `akm upgrade --channel` set it. Without it akm
 * follows the channel its own version came from.
 */
export const UpgradeConfigSchema = z
  .object({
    channel: z
      .enum(["latest", "next"])
      .optional()
      .describe(
        "The releases akm upgrade installs: latest for stable ones, next for prereleases too. Default: the kind installed now.",
      ),
  })
  .passthrough();
