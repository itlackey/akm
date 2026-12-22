// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The Claude Code row of the plugin table. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tryParseJson } from "../../core/common";
import { UsageError } from "../../core/errors";
import { claudeChannelEdits } from "./plugin-channels";
import {
  CLAUDE_PLUGIN_LIST,
  MARKETPLACE,
  MARKETPLACE_LIST,
  MARKETPLACE_REPO,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginState,
  parseClaudePluginList,
  parseMarketplaceList,
} from "./plugin-lists";
import { type MarketplaceInventory, marketplaceHost } from "./plugin-marketplace";
import {
  type CommandFailure,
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

function claudePlugins(): { installations: ClaudeInstallation[] } | { error: CommandFailure } {
  const listed = runCommand("claude", CLAUDE_PLUGIN_LIST, READ_TIMEOUT_MS);
  if (!listed.ok) return { error: listed };
  const installations: ClaudeInstallation[] = (parseClaudePluginList(listed.stdout) ?? [])
    .filter((row) => row.id === PLUGIN_ID)
    .map(({ version, scope, projectPath }) => ({ version, scope, projectPath }));
  return { installations };
}

function refresh(installations: ClaudeInstallation[] | undefined, from: string | undefined) {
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

function inventory(): MarketplaceInventory {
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
  const { installations } = plugin;
  if (!installations.length) return { entry: skipped("claude-code", "the akm plugin is not installed") };
  return {
    versions: installations.map((p) => p.version),
    ref: marketplace.ref,
    // Claude has no command to change a registered marketplace's ref, so its settings files are edited.
    edits: (channel) =>
      claudeChannelEdits(
        claudeConfigDir(),
        claudePluginsRoot(),
        channel,
        installations.flatMap((p) => (p.projectPath ? [p.projectPath] : [])),
      ),
    refresh: (channel) => refresh(channel ? installations : undefined, installations[0]?.version),
  };
}

function claudeConfigDir(): string {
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

/** The user-scope (or unscoped) installation, disabled when its row says so. */
async function state({ run }: PluginHostAccess): Promise<PluginState> {
  const rows = parseClaudePluginList(await run(CLAUDE_PLUGIN_LIST));
  if (!rows) throw new Error("Unrecognized plugin inventory.");
  const row = rows.find((item) => item.id === PLUGIN_ID && (!item.scope || item.scope === "user"));
  return row ? { state: row.enabled === false ? "disabled" : "installed", version: row.version } : { state: "missing" };
}

export const claudeHost = marketplaceHost({
  id: "claude-code",
  label: "Claude",
  advisory: "plugin-version",
  rewritesFollowedChannel: true,
  inventory,
  source: () => claudeMarketplace(claudePluginsRoot()).source,
  addMarketplace: (channel) => [`${MARKETPLACE_REPO}${channel === "next" ? "@next" : ""}`],
  install: ["install", PLUGIN_ID, "--scope", "user"],
  state,
});
