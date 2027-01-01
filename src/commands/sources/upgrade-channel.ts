// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The release channel akm and every installed plugin follow. */

import { updateConfig } from "../../core/config/config";
import { peekConfigValue } from "../../core/config/peek";
import { isPrerelease } from "../../registry/semver";
import type { UpgradeChannel } from "../../sources/types";

/**
 * The release channel `akm upgrade --channel` saved (`upgrade.channel`): the one akm and every plugin follow. Read
 * from the config file itself, so a config that cannot be loaded still upgrades.
 */
export function recordedChannel(): UpgradeChannel | undefined {
  const recorded = peekConfigValue(["upgrade", "channel"]);
  return recorded === "latest" || recorded === "next" ? recorded : undefined;
}

/**
 * The release channel akm follows: the saved one, else the one the akm at `version` came from. release.yml publishes
 * every prerelease to `next`, every stable release to `latest`.
 */
export function followedChannel(version: string): UpgradeChannel {
  return recordedChannel() ?? (isPrerelease(version) ? "next" : "latest");
}

/** Saves the channel akm and every plugin follow from now on. */
export function recordChannel(channel: UpgradeChannel): void {
  if (recordedChannel() !== channel) updateConfig({ upgrade: { channel } });
}
