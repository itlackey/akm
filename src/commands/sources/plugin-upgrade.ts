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
import type { HarnessPlugin } from "../../integrations/harnesses/plugin";
import { semverOrder } from "../../runtime";
import type { PluginUpgradeEntry, UpgradeChannel, UpgradeCheckResponse, UpgradeResponse } from "../../sources/types";
import { followedChannel, recordChannel, recordedChannel } from "./upgrade-channel";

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
  /** The channel akm was told to follow: every plugin is moved onto it. With none, each plugin stays on its own. */
  channel?: UpgradeChannel;
  allowDowngrade?: boolean;
  /** The newest release of a plugin package on a channel; rejects when it cannot be read. */
  release: (pkg: string, channel: UpgradeChannel) => Promise<string>;
}

/** A promise's value, or the message of what it rejected with. */
const settled = <T>(promise: Promise<T>): Promise<{ value?: T; error?: string }> =>
  promise.then(
    (value) => ({ value }),
    (error: unknown) => ({ error: toErrorMessage(error) }),
  );

async function upgradePlugin(plugin: HarnessPlugin, run: PluginRun): Promise<PluginUpgradeEntry | undefined> {
  const found = await plugin.read();
  if (!found) return undefined;
  const from = found.version;
  // Not fetched yet: the harness fetches the newest build itself the first time it loads the plugin.
  if (from === undefined) return undefined;
  const read = { harness: plugin.id, from, channel: found.channel };
  // A plugin held to one build was put there through its harness, and stays there.
  if (found.channel === "pinned") return { ...read, outcome: "current", to: from };
  const channel = run.channel ?? found.channel;
  const moving = channel !== found.channel;
  const entry = { ...read, ...(moving ? { targetChannel: channel } : {}) };
  // npm names the newest build on a channel. A run asks it where the answer decides something: for a plugin its
  // harness fetches from npm, and before a move to another channel, which must not put an older build over a newer
  // one. Otherwise the harness's own updater is the one that knows what is newer, and it runs.
  const asks = run.dryRun || moving || plugin.npm;
  const release = asks ? await settled(run.release(plugin.pkg, channel)) : undefined;
  if (release?.error !== undefined)
    return { ...entry, outcome: run.dryRun ? "unknown" : "failed", message: release.error };
  const newest = release?.value;
  // A move replaces every installation, so it is the newest of them that must not go back.
  const order = newest === undefined ? 1 : semverOrder(newest, moving ? (found.newestVersion ?? from) : from);
  // A channel whose newest build is older keeps the plugin where it is until the channel has a newer one: every
  // later run looks again. The same build is nothing to do, unless the channel changes.
  if ((order < 0 && !run.allowDowngrade) || (order === 0 && !moving)) return { ...entry, outcome: "current", to: from };
  const waits = await settled((async () => found.waits?.(channel))());
  if (waits.error !== undefined) return { ...entry, outcome: "failed", message: waits.error };
  if (waits.value !== undefined) return { ...entry, outcome: "deferred", to: newest, message: waits.value };
  // `pending` is a run that would change something: the build, or only the channel the plugin follows.
  if (run.dryRun) return { ...entry, outcome: "pending", to: newest };
  const update = await settled(found.update(channel));
  // What the harness holds now, which is also what a command it refused part way left behind.
  const reread = await settled(plugin.read());
  const now = reread.value;
  const result = { ...entry, channel: now?.channel, to: now?.version };
  const refused = update.error ?? reread.error;
  if (refused !== undefined) return { ...result, outcome: "failed", message: refused };
  if (!now?.version) return { ...result, outcome: "failed", message: "the plugin is no longer installed" };
  if (now.channel !== channel)
    return { ...result, outcome: "failed", message: `the plugin still follows ${now.channel}` };
  // npm named another build for a plugin that comes from npm, and the harness did not fetch it.
  if (plugin.npm && now.version === from && newest !== from)
    return { ...result, outcome: "failed", message: `the update ran, but the plugin is still ${from}` };
  // The harness's updater found nothing newer; a move changed the channel even when the build is the same.
  return { ...result, outcome: now.version === from && !moving ? "current" : "updated" };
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
    // One harness that cannot be read does not stop the others.
    const entry = await upgradePlugin(plugin, { ...run, release }).catch(
      (error): PluginUpgradeEntry => ({ harness: plugin.id, outcome: "failed", message: toErrorMessage(error) }),
    );
    if (entry) entries.push(entry);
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
  // `--next` (deprecated) is `--channel next`.
  const asked = (args.channel ?? (args.next ? "next" : undefined)) as UpgradeChannel | undefined;
  const currentChannel = followedChannel(currentVersion);
  // The channel asked for is saved before anything is installed: akm and every plugin follow it from now on, whatever
  // this run manages to do. A config that cannot take it stops the run here. A check saves nothing.
  if (asked && !args.check) recordChannel(asked);
  const channel = asked ?? currentChannel;
  const check = {
    ...(await deps.checkForUpdate(currentVersion, channel)),
    channel,
    currentChannel,
    ...(asked ? { targetChannel: asked } : {}),
  };
  let stayMessage: string | undefined;
  // A channel whose newest akm is older than the installed one leaves akm where it is.
  if (!args.allowDowngrade && semverOrder(check.latestVersion, currentVersion) < 0) {
    stayMessage = `akm stays at ${currentVersion}; ${channel} has nothing newer`;
    check.latestVersion = currentVersion;
    check.updateAvailable = false;
  }
  if (args.allowDowngrade && check.latestVersion !== currentVersion) check.updateAvailable = true;
  const plugins = (dryRun: boolean) =>
    upgradePlugins({
      dryRun,
      channel: asked ?? recordedChannel(),
      allowDowngrade: args.allowDowngrade,
      release: deps.pluginRelease,
    });
  const stays = stayMessage ? { message: stayMessage } : {};
  if (args.check) return { mode: "check", result: { ...check, ...stays, plugins: await plugins(true) } };
  const upgraded = await deps.performUpgrade(check, {
    force: args.force,
    skipPostUpgrade: args.skipPostUpgrade,
    ...(args.skipChecksum ? { skipChecksum: true } : {}),
    // A package manager install must name the version, or `@latest` goes past the prerelease the channel chose or
    // below the akm that stays.
    ...(asked || stayMessage || (channel === "next" && check.latestVersion)
      ? { targetVersion: check.latestVersion }
      : {}),
  });
  const migrationFailed = upgraded.migration?.status === "blocked" || upgraded.migration?.status === "failed";
  const channelFields = { channel, currentChannel, ...(asked ? { targetChannel: asked } : {}) };
  // A failed install leaves the plugins as they are.
  if (upgraded.installationFailed)
    return { mode: "upgrade", result: { ...upgraded, ...channelFields, plugins: [] }, failed: true };
  const updated = await plugins(false);
  return {
    mode: "upgrade",
    result: { ...upgraded, ...channelFields, ...stays, plugins: updated },
    // The install may have succeeded, but an upgrade whose migration is blocked or could not run is not done, and
    // neither is one that left a plugin failed. A plugin that waits for its agent to close says so in its entry.
    failed: migrationFailed || updated.some((p) => p.outcome === "failed"),
  };
}
