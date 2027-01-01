// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { peekConfigValue } from "../../core/config/peek";
import type { UpgradeChannel } from "../../sources/types";

/**
 * The release channel the last `akm upgrade --channel` recorded (`upgrade.channel`), read from the config file itself,
 * so a config that cannot be loaded still upgrades.
 */
export function recordedChannel(): UpgradeChannel | undefined {
  const recorded = peekConfigValue(["upgrade", "channel"]);
  return recorded === "latest" || recorded === "next" ? recorded : undefined;
}
