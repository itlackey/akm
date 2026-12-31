// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * `akm upgrade`: the CLI step, then the akm plugin of each harness that has one (#1007). Update only: a plugin that is
 * not installed is never installed. A harness declares its plugin (`HarnessPlugin`); this module asks each one what it
 * has, decides once what to do, and lets the plugin run its harness's own commands. `--check` takes the same path and
 * stops before anything changes.
 */

import { toErrorMessage } from "../../core/common";
import { UsageError } from "../../core/errors";
import { npmDistTags } from "../../core/npm-package";
import { HARNESS_PLUGINS } from "../../integrations/harnesses";
import {
  type HarnessPlugin,
  type InstalledPlugin,
  NOT_FROM_GIT,
  type PluginRead,
} from "../../integrations/harnesses/plugin";
import { semverOrder } from "../../runtime";
import type { PluginUpgradeEntry, UpgradeChannel, UpgradeCheckResponse, UpgradeResponse } from "../../sources/types";
import { followedChannel } from "./self-update";

/** The newest release of an akm plugin package on a channel: the build its npm tag of that name points at. */
export async function pluginRelease(
  pkg: string,
  channel: UpgradeChannel,
  fetchOptions?: { timeout?: number; retries?: number },
): Promise<string> {
  const version = (await npmDistTags(pkg, fetchOptions))[channel];
  if (typeof version !== "string" || version === "") throw new Error(`npm lists no ${channel} release of ${pkg}`);
  return version;
}

export interface PluginRun {
  dryRun: boolean;
  /** The channel `--channel` moves every plugin to; without it each plugin stays on the one it follows. */
  channel?: UpgradeChannel;
  allowDowngrade?: boolean;
  /** The newest release of a plugin package on a channel; rejects when it cannot be read. */
  release: (pkg: string, channel: UpgradeChannel) => Promise<string>;
}

/** Why a read gave no plugin to change. */
const unusable = (read: PluginRead): string | undefined =>
  read && ("error" in read ? read.error : "skip" in read ? read.skip : undefined);
const usable = (read: PluginRead): InstalledPlugin | undefined =>
  read && !("error" in read) && !("skip" in read) ? read : undefined;

async function upgradePlugin(plugin: HarnessPlugin, run: PluginRun): Promise<PluginUpgradeEntry | undefined> {
  const harness = plugin.id;
  const found = await plugin.read();
  if (!found) return undefined;
  if ("error" in found) return { harness, outcome: "failed", message: found.error };
  const from = found.version;
  const entry = { harness, from, channel: found.channel, ...(run.channel ? { targetChannel: run.channel } : {}) };
  if ("skip" in found) return { ...entry, outcome: "skipped", message: found.skip };
  // A plugin from a source with no release channels cannot be switched, and npm does not say what its source holds:
  // only a plain run does something, and that is the harness's own updater.
  if (found.channel === undefined && (run.dryRun || run.channel))
    return { ...entry, outcome: "skipped", message: NOT_FROM_GIT };
  const target = run.channel ?? found.channel;
  const switching = target !== found.channel;
  // Not fetched yet: the harness fetches the newest build itself the first time it loads the plugin.
  if (!switching && from === undefined) return undefined;
  // A plugin held to one build has nothing newer to move to.
  if (target === "pinned") return { ...entry, outcome: "current", to: from };
  // npm names the newest build on a channel. A run asks it where the answer decides something: for a plugin its
  // harness fetches from npm, and before a switch, which must not move a plugin back. Otherwise the harness's own
  // updater is the one that knows what is newer, and the run goes straight to it.
  let newest: string | undefined;
  if (target !== undefined && (run.dryRun || switching || plugin.npm)) {
    try {
      newest = await run.release(plugin.pkg, target);
    } catch (error) {
      return { ...entry, outcome: run.dryRun ? "unknown" : "failed", message: toErrorMessage(error) };
    }
  }
  const order = newest === undefined || from === undefined ? 1 : semverOrder(newest, from);
  // Nothing newer on the channel it follows, or a channel that would move it back: the plugin stays as it is.
  if (switching ? order < 0 && !run.allowDowngrade : order <= 0) return { ...entry, outcome: "current", to: from };
  let busy: string | undefined;
  try {
    busy = found.busy?.();
  } catch (error) {
    // The harness could not say whether it is running: nothing is changed under it, and the entry keeps what was read.
    return { ...entry, outcome: "failed", message: toErrorMessage(error) };
  }
  if (busy) return { ...entry, outcome: "deferred", to: newest, message: busy };
  // `pending` is a run that would change something: the build, or only the channel the plugin follows.
  if (run.dryRun) return { ...entry, outcome: "pending", to: newest };

  let stopped = switching && run.channel ? await found.follow(run.channel) : undefined;
  const moved = switching && !stopped;
  if (!stopped) {
    // The plugin that follows the new channel is the one to update.
    const followed = moved ? await plugin.read() : found;
    stopped = unusable(followed) ?? usable(followed)?.update();
  }
  const after = await plugin.read();
  stopped ??= unusable(after);
  const now = usable(after);
  // What the plugin follows now. A harness that cannot be read is taken to follow the channel a finished switch moved
  // it to, or the one it was on when nothing was switched; a plugin that is gone, or a switch that stopped part way,
  // has no channel to name.
  const unread = after === undefined || (switching && !moved) ? undefined : moved ? target : found.channel;
  const result = { ...entry, channel: now ? now.channel : unread, to: now?.version };
  if (stopped) return { ...result, outcome: "failed", message: stopped };
  if (!now?.version) return { ...result, outcome: "failed", message: "the plugin is no longer installed" };
  if (now.channel !== target)
    return { ...result, outcome: "failed", message: `the plugin still follows ${now.channel}` };
  const same = now.version === from;
  // npm named another build for a plugin that comes from npm, and the harness did not fetch it.
  if (same && plugin.npm && order !== 0)
    return { ...result, outcome: "failed", message: `the update ran, but the plugin is still ${from}` };
  // The harness's updater found nothing newer; a switch changed the channel even when the build is the same.
  return { ...result, outcome: same && !switching ? "current" : "updated" };
}

/** The plugin step: every declared plugin in turn, each with its own outcome. Also what `akm health` reads, as a dry run. */
export async function upgradePlugins(run: PluginRun): Promise<PluginUpgradeEntry[]> {
  // The plugins share packages: each channel of a package is looked up once.
  const asked = new Map<string, Promise<string>>();
  const release: PluginRun["release"] = (pkg, channel) => {
    const key = `${pkg}@${channel}`;
    const answer = asked.get(key) ?? run.release(pkg, channel);
    asked.set(key, answer);
    return answer;
  };
  const entries: PluginUpgradeEntry[] = [];
  for (const plugin of HARNESS_PLUGINS) {
    try {
      const entry = await upgradePlugin(plugin, { ...run, release });
      if (entry) entries.push(entry);
    } catch (error) {
      // One plugin that cannot be read or changed does not stop the others.
      entries.push({ harness: plugin.id, outcome: "failed", message: toErrorMessage(error) });
    }
  }
  return entries;
}

export interface UpgradeRunDependencies {
  checkForUpdate: (currentVersion: string, channel: UpgradeChannel) => Promise<UpgradeCheckResponse>;
  performUpgrade: (
    check: UpgradeCheckResponse,
    opts: { force: boolean; skipPostUpgrade: boolean; skipChecksum?: boolean; targetVersion?: string },
  ) => Promise<UpgradeResponse>;
  pluginRelease: PluginRun["release"];
  /** Records the channel akm follows from now on. */
  recordChannel: (channel: UpgradeChannel) => void;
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
  const currentChannel = followedChannel(currentVersion);
  // With no channel asked for, the CLI stays on the one it follows. `--next` (deprecated) is the CLI's channel for one run.
  const channel: UpgradeChannel = switchChannel ?? (args.next ? "next" : currentChannel);
  const check = {
    ...(await deps.checkForUpdate(currentVersion, channel)),
    channel,
    currentChannel,
    ...(switchChannel ? { targetChannel: switchChannel } : {}),
  };
  let stayMessage: string | undefined;
  // A channel whose newest akm is older than the installed one leaves akm where it is.
  if (!args.allowDowngrade && semverOrder(check.latestVersion, currentVersion) < 0) {
    stayMessage = `akm stays at ${currentVersion}; ${channel} has nothing newer`;
    check.latestVersion = currentVersion;
    check.updateAvailable = false;
  }
  if (switchChannel && args.allowDowngrade && check.latestVersion !== currentVersion) check.updateAvailable = true;
  const plugins = (dryRun: boolean) =>
    upgradePlugins({
      dryRun,
      channel: switchChannel,
      allowDowngrade: args.allowDowngrade,
      release: deps.pluginRelease,
    });
  const stays = stayMessage ? { message: stayMessage } : {};
  if (args.check) return { mode: "check", result: { ...check, ...stays, plugins: await plugins(true) } };
  // The channel asked for is the one akm follows from now on, whatever this run manages to install. A config that
  // cannot be written does not stop the upgrade, which may be what the machine needs; the run ends failed and says why.
  let channelNotRecorded: string | undefined;
  if (switchChannel) {
    try {
      deps.recordChannel(switchChannel);
    } catch (error) {
      channelNotRecorded = toErrorMessage(error);
    }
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
  const channelFields = {
    channel,
    currentChannel,
    ...(switchChannel ? { targetChannel: switchChannel } : {}),
    ...(channelNotRecorded ? { channelNotRecorded } : {}),
  };
  // A failed install leaves the plugins as they are.
  if (upgraded.installationFailed)
    return { mode: "upgrade", result: { ...upgraded, ...channelFields, plugins: [] }, failed: true };
  const updated = await plugins(false);
  return {
    mode: "upgrade",
    result: { ...upgraded, ...channelFields, ...stays, plugins: updated },
    // The install may have succeeded, but an upgrade whose migration is blocked or could not run is not done, and
    // neither is one that left a plugin failed. A plugin that waits for its agent to close says so in its entry.
    failed: migrationFailed || channelNotRecorded !== undefined || updated.some((p) => p.outcome === "failed"),
  };
}
