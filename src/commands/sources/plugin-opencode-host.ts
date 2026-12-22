// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The OpenCode rows of the plugin table: one per major, each over the layout of its package. */

import type { OpenCodeFlavor } from "../../integrations/harnesses/opencode/plugin-layout";
import { semverOrder } from "../../runtime";
import type { PluginUpgradeEntry, UpgradeChannel } from "../../sources/types";
import type { PluginHostAccess, PluginInstallPlan, PluginState } from "./plugin-lists";
import { channelResult } from "./plugin-marketplace";
import { type OpenCodeTarget, scanOpenCodeConfig, upgradeOpenCode } from "./plugin-upgrade-opencode";

/** A channel switch whose newest plugin build is no newer than the installed one leaves the installed build alone. */
export function keepNewerOpenCode(targets: OpenCodeTarget[]): void {
  for (const target of targets) {
    if (
      target.cache?.version &&
      target.latest &&
      !("error" in target.latest) &&
      semverOrder(target.latest.version, target.cache.version) <= 0
    )
      target.keepInstalled = true;
  }
}

/** What `akm upgrade` reports for one OpenCode plugin: the refresh, with the channel it follows and the switch asked for. */
function openCodeEntry(dryRun: boolean, target: OpenCodeTarget): PluginUpgradeEntry {
  const entry = upgradeOpenCode(dryRun, target);
  if (target.keepInstalled)
    return { ...entry, channel: target.currentChannel ?? "unknown", targetChannel: target.switchChannel };
  if (target.currentChannel === undefined) return entry;
  const changed =
    entry.channel === undefined &&
    target.switchChannel &&
    ((entry.backups?.length ?? 0) > 0 || entry.outcome === "updated" || entry.outcome === "current");
  return channelResult(
    entry,
    entry.channel ?? target.currentChannel ?? "unknown",
    dryRun || changed ? target.switchChannel : undefined,
    dryRun,
    entry.backups,
  );
}

/** The row of one OpenCode major. Its plugin is the one its global config names, so there is no marketplace to prepare. */
export function openCodeHost(flavor: OpenCodeFlavor) {
  return {
    flavor,
    advisory: flavor.advisory,
    upgrade: ({ dryRun, openCode }: { dryRun: boolean; openCode: OpenCodeTarget[] }) => {
      const target = openCode.find((item) => item.flavor === flavor);
      return target && openCodeEntry(dryRun, target);
    },
    /** The plugin the config names, `missing` when none does; rejects when the config cannot be read or has a plugin key that is not a list. */
    state: async ({ env }: PluginHostAccess): Promise<PluginState> => {
      const { found, error, notList } = scanOpenCodeConfig(flavor, env);
      if (error !== undefined) throw new Error(error);
      if (notList !== undefined) throw new Error(`OpenCode's "${notList}" setting is not a list.`);
      return found ? { state: "configured", spec: found.spec, file: found.file } : { state: "missing" };
    },
    installPlan: async (_access: PluginHostAccess, channel: UpgradeChannel): Promise<PluginInstallPlan> => ({
      steps: [flavor.install(`${flavor.pkg}@${channel}`)],
      keepsMarketplace: false,
    }),
  };
}
