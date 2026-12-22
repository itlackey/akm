// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * What akm asks a harness about its akm plugin, and how it reads the answer. Each question is an argument list and
 * each answer is read by one pure function, so `akm upgrade` (a synchronous spawn), `akm health` (its own plugin-cache
 * environment) and a host that runs the commands itself (Desktop, through `plugins.state`) share the wording and the
 * parsing, not the process call. Each caller keeps its own filter and its own answer to output it does not recognise.
 */

import { tryParseJson } from "../../core/common";

export const MARKETPLACE = "akm-plugins";
export const MARKETPLACE_REPO = `itlackey/${MARKETPLACE}`;
export const PLUGIN_NAME = "akm";
export const PLUGIN_ID = `${PLUGIN_NAME}@${MARKETPLACE}`;

export const CLAUDE_PLUGIN_LIST = ["plugin", "list", "--json"];
export const CODEX_PLUGIN_LIST = ["plugin", "list", "--marketplace", MARKETPLACE, "--json"];
/** The registered marketplaces; the same question for Claude and Codex. */
export const MARKETPLACE_LIST = ["plugin", "marketplace", "list", "--json"];

/** One row of `claude plugin list --json`, with the fields any caller reads. */
export interface ClaudePluginRow {
  id: string;
  version?: string;
  folderVersion?: string;
  readFromFolder?: string;
  installPath?: string;
  scope?: string;
  projectPath?: string;
  enabled?: boolean;
}

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** The rows of `claude plugin list --json`; `undefined` when the output is not a list. */
export function parseClaudePluginList(stdout: string): ClaudePluginRow[] | undefined {
  const rows = tryParseJson(stdout);
  if (!Array.isArray(rows)) return undefined;
  return rows.flatMap((row) =>
    typeof row?.id === "string"
      ? [
          {
            id: row.id,
            version: text(row.version),
            folderVersion: text(row.folderVersion),
            readFromFolder: text(row.readFromFolder),
            installPath: text(row.installPath),
            scope: text(row.scope),
            projectPath: text(row.projectPath),
            enabled: typeof row.enabled === "boolean" ? row.enabled : undefined,
          },
        ]
      : [],
  );
}

/** The installed plugins of `codex plugin list --json`; `undefined` when the output has no `installed` list. */
export function parseCodexPluginList(stdout: string): Array<{ pluginId?: string; version?: unknown }> | undefined {
  const parsed = tryParseJson(stdout) as { installed?: unknown } | undefined;
  return Array.isArray(parsed?.installed) ? parsed.installed : undefined;
}

/** The marketplaces of `<harness> plugin marketplace list --json`: Claude prints a list, Codex `{ marketplaces }`. */
export function parseMarketplaceList(stdout: string): Array<{ name?: string; ref?: string }> | undefined {
  const parsed = tryParseJson(stdout) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { marketplaces?: unknown } | undefined)?.marketplaces;
  if (!Array.isArray(list)) return undefined;
  return list.map((item) => ({
    name: text(item?.name) ?? text(item?.marketplaceName),
    ref: text(item?.ref),
  }));
}

/** What a harness reports about its akm plugin. */
export interface PluginState {
  state: "missing" | "disabled" | "configured" | "installed";
  /** Claude Code and Codex: the installed plugin version. */
  version?: string;
  /** OpenCode: the configured package spec and the file that names it. */
  spec?: string;
  file?: string;
}

/** The commands that install the plugin: argument lists for the harness's own program, in order. */
export interface PluginInstallPlan {
  steps: string[][];
  /** The akm-plugins marketplace is already registered, so it keeps the channel it follows. */
  keepsMarketplace: boolean;
}

/** How a host reaches a harness: akm decides what to ask and how to read it, the host runs the program. */
export interface PluginHostAccess {
  harness: "claude" | "codex" | "opencode";
  /** What the harness reports as its version; OpenCode's major picks the plugin. */
  version?: string;
  /** The harness's own environment; only OpenCode's config lookup reads it. */
  env: NodeJS.ProcessEnv;
  /** Runs the harness's program with these arguments and returns its stdout. */
  run: (args: string[]) => Promise<string>;
}
