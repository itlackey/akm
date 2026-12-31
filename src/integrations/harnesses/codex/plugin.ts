// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** Codex's akm plugin: every change is one of Codex's own `codex plugin` commands. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toErrorMessage, tryParseJson } from "../../../core/common";
import type { UpgradeChannel } from "../../../sources/types";
import {
  type HarnessPlugin,
  MARKETPLACE,
  MARKETPLACE_REPO,
  marketplaceInstallPlan,
  NOT_FROM_GIT,
  notOnPath,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginRead,
  type PluginState,
  READ_TIMEOUT_MS,
  REFRESH_TIMEOUT_MS,
  refChannel,
  runCommand,
} from "../plugin";

function codexConfigFile(): string {
  return path.join(process.env.CODEX_HOME || path.join(os.homedir(), ".codex"), "config.toml");
}

/** The akm-plugins entry of Codex's config: the only place Codex records the ref a marketplace follows. */
async function registered(): Promise<Record<string, unknown> | undefined> {
  const file = codexConfigFile();
  // asset-io: install harness plugin settings
  if (!fs.existsSync(file)) return undefined;
  // Loaded here: every akm command loads this file, and only a read of Codex's config needs the parser.
  const { parse } = await import("smol-toml");
  // asset-io: install harness plugin settings
  const marketplaces = parse(fs.readFileSync(file, "utf8")).marketplaces;
  return (marketplaces as Record<string, Record<string, unknown>> | undefined)?.[MARKETPLACE];
}

const UNREADABLE = "Codex printed a plugin list akm cannot read";
const CODEX_PLUGIN_LIST = ["plugin", "list", "--marketplace", MARKETPLACE, "--json"];

/** The installed plugins of `codex plugin list --json`; `undefined` when the output has no `installed` list. */
function parseCodexPluginList(stdout: string): Array<{ pluginId?: string; version?: unknown }> | undefined {
  const parsed = tryParseJson(stdout) as { installed?: unknown } | undefined;
  return Array.isArray(parsed?.installed) ? parsed.installed : undefined;
}

async function read(): Promise<PluginRead> {
  let marketplace: Awaited<ReturnType<typeof registered>>;
  try {
    marketplace = await registered();
  } catch (error) {
    return { error: `could not read ${codexConfigFile()}: ${toErrorMessage(error)}` };
  }
  // Without the marketplace there is no akm plugin to ask Codex about.
  if (!marketplace) return undefined;
  const listed = runCommand("codex", CODEX_PLUGIN_LIST, READ_TIMEOUT_MS);
  if (!listed.ok) return listed.missing ? { skip: notOnPath("codex", "Codex") } : { error: listed.error };
  const installed = parseCodexPluginList(listed.stdout);
  if (!installed) return { error: UNREADABLE };
  const plugin = installed.find((item) => item?.pluginId === PLUGIN_ID);
  if (!plugin) return undefined;
  const ref = typeof marketplace?.ref === "string" ? marketplace.ref : undefined;
  const source = marketplace.source_type === "git" ? marketplace.source : undefined;
  return {
    version: typeof plugin.version === "string" ? plugin.version : undefined,
    // What another kind of marketplace holds is not on a channel: only Codex's own updater says what is newer there.
    channel: typeof source === "string" ? refChannel(ref) : undefined,
    follow: async (channel) => (typeof source === "string" ? follow(source, ref, channel) : NOT_FROM_GIT),
    // Also refreshes the installed plugin's cache.
    update: () => failure(["plugin", "marketplace", "upgrade", MARKETPLACE]),
  };
}

function failure(args: string[]): string | undefined {
  const ran = runCommand("codex", args, REFRESH_TIMEOUT_MS);
  return ran.ok ? undefined : ran.error;
}

/**
 * Codex refuses to add a marketplace it already has on another ref, so the marketplace is removed and added again on
 * the channel's branch; the installed plugin, its enabled state and its trusted hooks stay. A refused add puts the
 * marketplace back on the ref it had, and when Codex refuses that too the reason carries the command that adds it.
 */
function follow(source: string, ref: string | undefined, channel: UpgradeChannel): string | undefined {
  const add = (to: string | undefined) => ["plugin", "marketplace", "add", source, ...(to ? ["--ref", to] : [])];
  // A marketplace Codex would not remove is still there as it was.
  const kept = failure(["plugin", "marketplace", "remove", MARKETPLACE]);
  if (kept) return kept;
  const refused = failure(add(channel === "next" ? "next" : undefined));
  if (!refused || !failure(add(ref))) return refused;
  return `${refused}. Codex no longer has the ${MARKETPLACE} marketplace; add it again with \`codex ${add(ref).join(" ")}\``;
}

/** Installed from the akm-plugins marketplace, or missing. */
async function state({ run }: PluginHostAccess): Promise<PluginState> {
  const installed = parseCodexPluginList(await run(CODEX_PLUGIN_LIST));
  if (!installed) throw new Error(UNREADABLE);
  const item = installed.find((p) => p?.pluginId === PLUGIN_ID);
  return item
    ? { state: "installed", version: typeof item.version === "string" ? item.version : undefined }
    : { state: "missing" };
}

export const codexPlugin: HarnessPlugin = {
  id: "codex",
  label: "Codex",
  pkg: "akm-opencode",
  read,
  state,
  installPlan: (access: PluginHostAccess, channel: UpgradeChannel) =>
    marketplaceInstallPlan(
      access,
      [MARKETPLACE_REPO, ...(channel === "next" ? ["--ref", "next"] : [])],
      ["add", PLUGIN_ID],
    ),
};
