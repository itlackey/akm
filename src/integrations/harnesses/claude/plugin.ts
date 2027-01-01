// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Claude Code's akm plugin: every read and change is one of Claude's own `claude plugin` commands. */

import fs from "node:fs";
import { tryParseJson } from "../../../core/common";
import { semverOrder } from "../../../runtime";
import type { UpgradeChannel } from "../../../sources/types";
import {
  channelRef,
  exec,
  type HarnessPlugin,
  type InstalledPlugin,
  MARKETPLACE,
  MARKETPLACE_LIST,
  MARKETPLACE_REPO,
  type MarketplaceRow,
  marketplaceInstallPlan,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginState,
  parseMarketplaceList,
  READ_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  refChannel,
  runCommand,
} from "../plugin";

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

async function read(): Promise<InstalledPlugin | undefined> {
  const marketplaces = runCommand("claude", MARKETPLACE_LIST, READ_TIMEOUT_MS);
  if (!marketplaces.ok) {
    if (marketplaces.missing) return undefined;
    throw new Error(marketplaces.error);
  }
  const known = parseMarketplaceList(marketplaces.stdout);
  if (!known) throw new Error(UNREADABLE);
  // Without the marketplace there is no akm plugin to ask Claude about.
  const marketplace = known.find((item) => item.name === MARKETPLACE);
  if (!marketplace) return undefined;
  const rows = parseClaudePluginList(exec("claude", CLAUDE_PLUGIN_LIST, READ_TIMEOUT_MS));
  if (!rows) throw new Error(UNREADABLE);
  // An installation in a project that is gone can no longer be updated, or used.
  const installations = rows.filter(
    // asset-io: install
    (row) => row.id === PLUGIN_ID && (!row.projectPath || fs.existsSync(row.projectPath)),
  );
  if (!installations.length) return undefined;
  // Only a Git marketplace has a branch for each channel; one added from a folder holds whatever the folder holds.
  const channel = sourceAt(marketplace, undefined) ? refChannel(marketplace.ref) : "pinned";
  const versions = installations.flatMap((row) => row.version ?? []).sort(semverOrder);
  return {
    // Several scopes can hold different builds: the oldest is the one an update is for.
    version: versions[0],
    newestVersion: versions.at(-1),
    channel,
    update: async (to) => {
      if (to === channel) update(installations);
      else move(sourceAt(marketplace, channelRef(to)) as string, installations);
      return undefined;
    },
  };
}

const claude = (args: string[], cwd?: string) => exec("claude", ["plugin", ...args], REFRESH_TIMEOUT_MS, { cwd });

function update(installations: ClaudePluginRow[]): void {
  claude(["marketplace", "update", MARKETPLACE]);
  for (const { scope, projectPath } of installations)
    claude(["update", PLUGIN_ID, ...(scope ? ["--scope", scope] : [])], projectPath);
}

/**
 * Claude Code has no command that moves a marketplace to another branch, so the marketplace is removed and added
 * again on the channel's branch. Removing it uninstalls the plugin and deletes the options and data Claude saved for
 * it, so every installation is installed again, and turned off again where it was off. When Claude refuses one of
 * those commands, the reason names it and every command after it: they are what puts the plugin back.
 */
function move(source: string, installations: ClaudePluginRow[]): void {
  // A marketplace Claude would not remove is still there as it was.
  claude(["marketplace", "remove", MARKETPLACE]);
  const steps: { args: string[]; projectPath?: string }[] = [
    { args: ["marketplace", "add", source] },
    ...installations.flatMap(({ scope, projectPath, enabled }) => {
      const at = scope ? ["--scope", scope] : [];
      const install = [["install", PLUGIN_ID, ...at], ...(enabled === false ? [["disable", PLUGIN_ID, ...at]] : [])];
      return install.map((args) => ({ args, projectPath }));
    }),
  ];
  for (const [index, { args, projectPath }] of steps.entries()) {
    const ran = runCommand("claude", ["plugin", ...args], REFRESH_TIMEOUT_MS, { cwd: projectPath });
    if (ran.ok) continue;
    const left = steps
      .slice(index)
      .map((step) => `\`claude plugin ${step.args.join(" ")}\`${step.projectPath ? ` in ${step.projectPath}` : ""}`);
    throw new Error(
      `${ran.error}. Claude Code removed the plugin for the switch and it is not back as it was; run ${left.join(", then ")}`,
    );
  }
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
