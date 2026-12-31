// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Claude Code's akm plugin: every read and change is one of Claude's own `claude plugin` commands. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { tryParseJson } from "../../../core/common";
import { semverOrder } from "../../../runtime";
import type { UpgradeChannel } from "../../../sources/types";
import {
  type HarnessPlugin,
  MARKETPLACE,
  MARKETPLACE_LIST,
  MARKETPLACE_REPO,
  type MarketplaceRow,
  marketplaceInstallPlan,
  NOT_FROM_GIT,
  notOnPath,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginRead,
  type PluginState,
  parseMarketplaceList,
  READ_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  refChannel,
  runCommand,
} from "../plugin";

function claudeConfigDir(): string {
  return process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), ".claude");
}

/** Where Claude Code keeps its plugins and the list of marketplaces it knows. */
function claudePluginsDir(): string {
  return process.env.CLAUDE_CODE_PLUGIN_CACHE_DIR ?? path.join(claudeConfigDir(), "plugins");
}

const UNREADABLE = "Claude Code printed a plugin list akm cannot read";
const CLAUDE_PLUGIN_LIST = ["plugin", "list", "--json"];

/** One row of `claude plugin list --json`. */
interface ClaudePluginRow {
  id: string;
  version?: string;
  scope?: string;
  projectPath?: string;
  enabled?: boolean;
}

/** The rows of `claude plugin list --json`; `undefined` when the output is not a list. */
function parseClaudePluginList(stdout: string): ClaudePluginRow[] | undefined {
  const rows = tryParseJson(stdout);
  if (!Array.isArray(rows)) return undefined;
  const text = (value: unknown) => (typeof value === "string" ? value : undefined);
  return rows.flatMap((row) =>
    typeof row?.id === "string"
      ? [
          {
            id: row.id,
            version: text(row.version),
            scope: text(row.scope),
            projectPath: text(row.projectPath),
            enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
          },
        ]
      : [],
  );
}

/** The source `claude plugin marketplace add` takes for a ref; none for a marketplace that is not a Git one. */
function sourceAt(marketplace: MarketplaceRow, ref: string | undefined): string | undefined {
  if (marketplace.source === "github" && marketplace.repo) return `${marketplace.repo}${ref ? `@${ref}` : ""}`;
  if (marketplace.source === "git" && marketplace.url) return `${marketplace.url}${ref ? `#${ref}` : ""}`;
  return undefined;
}

async function read(): Promise<PluginRead> {
  // Claude Code keeps this file once any marketplace is registered; without it there is no akm plugin to ask about.
  // asset-io: install
  if (!fs.existsSync(path.join(claudePluginsDir(), "known_marketplaces.json"))) return undefined;
  const marketplaces = runCommand("claude", MARKETPLACE_LIST, READ_TIMEOUT_MS);
  if (!marketplaces.ok)
    return marketplaces.missing ? { skip: notOnPath("claude", "Claude Code") } : { error: marketplaces.error };
  const known = parseMarketplaceList(marketplaces.stdout);
  if (!known) return { error: UNREADABLE };
  const marketplace = known.find((item) => item.name === MARKETPLACE);
  if (!marketplace) return undefined;
  const listed = runCommand("claude", CLAUDE_PLUGIN_LIST, READ_TIMEOUT_MS);
  if (!listed.ok) return { error: listed.error };
  const rows = parseClaudePluginList(listed.stdout);
  if (!rows) return { error: UNREADABLE };
  // An installation in a project that is gone can no longer be updated, or used.
  const installations = rows.filter(
    // asset-io: install
    (row) => row.id === PLUGIN_ID && (!row.projectPath || fs.existsSync(row.projectPath)),
  );
  if (!installations.length) return undefined;
  // Several scopes can hold different builds: the oldest is the one an update is for.
  const version = installations.flatMap((row) => row.version ?? []).sort(semverOrder)[0];
  const git = sourceAt(marketplace, undefined) !== undefined;
  return {
    version,
    // What another kind of marketplace holds is not on a channel: only Claude's own updater says what is newer there.
    channel: git ? refChannel(marketplace.ref) : undefined,
    follow: async (channel) => (git ? follow(marketplace, channel, installations) : NOT_FROM_GIT),
    update: () => update(installations),
  };
}

/** Runs one `claude plugin` command and returns the reason when it fails. */
function failure(args: string[], cwd?: string): string | undefined {
  const ran = runCommand("claude", ["plugin", ...args], REFRESH_TIMEOUT_MS, { cwd });
  return ran.ok ? undefined : ran.error;
}

function update(installations: ClaudePluginRow[]): string | undefined {
  const marketplace = failure(["marketplace", "update", MARKETPLACE]);
  if (marketplace) return marketplace;
  for (const { scope, projectPath } of installations) {
    const updated = failure(["update", PLUGIN_ID, ...(scope ? ["--scope", scope] : [])], projectPath);
    if (updated) return updated;
  }
  return undefined;
}

/**
 * Claude Code has no command that moves a marketplace to another branch, so the marketplace is removed and added
 * again on the channel's branch. Removing it uninstalls the plugin and deletes the options and data Claude saved for
 * it, so every installation is installed again, and turned off again where it was off. A refused add puts the
 * marketplace back on the ref it had before the plugin is installed again. Whatever Claude then refuses, every
 * installation is still tried, and the reason carries the commands that finish what is left.
 */
function follow(
  marketplace: MarketplaceRow,
  channel: UpgradeChannel,
  installations: ClaudePluginRow[],
): string | undefined {
  const add = (ref: string | undefined) => ["marketplace", "add", sourceAt(marketplace, ref) as string];
  // A marketplace Claude would not remove is still there as it was.
  const kept = failure(["marketplace", "remove", MARKETPLACE]);
  if (kept) return kept;
  const refused = failure(add(channel === "next" ? "next" : undefined));
  if (refused && failure(add(marketplace.ref)))
    return `${refused}. Claude Code no longer has the ${MARKETPLACE} marketplace or the plugin; add them again with \`claude plugin ${add(marketplace.ref).join(" ")}\` and \`claude plugin install ${PLUGIN_ID}\``;
  let stopped = refused;
  const left: string[] = [];
  for (const { scope, projectPath, enabled } of installations) {
    const at = scope ? ["--scope", scope] : [];
    const steps = [["install", PLUGIN_ID, ...at], ...(enabled === false ? [["disable", PLUGIN_ID, ...at]] : [])];
    const done = steps.findIndex((step) => {
      const said = failure(step, projectPath);
      stopped ??= said;
      return said !== undefined;
    });
    if (done >= 0)
      for (const step of steps.slice(done))
        left.push(`\`claude plugin ${step.join(" ")}\`${projectPath ? ` in ${projectPath}` : ""}`);
  }
  return left.length
    ? `${stopped}. Claude Code removed the plugin for the switch and it is not back as it was; run ${left.join(", then ")}`
    : stopped;
}

/** The user-scope (or unscoped) installation, disabled when its row says so. */
async function state({ run }: PluginHostAccess): Promise<PluginState> {
  const rows = parseClaudePluginList(await run(CLAUDE_PLUGIN_LIST));
  if (!rows) throw new Error(UNREADABLE);
  const row = rows.find((item) => item.id === PLUGIN_ID && (!item.scope || item.scope === "user"));
  return row ? { state: row.enabled === false ? "disabled" : "installed", version: row.version } : { state: "missing" };
}

export const claudePlugin: HarnessPlugin = {
  id: "claude-code",
  label: "Claude Code",
  pkg: "akm-opencode",
  read,
  state,
  installPlan: (access: PluginHostAccess, channel: UpgradeChannel) =>
    marketplaceInstallPlan(
      access,
      [`${MARKETPLACE_REPO}${channel === "next" ? "@next" : ""}`],
      ["install", PLUGIN_ID, "--scope", "user"],
    ),
};
