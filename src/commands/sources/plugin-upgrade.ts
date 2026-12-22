// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm upgrade`: the CLI step, then the plugin of each installed agent harness (#1007). Update only: a plugin that is not
 * installed is never installed, and a harness without one is skipped. Every external command runs with a timeout and
 * its failure is captured on that harness's entry, so a broken harness never aborts the CLI upgrade. The hosts are the
 * rows of `PLUGIN_HOSTS`; this module only orders them.
 */

import { UsageError } from "../../core/errors";
import { semverOrder } from "../../runtime";
import {
  PLUGIN_HARNESSES,
  type PluginHarness,
  type PluginUpgradeEntry,
  type UpgradeChannel,
  type UpgradeCheckResponse,
  type UpgradeResponse,
} from "../../sources/types";
import { collectPluginStalenessAdvisories } from "../health/plugin-staleness";
import { PLUGIN_HOSTS } from "./plugin-hosts";
import type { MarketplacePlan } from "./plugin-marketplace";
import { keepNewerOpenCode } from "./plugin-opencode-host";
import { type OpenCodeTarget, resolveOpenCodeTargets } from "./plugin-upgrade-opencode";
import { installedChannel } from "./self-update";

export function upgradePlugins(opts: {
  dryRun: boolean;
  next: boolean;
  openCode: OpenCodeTarget[];
  channel?: UpgradeChannel;
  currentChannel?: UpgradeChannel;
  /** The plans each row read before the CLI was replaced; a channel switch leaves a plugin alone when its plan says to. */
  plans?: Partial<Record<PluginHarness, MarketplacePlan>>;
  allowDowngrade?: boolean;
}): PluginUpgradeEntry[] {
  const run = { ...opts, plans: opts.plans ?? {} };
  return Object.values(PLUGIN_HOSTS)
    .flatMap((host) => host.upgrade(run) ?? [])
    .map((entry) => ({
      ...entry,
      ...(entry.channel && entry.channel !== "unknown" && opts.currentChannel
        ? { channelMismatch: entry.channel !== opts.currentChannel }
        : {}),
    }));
}

/** Adds the `akm health` verdict to a plugin whose bundled akm-cli differs from the CLI, so the upgrade names the skew it leaves. */
function withEngineSkew(entries: PluginUpgradeEntry[], cliVersion: string): PluginUpgradeEntry[] {
  const skew = new Map<string, string>();
  // Codex is read only when its config registers the akm-plugins marketplace: one `codex plugin list` spawn.
  for (const advisory of collectPluginStalenessAdvisories({ cliVersion, probe: false })) {
    const harness = PLUGIN_HARNESSES.find((id) => PLUGIN_HOSTS[id].advisory === advisory.name);
    if (advisory.status === "warn" && harness && !skew.has(harness)) skew.set(harness, advisory.message);
  }
  return entries.map((entry) => {
    const note = skew.get(entry.harness);
    return note ? { ...entry, message: `${entry.message ? `${entry.message}; ` : ""}engine skew: ${note}` } : entry;
  });
}

export interface UpgradeRunDependencies {
  checkForUpdate: (
    currentVersion: string,
    channel: UpgradeChannel,
    exactChannel?: boolean,
  ) => Promise<UpgradeCheckResponse>;
  performUpgrade: (
    check: UpgradeCheckResponse,
    opts: { force: boolean; skipPostUpgrade: boolean; skipChecksum?: boolean; targetVersion?: string },
  ) => Promise<UpgradeResponse>;
}

export type UpgradeRunResult =
  | { mode: "check"; result: UpgradeCheckResponse & { plugins: PluginUpgradeEntry[] } }
  | { mode: "upgrade"; result: UpgradeResponse & { plugins: PluginUpgradeEntry[] }; failed: boolean };

/** `akm upgrade`: the CLI step, then the plugins. */
export async function runUpgrade(
  args: {
    check: boolean;
    force: boolean;
    skipPostUpgrade: boolean;
    skipChecksum?: boolean;
    next?: boolean;
    channel?: string;
    allowDowngrade?: boolean;
  },
  currentVersion: string,
  deps: UpgradeRunDependencies,
): Promise<UpgradeRunResult> {
  if (args.channel !== undefined && args.channel !== "latest" && args.channel !== "next")
    throw new UsageError("--channel must be latest or next");
  if (args.next && args.channel === "latest") throw new UsageError("--next conflicts with --channel latest");
  if (args.allowDowngrade && !args.channel) throw new UsageError("--allow-downgrade requires --channel latest or next");
  const switchChannel = args.channel as UpgradeChannel | undefined;
  const next = switchChannel ? switchChannel === "next" : args.next === true;
  const currentChannel = installedChannel(currentVersion);
  // With no channel asked for, the CLI stays on the one it is on.
  const channel: UpgradeChannel = switchChannel ?? (next ? "next" : currentChannel);
  const openCode = resolveOpenCodeTargets(next, switchChannel);
  const check = {
    ...(await deps.checkForUpdate(currentVersion, channel, switchChannel !== undefined)),
    channel,
    currentChannel,
    ...(switchChannel ? { targetChannel: switchChannel } : {}),
  };
  let stayMessage: string | undefined;
  // A channel whose newest akm is older than the installed one leaves akm where it is; an explicit switch still switches.
  if (!args.allowDowngrade && semverOrder(check.latestVersion, currentVersion) < 0) {
    stayMessage = `akm stays at ${currentVersion}; ${channel} has nothing newer`;
    check.latestVersion = currentVersion;
    check.updateAvailable = false;
  }
  if (switchChannel && !args.allowDowngrade) keepNewerOpenCode(openCode);
  if (switchChannel && args.allowDowngrade && check.latestVersion !== currentVersion) check.updateAvailable = true;
  // Every row checks that the switch can be made before the CLI is replaced.
  const plans: Partial<Record<PluginHarness, MarketplacePlan>> = {};
  if (switchChannel)
    for (const harness of PLUGIN_HARNESSES) {
      const plan = PLUGIN_HOSTS[harness].prepare?.(switchChannel, args.allowDowngrade === true);
      if (plan) plans[harness] = plan;
    }
  if (args.check) {
    return {
      mode: "check",
      result: {
        ...check,
        plugins: withEngineSkew(
          upgradePlugins({
            dryRun: true,
            next,
            openCode,
            channel: switchChannel,
            plans,
            currentChannel,
            allowDowngrade: args.allowDowngrade,
          }),
          currentVersion,
        ),
      },
    };
  }
  const upgraded = await deps.performUpgrade(check, {
    force: args.force,
    skipPostUpgrade: args.skipPostUpgrade,
    ...(args.skipChecksum ? { skipChecksum: true } : {}),
    // A package manager install must name the version, or `@latest` goes past the prerelease the channel chose or
    // below the akm that stays.
    ...(switchChannel || stayMessage || (channel === "next" && check.latestVersion)
      ? { targetVersion: check.latestVersion }
      : {}),
  });
  const migrationFailed = upgraded.migration?.status === "blocked" || upgraded.migration?.status === "failed";
  const channelFields = { channel, currentChannel, ...(switchChannel ? { targetChannel: switchChannel } : {}) };
  if (
    upgraded.installationFailed ||
    (switchChannel && (migrationFailed || (check.latestVersion !== currentVersion && !upgraded.upgraded)))
  ) {
    return {
      mode: "upgrade",
      result: { ...upgraded, ...channelFields, plugins: [] },
      failed: true,
    };
  }
  const plugins = withEngineSkew(
    upgradePlugins({
      dryRun: false,
      next,
      openCode,
      channel: switchChannel,
      plans,
      currentChannel: upgraded.upgraded ? installedChannel(upgraded.newVersion) : currentChannel,
    }),
    upgraded.upgraded ? upgraded.newVersion : currentVersion,
  );
  const result = {
    ...upgraded,
    ...channelFields,
    ...(stayMessage ? { message: stayMessage } : {}),
    plugins,
  };
  // The install may have succeeded, but an upgrade whose migration is
  // blocked or could not run is not done, and neither is one whose plugin
  // step failed.
  // A plugin left on the other channel is a switch that did not happen. A "current" entry there is one the switch
  // left alone on purpose, and a deferred or skipped plugin already follows the channel asked for: its update waits
  // for the harness to exit, as in an upgrade with no --channel, and is reported in its entry.
  const switchIncomplete =
    switchChannel !== undefined &&
    plugins.some((p) => p.channel !== undefined && p.channel !== switchChannel && p.outcome !== "current");
  return {
    mode: "upgrade",
    result,
    failed: migrationFailed || switchIncomplete || plugins.some((p) => p.outcome === "failed"),
  };
}
