// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The Codex row of the plugin table. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toErrorMessage } from "../../core/common";
import { UsageError } from "../../core/errors";
import type { PluginUpgradeEntry, UpgradeChannel } from "../../sources/types";
import { codexChannelEdit, codexMarketplace, writeChannelEdits } from "./plugin-channels";
import {
  CODEX_PLUGIN_LIST,
  MARKETPLACE,
  MARKETPLACE_LIST,
  MARKETPLACE_REPO,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginInstallPlan,
  type PluginState,
  parseCodexPluginList,
  parseMarketplaceList,
} from "./plugin-lists";
import {
  channelResult,
  type MarketplacePlan,
  marketplacePlan,
  planEntry,
  refChannel,
  stays,
  type UpgradeRun,
  withChannelNote,
} from "./plugin-marketplace";
import {
  type CommandFailure,
  channelWriteFailure,
  failed,
  READ_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  refreshed,
  runCommand,
  skipped,
} from "./plugin-upgrade-commands";

export function codexPluginVersion(): { version: string | undefined } | { error: CommandFailure } {
  const listed = runCommand("codex", CODEX_PLUGIN_LIST, READ_TIMEOUT_MS);
  if (!listed.ok) return { error: listed };
  const plugin = parseCodexPluginList(listed.stdout)?.find((p) => p?.pluginId === PLUGIN_ID);
  return { version: plugin ? String(plugin.version ?? "") : undefined };
}

export function codexConfigFile(): string {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
}

/** The akm-plugins entry of Codex's config; `{ error }` when the file exists and cannot be read or parsed. */
export function codexMarketplaceEntry(): { entry: Record<string, unknown> | undefined } | { error: string } {
  const file = codexConfigFile();
  try {
    return { entry: codexMarketplace(file) };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return { entry: undefined };
    return { error: `could not read ${file}: ${toErrorMessage(error)}` };
  }
}

function upgradeCodex({ dryRun, next, channel, plans, allowDowngrade = false }: UpgradeRun): PluginUpgradeEntry {
  const plan = plans.codex;
  const before = codexPluginVersion();
  if ("error" in before)
    // asset-io: install
    return !before.error.missing || fs.existsSync(codexConfigFile())
      ? { ...failed("codex", before.error.error), channel: "unknown" }
      : skipped("codex", "codex is not on PATH");
  if (before.version === undefined) {
    return skipped("codex", `the akm plugin is not installed from the ${MARKETPLACE} marketplace`);
  }
  const registered = codexMarketplaceEntry();
  if ("error" in registered) return { ...failed("codex", registered.error), channel: "unknown" };
  const ref = typeof registered.entry?.ref === "string" ? registered.entry.ref : undefined;
  const previous = refChannel(ref);
  const planned = dryRun
    ? planEntry(
        "codex",
        [before.version],
        () => codexMarketplaceRegistration().source,
        ref,
        channel,
        allowDowngrade,
        plan,
      )
    : undefined;
  const keep = plan?.keep ?? planned?.keep;
  if (channel && keep !== undefined) return stays("codex", keep.installed, channel, previous, keep.reason);
  const backups: string[] = [];
  if (channel && previous !== channel && !dryRun) {
    try {
      backups.push(...writeChannelEdits([codexChannelEdit(codexConfigFile(), channel)]));
    } catch (error) {
      return channelWriteFailure("codex", error, previous);
    }
  }
  const entry = planned?.entry ?? refreshCodex(before.version);
  return channelResult(next && !channel ? withChannelNote(entry, ref) : entry, previous, channel, dryRun, backups);
}

function refreshCodex(from: string | undefined): PluginUpgradeEntry {
  // Also refreshes the installed plugin's cache, so no re-add is needed.
  const upgrade = runCommand("codex", ["plugin", "marketplace", "upgrade", MARKETPLACE], REFRESH_TIMEOUT_MS);
  if (!upgrade.ok) return failed("codex", upgrade.error);
  const after = codexPluginVersion();
  return refreshed("codex", from, "version" in after ? after.version : undefined);
}

/** The Git source and ref Codex has registered for the akm-plugins marketplace. */
export function codexMarketplaceRegistration(): { source: string; ref: string | undefined } {
  const registered = codexMarketplaceEntry();
  if ("error" in registered)
    throw new UsageError(`Could not read Codex's config: ${registered.error}; no channel was changed`);
  const source = registered.entry?.source;
  if (typeof source !== "string")
    throw new UsageError("Could not determine the Codex marketplace Git source; no channel was changed");
  const ref = registered.entry?.ref;
  return { source, ref: typeof ref === "string" ? ref : undefined };
}

/** Checks, before the CLI is replaced, that the channel switch can be made, and reads what moving to `channel` would do. */
function prepareCodex(channel: UpgradeChannel, allowDowngrade: boolean): MarketplacePlan | undefined {
  const codex = codexPluginVersion();
  // asset-io: install
  if ("error" in codex && (!codex.error.missing || fs.existsSync(codexConfigFile())))
    throw new UsageError(`Could not inventory Codex before switching channels: ${codex.error.error}`);
  if ("error" in codex || codex.version === undefined) return undefined;
  const registered = codexMarketplaceEntry();
  if ("error" in registered)
    throw new UsageError(`Could not inventory Codex before switching channels: ${registered.error}`);
  codexChannelEdit(codexConfigFile(), channel);
  return marketplacePlan("codex", codexMarketplaceRegistration().source, [codex.version], channel, allowDowngrade);
}

/** What Codex reports about the plugin: installed from the akm-plugins marketplace, or missing. */
async function codexState({ run }: PluginHostAccess): Promise<PluginState> {
  const installed = parseCodexPluginList(await run(CODEX_PLUGIN_LIST));
  if (!installed) throw new Error("Unrecognized plugin inventory.");
  const item = installed.find((p) => p?.pluginId === PLUGIN_ID);
  return item
    ? { state: "installed", version: typeof item.version === "string" ? item.version : undefined }
    : { state: "missing" };
}

/** Registers the marketplace on the channel (unless it is registered), then adds the plugin. */
async function codexInstallPlan({ run }: PluginHostAccess, channel: UpgradeChannel): Promise<PluginInstallPlan> {
  const listed = parseMarketplaceList(await run(MARKETPLACE_LIST));
  if (!listed) throw new Error("Unrecognized marketplace inventory.");
  const keepsMarketplace = listed.some((item) => item.name === MARKETPLACE);
  return {
    keepsMarketplace,
    steps: [
      ...(keepsMarketplace
        ? []
        : [["plugin", "marketplace", "add", MARKETPLACE_REPO, ...(channel === "next" ? ["--ref", "next"] : [])]]),
      ["plugin", "add", PLUGIN_ID],
    ],
  };
}

export const codexHost = {
  advisory: "codex-plugin-version",
  prepare: prepareCodex,
  upgrade: upgradeCodex,
  state: codexState,
  installPlan: codexInstallPlan,
};
