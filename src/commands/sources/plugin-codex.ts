// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** The Codex row of the plugin table. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toErrorMessage } from "../../core/common";
import { UsageError } from "../../core/errors";
import { codexChannelEdit, codexMarketplace } from "./plugin-channels";
import {
  CODEX_PLUGIN_LIST,
  MARKETPLACE,
  MARKETPLACE_REPO,
  PLUGIN_ID,
  type PluginHostAccess,
  type PluginState,
  parseCodexPluginList,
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

/** The Git source and ref Codex has registered for the akm-plugins marketplace. */
function codexMarketplaceRegistration(): { source: string; ref: string | undefined } {
  const registered = codexMarketplaceEntry();
  if ("error" in registered)
    throw new UsageError(`Could not read Codex's config: ${registered.error}; no channel was changed`);
  const source = registered.entry?.source;
  if (typeof source !== "string")
    throw new UsageError("Could not determine the Codex marketplace Git source; no channel was changed");
  const ref = registered.entry?.ref;
  return { source, ref: typeof ref === "string" ? ref : undefined };
}

function inventory(): MarketplaceInventory {
  const before = codexPluginVersion();
  if ("error" in before) {
    // asset-io: install
    const configured = fs.existsSync(codexConfigFile());
    return {
      entry:
        !before.error.missing || configured
          ? { ...failed("codex", before.error.error), channel: "unknown" }
          : skipped("codex", "codex is not on PATH"),
    };
  }
  const installed = before.version;
  if (installed === undefined)
    return { entry: skipped("codex", `the akm plugin is not installed from the ${MARKETPLACE} marketplace`) };
  const registered = codexMarketplaceEntry();
  if ("error" in registered) return { entry: { ...failed("codex", registered.error), channel: "unknown" } };
  return {
    versions: [installed],
    ref: typeof registered.entry?.ref === "string" ? registered.entry.ref : undefined,
    // Codex's add refuses a changed ref on an existing source, so only the ref in its config is edited.
    edits: (channel) => [codexChannelEdit(codexConfigFile(), channel)],
    refresh: () => {
      // Also refreshes the installed plugin's cache, so no re-add is needed.
      const upgrade = runCommand("codex", ["plugin", "marketplace", "upgrade", MARKETPLACE], REFRESH_TIMEOUT_MS);
      if (!upgrade.ok) return failed("codex", upgrade.error);
      const after = codexPluginVersion();
      return refreshed("codex", installed, "version" in after ? after.version : undefined);
    },
  };
}

/** Installed from the akm-plugins marketplace, or missing. */
async function state({ run }: PluginHostAccess): Promise<PluginState> {
  const installed = parseCodexPluginList(await run(CODEX_PLUGIN_LIST));
  if (!installed) throw new Error("Unrecognized plugin inventory.");
  const item = installed.find((p) => p?.pluginId === PLUGIN_ID);
  return item
    ? { state: "installed", version: typeof item.version === "string" ? item.version : undefined }
    : { state: "missing" };
}

export const codexHost = marketplaceHost({
  id: "codex",
  label: "Codex",
  advisory: "codex-plugin-version",
  rewritesFollowedChannel: false,
  inventory,
  source: () => codexMarketplaceRegistration().source,
  addMarketplace: (channel) => [MARKETPLACE_REPO, ...(channel === "next" ? ["--ref", "next"] : [])],
  install: ["add", PLUGIN_ID],
  state,
});
