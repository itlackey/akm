// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { followedChannel as followed, recordChannel } from "../commands/sources/self-update";
import { recordedChannel } from "../commands/sources/upgrade-channel";
import { UsageError } from "../core/errors";
import { getHarness, pluginLabel } from "../integrations/harnesses";
import type { HarnessPlugin, PluginHostAccess, PluginInstallPlan, PluginState } from "../integrations/harnesses/plugin";
import type { UpgradeChannel } from "../sources/types";

export type { PluginHostAccess, PluginInstallPlan, PluginState };

/** The plugin a harness declares for the version a host reports; a harness with one plugin for each major picks by major. */
function pluginOf({ harness, version }: Pick<PluginHostAccess, "harness" | "version">): HarnessPlugin {
  const major = Number(version?.split(".")[0]);
  const plugin = getHarness(harness)?.plugins?.find((item) => item.major === undefined || item.major === major);
  if (!plugin) throw new UsageError(`akm has no plugin for ${harness}${version ? ` ${version}` : ""}.`);
  return plugin;
}

/** What a harness reports about its akm plugin: `missing`, `disabled`, `configured` or `installed`. Reads only. */
export async function state(input: PluginHostAccess): Promise<PluginState> {
  return pluginOf(input).state(input);
}

/** The release channel akm follows: the one `akm upgrade --channel` last recorded, else the one the akm at `version` came from. */
export function followedChannel(version: string): UpgradeChannel {
  return followed(version);
}

/** The release channel `akm upgrade --channel` last recorded, when one was. */
export function savedChannel(): UpgradeChannel | undefined {
  return recordedChannel();
}

/** A plugin's harness as a person names it, from the id `akm upgrade` reports. */
export function label(harness: string): string {
  return pluginLabel(harness);
}

/** Records the release channel akm follows from now on, as `akm upgrade --channel` does. */
export function followChannel(channel: UpgradeChannel): void {
  recordChannel(channel);
}

/** The commands that install the akm plugin into a harness on a channel, as arguments for the harness's own program. Reads only. */
export async function installPlan(input: PluginHostAccess & { channel: UpgradeChannel }): Promise<PluginInstallPlan> {
  return pluginOf(input).installPlan(input, input.channel);
}
