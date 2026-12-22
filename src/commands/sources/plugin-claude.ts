// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The Claude Code row of the plugin table. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tryParseJson } from "../../core/common";
import { UsageError } from "../../core/errors";
import type { PluginUpgradeEntry, UpgradeChannel } from "../../sources/types";
import { claudeChannelEdits, writeChannelEdits } from "./plugin-channels";
import {
  CLAUDE_PLUGIN_LIST,
  MARKETPLACE,
  MARKETPLACE_LIST,
  MARKETPLACE_REPO,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginInstallPlan,
  type PluginState,
  parseClaudePluginList,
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

interface ClaudeInstallation {
  version?: string;
  scope?: string;
  projectPath?: string;
}
type Detected =
  | { entry: PluginUpgradeEntry }
  | { version: string | undefined; ref: string | undefined; installations: ClaudeInstallation[] };

function claudePlugins(): { installations: ClaudeInstallation[] } | { error: CommandFailure } {
  const listed = runCommand("claude", CLAUDE_PLUGIN_LIST, READ_TIMEOUT_MS);
  if (!listed.ok) return { error: listed };
  const installations = (parseClaudePluginList(listed.stdout) ?? [])
    .filter((row) => row.id === PLUGIN_ID)
    .map(({ version, scope, projectPath }) => ({ version, scope, projectPath }));
  return { installations };
}

export function detectClaudeCode(): Detected {
  const marketplaces = runCommand("claude", MARKETPLACE_LIST, READ_TIMEOUT_MS);
  if (!marketplaces.ok) {
    // asset-io: install
    const configured = fs.existsSync(path.join(claudePluginsRoot(), "known_marketplaces.json"));
    return {
      entry:
        !marketplaces.missing || configured
          ? { ...failed("claude-code", marketplaces.error), channel: "unknown" }
          : skipped("claude-code", "claude is not on PATH"),
    };
  }
  const marketplace = parseMarketplaceList(marketplaces.stdout)?.find((m) => m.name === MARKETPLACE);
  if (!marketplace) return { entry: skipped("claude-code", `the ${MARKETPLACE} marketplace is not configured`) };
  const plugin = claudePlugins();
  if ("error" in plugin) return { entry: { ...failed("claude-code", plugin.error.error), channel: "unknown" } };
  if (!plugin.installations.length) return { entry: skipped("claude-code", "the akm plugin is not installed") };
  return {
    version: plugin.installations[0]?.version,
    installations: plugin.installations,
    ref: marketplace.ref,
  };
}

function upgradeClaudeCode({ dryRun, next, channel, plans, allowDowngrade = false }: UpgradeRun): PluginUpgradeEntry {
  const plan = plans["claude-code"];
  const detected = detectClaudeCode();
  if ("entry" in detected) return detected.entry;
  const before = refChannel(detected.ref);
  const planned = dryRun
    ? planEntry(
        "claude-code",
        detected.installations.map((p) => p.version),
        () => claudeMarketplace(claudePluginsRoot()).source,
        detected.ref,
        channel,
        allowDowngrade,
        plan,
      )
    : undefined;
  const keep = plan?.keep ?? planned?.keep;
  if (channel && keep !== undefined) return stays("claude-code", keep.installed, channel, before, keep.reason);
  let backups: string[] = [];
  if (channel && !dryRun) {
    try {
      backups = writeChannelEdits(
        claudeChannelEdits(
          claudeConfigDir(),
          claudePluginsRoot(),
          channel,
          detected.installations.flatMap((p) => (p.projectPath ? [p.projectPath] : [])),
        ),
      );
    } catch (error) {
      return channelWriteFailure("claude-code", error, before);
    }
  }
  const entry = planned?.entry ?? refreshClaudeCode(detected.version, channel ? detected.installations : undefined);
  const noted = next && !channel ? withChannelNote(entry, detected.ref) : entry;
  return channelResult(noted, before, channel, dryRun, backups);
}

function refreshClaudeCode(from: string | undefined, installations?: ClaudeInstallation[]): PluginUpgradeEntry {
  const marketplace = runCommand("claude", ["plugin", "marketplace", "update", MARKETPLACE], REFRESH_TIMEOUT_MS);
  if (!marketplace.ok) return failed("claude-code", marketplace.error);
  for (const installation of installations ?? [{}]) {
    const update = runCommand(
      "claude",
      ["plugin", "update", PLUGIN_ID, ...(installation.scope ? ["--scope", installation.scope] : [])],
      REFRESH_TIMEOUT_MS,
      { cwd: installation.projectPath },
    );
    if (!update.ok) return failed("claude-code", update.error);
  }
  const after = claudePlugins();
  return refreshed("claude-code", from, "installations" in after ? after.installations[0]?.version : undefined);
}

export function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

export function claudePluginsRoot(): string {
  return (
    process.env.AKM_CLAUDE_PLUGINS_DIR ??
    process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR ??
    path.join(claudeConfigDir(), "plugins")
  );
}

/** The Git source and ref Claude has registered for a marketplace. */
export function claudeMarketplace(
  pluginsRoot: string,
  marketplace = MARKETPLACE,
): { source: string; ref: string | undefined } {
  // asset-io: install
  const known = tryParseJson(fs.readFileSync(path.join(pluginsRoot, "known_marketplaces.json"), "utf8")) as Record<
    string,
    { source: { source: string; repo?: string; url?: string; path?: string; ref?: string } }
  >;
  const registered = known[marketplace]?.source;
  const url =
    registered?.source === "github" && registered.repo
      ? `https://github.com/${registered.repo}.git`
      : registered?.source === "directory"
        ? registered.path
        : registered?.url;
  if (!url) throw new UsageError("Could not determine the Claude marketplace Git source; no channel was changed");
  return { source: url, ref: typeof registered?.ref === "string" ? registered.ref : undefined };
}

/**
 * Checks, before the CLI is replaced, that the channel switch can be made, and reads what moving to `channel` would
 * do. Claude has nothing to prepare when it has no installed plugin; one it cannot list refuses the switch.
 */
function prepareClaudeCode(channel: UpgradeChannel, allowDowngrade: boolean): MarketplacePlan | undefined {
  const claude = detectClaudeCode();
  if ("entry" in claude && claude.entry.outcome === "failed")
    throw new UsageError(`Could not inventory Claude before switching channels: ${claude.entry.message}`);
  if ("entry" in claude) return undefined;
  const pluginsRoot = claudePluginsRoot();
  claudeChannelEdits(
    claudeConfigDir(),
    pluginsRoot,
    channel,
    claude.installations.flatMap((p) => (p.projectPath ? [p.projectPath] : [])),
  );
  return marketplacePlan(
    "claude-code",
    claudeMarketplace(pluginsRoot).source,
    claude.installations.map((p) => p.version),
    channel,
    allowDowngrade,
  );
}

/** What Claude reports about the plugin: the user-scope (or unscoped) installation, disabled when its row says so. */
async function claudeState({ run }: PluginHostAccess): Promise<PluginState> {
  const rows = parseClaudePluginList(await run(CLAUDE_PLUGIN_LIST));
  if (!rows) throw new Error("Unrecognized plugin inventory.");
  const row = rows.find((item) => item.id === PLUGIN_ID && (!item.scope || item.scope === "user"));
  return row ? { state: row.enabled === false ? "disabled" : "installed", version: row.version } : { state: "missing" };
}

/** Registers the marketplace on the channel (unless it is registered), then installs the plugin for the user. */
async function claudeInstallPlan({ run }: PluginHostAccess, channel: UpgradeChannel): Promise<PluginInstallPlan> {
  const listed = parseMarketplaceList(await run(MARKETPLACE_LIST));
  if (!listed) throw new Error("Unrecognized marketplace inventory.");
  const keepsMarketplace = listed.some((item) => item.name === MARKETPLACE);
  return {
    keepsMarketplace,
    steps: [
      ...(keepsMarketplace
        ? []
        : [["plugin", "marketplace", "add", `${MARKETPLACE_REPO}${channel === "next" ? "@next" : ""}`]]),
      ["plugin", "install", PLUGIN_ID, "--scope", "user"],
    ],
  };
}

export const claudeHost = {
  advisory: "plugin-version",
  prepare: prepareClaudeCode,
  upgrade: upgradeClaudeCode,
  state: claudeState,
  installPlan: claudeInstallPlan,
};
