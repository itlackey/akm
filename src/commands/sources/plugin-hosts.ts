// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The plugin hosts: one row for each agent harness whose akm plugin akm knows how to read, install and keep current.
 * `akm upgrade`, `akm health` and the workspace's `plugins` operations all read this table, so retiring a host is
 * one deleted row.
 */

import { UsageError } from "../../core/errors";
import { OPENCODE_V1, OPENCODE_V2, type OpenCodeFlavor } from "../../integrations/harnesses/opencode/plugin-layout";
import type { PluginHarness, PluginUpgradeEntry, UpgradeChannel } from "../../sources/types";
import { claudeHost } from "./plugin-claude";
import { codexHost } from "./plugin-codex";
import type { PluginHostAccess, PluginInstallPlan, PluginState } from "./plugin-lists";
import type { MarketplacePlan, UpgradeRun } from "./plugin-marketplace";
import { openCodeHost } from "./plugin-opencode-host";
import type { OpenCodeTarget } from "./plugin-upgrade-opencode";

/** What one `akm upgrade` run asks of every row. */
export interface UpgradeContext extends UpgradeRun {
  openCode: OpenCodeTarget[];
}

export interface PluginHost {
  /** The `name` of the `akm health` advisory about this plugin's bundled akm-cli. */
  advisory: string;
  /** OpenCode rows: the layout of the package the row keeps current. */
  flavor?: OpenCodeFlavor;
  /**
   * Read-only, before the CLI is replaced: checks that a channel switch can be made, throwing when it cannot, and
   * reads what the switch would do. Absent for a host with nothing to read first.
   */
  prepare?: (channel: UpgradeChannel, allowDowngrade: boolean) => MarketplacePlan | undefined;
  /** Refreshes the plugin (or, under `--check`, says what that would do); `undefined` when this host has no entry in the run. */
  upgrade: (run: UpgradeContext) => PluginUpgradeEntry | undefined;
  /** What the harness reports about the plugin, through `access.run`; rejects when it fails or answers something unrecognised. */
  state: (access: PluginHostAccess) => Promise<PluginState>;
  /** The commands that install the plugin on `channel`, read-only to compute. */
  installPlan: (access: PluginHostAccess, channel: UpgradeChannel) => Promise<PluginInstallPlan>;
}

export const PLUGIN_HOSTS: Record<PluginHarness, PluginHost> = {
  "claude-code": claudeHost,
  codex: codexHost,
  opencode: openCodeHost(OPENCODE_V1),
  "opencode-v2": openCodeHost(OPENCODE_V2),
};

/** The rows in report order. */
export const PLUGIN_HOST_LIST: readonly PluginHost[] = (Object.keys(PLUGIN_HOSTS) as PluginHarness[]).map(
  (harness) => PLUGIN_HOSTS[harness],
);

/** The row for a harness as a host reaches it; OpenCode's major picks the plugin. */
export function pluginHostFor({ harness, version }: Pick<PluginHostAccess, "harness" | "version">): PluginHost {
  if (harness === "claude") return PLUGIN_HOSTS["claude-code"];
  if (harness === "codex") return PLUGIN_HOSTS.codex;
  const major = Number(version?.split(".")[0]);
  const row = Object.values(PLUGIN_HOSTS).find((host) => host.flavor?.major === major);
  if (!row) throw new UsageError("Unsupported OpenCode major.");
  return row;
}
