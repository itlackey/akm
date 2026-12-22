// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { pluginHostFor } from "../commands/sources/plugin-hosts";
import type { PluginHostAccess, PluginInstallPlan, PluginState } from "../commands/sources/plugin-lists";
import type { UpgradeChannel } from "../sources/types";

export type { PluginHostAccess, PluginInstallPlan, PluginState };

/** What a harness reports about its akm plugin: `missing`, `disabled`, `configured` or `installed`. Reads only. */
export async function state(input: PluginHostAccess): Promise<PluginState> {
  return pluginHostFor(input).state(input);
}

/** The commands that install the akm plugin into a harness on a channel, as arguments for the harness's own program. Reads only. */
export async function installPlan(input: PluginHostAccess & { channel: UpgradeChannel }): Promise<PluginInstallPlan> {
  return pluginHostFor(input).installPlan(input, input.channel);
}
