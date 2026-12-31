// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * A harness's akm plugin: what a harness folder declares so `akm upgrade`, `akm health` and a host that installs the
 * plugin (Desktop) can keep it current without naming the harness. Each plugin reads and changes its harness through
 * that harness's own commands; this module holds what the plugin modules share.
 */

import * as childProcess from "node:child_process";
import fs from "node:fs";
import { applyEdits, modify } from "jsonc-parser";
import { existingFileMode, tryParseJson, writeFileAtomic } from "../../core/common";
import type { PluginHarness, UpgradeChannel } from "../../sources/types";

/** The akm plugin of one harness. */
export interface HarnessPlugin {
  /** How `akm upgrade` and `akm health` name the plugin. */
  readonly id: PluginHarness;
  /**
   * The npm package whose `latest` and `next` tags name this plugin's newest release on each channel. The plugins'
   * release gives every akm plugin one version and publishes it as `akm-opencode`, so the Claude Code and Codex
   * plugins name that package too.
   */
  readonly pkg: string;
  /**
   * The harness fetches the plugin from npm, so npm says what an update would install and the updater runs only when
   * npm names a newer build. Without it the harness's own updater is the one that knows, and it runs on every upgrade.
   */
  readonly npm?: true;
  /** The harness major this plugin is for, where a harness has one plugin for each major. */
  readonly major?: number;
  /** What the harness has now. */
  read(): PluginRead;
  /** What the harness reports about the plugin, through `access.run`; rejects when it fails or answers something unrecognised. */
  state(access: PluginHostAccess): Promise<PluginState>;
  /** The commands that install the plugin on `channel`, read-only to compute. */
  installPlan(access: PluginHostAccess, channel: UpgradeChannel): Promise<PluginInstallPlan>;
}

// ── The harness's own commands ──────────────────────────────────────────────

export const READ_TIMEOUT_MS = 30_000;
export const REFRESH_TIMEOUT_MS = 120_000;

type CommandFailure = { ok: false; missing: boolean; error: string };
type CommandResult = { ok: true; stdout: string } | CommandFailure;

export function runCommand(command: string, args: string[], timeoutMs: number, opts?: { cwd?: string }): CommandResult {
  const result = childProcess.spawnSync(command, args, {
    encoding: "utf8",
    env: process.env,
    stdio: "pipe",
    timeout: timeoutMs,
    killSignal: "SIGKILL",
    cwd: opts?.cwd,
    windowsHide: true,
  });
  const label = `${command} ${args.join(" ")}`;
  if (result.error) {
    const code = (result.error as NodeJS.ErrnoException).code;
    if (code === "ETIMEDOUT")
      return { ok: false, missing: false, error: `\`${label}\` timed out after ${timeoutMs / 1000}s` };
    return { ok: false, missing: code === "ENOENT", error: `\`${label}\` could not run: ${result.error.message}` };
  }
  if (result.status !== 0) {
    const said = (result.stderr ?? "").trim() || (result.stdout ?? "").trim() || `exit code ${result.status}`;
    // What the program said, without the stack trace some print under it.
    const detail = said.replace(/\n\s+at .*/g, "");
    return { ok: false, missing: false, error: `\`${label}\` failed: ${detail}` };
  }
  return { ok: true, stdout: result.stdout ?? "" };
}

/** Sets one key of a harness's JSON settings file (`undefined` removes it), keeping its comments and every other setting. */
export function writeJsonKey(file: string, text: string, keys: (string | number)[], value: unknown): void {
  const edits = modify(text, keys, value, { formattingOptions: { insertSpaces: true, tabSize: 2 } });
  // asset-io: install harness plugin settings
  writeFileAtomic(file, applyEdits(text, edits), existingFileMode(file));
}

/** A file's text, or `undefined` when there is no such file. */
export function readIfPresent(file: string): string | undefined {
  try {
    // asset-io: install harness plugin settings
    return fs.readFileSync(file, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

// ── The akm-plugins marketplace (Claude Code, Codex) ────────────────────────

export const MARKETPLACE = "akm-plugins";
export const MARKETPLACE_REPO = `itlackey/${MARKETPLACE}`;
export const PLUGIN_ID = `akm@${MARKETPLACE}`;

/** The registered marketplaces; the same question for Claude and Codex. */
export const MARKETPLACE_LIST = ["plugin", "marketplace", "list", "--json"];

const text = (value: unknown) => (typeof value === "string" ? value : undefined);

/** One registered marketplace: its name, the ref it follows and where it comes from. */
export interface MarketplaceRow {
  name?: string;
  ref?: string;
  /** Claude Code: `github` with a `repo`, `git` with a `url`, or a local kind. */
  source?: string;
  repo?: string;
  url?: string;
}

/** The marketplaces of `<harness> plugin marketplace list --json`: Claude prints a list, Codex `{ marketplaces }`. */
export function parseMarketplaceList(stdout: string): MarketplaceRow[] | undefined {
  const parsed = tryParseJson(stdout) as unknown;
  const list = Array.isArray(parsed) ? parsed : (parsed as { marketplaces?: unknown } | undefined)?.marketplaces;
  if (!Array.isArray(list)) return undefined;
  return list.map((item) => ({
    name: text(item?.name) ?? text(item?.marketplaceName),
    ref: text(item?.ref),
    source: text(item?.source),
    repo: text(item?.repo),
    url: text(item?.url),
  }));
}

/** The channel a plugin follows, or `pinned` when the harness holds it to one build. */
export type PluginChannel = UpgradeChannel | "pinned";

/** The channel of a marketplace ref: `next` is the prerelease branch, none or the default branch is stable, any other ref is one build. */
export function refChannel(ref: string | undefined): PluginChannel {
  return !ref || ref === "main" || ref === "master" ? "latest" : ref === "next" ? "next" : "pinned";
}

/**
 * The akm plugin a harness has, as the harness reports it. `follow` and `update` run the harness's own commands and
 * return the reason when one fails.
 */
export interface InstalledPlugin {
  /** The installed build; none when the harness has not fetched the plugin yet. */
  version: string | undefined;
  channel: PluginChannel;
  /** Why the plugin cannot change now, for a harness that must not be running while it does. */
  busy?: () => string | undefined;
  /** Makes the harness follow `channel`. */
  follow: (channel: UpgradeChannel) => string | undefined;
  /** Runs the harness's updater. */
  update: () => string | undefined;
}

/** A plugin `akm upgrade` leaves alone: `skip` says why, and what the person does about it. */
export interface SkippedPlugin {
  skip: string;
  version?: string;
  channel?: PluginChannel;
}

/** The skip reason of a harness whose program is not there to ask. */
export const notOnPath = (bin: string, name: string) =>
  `\`${bin}\` is not on PATH, and only ${name} can update its plugin`;

/** The skip reason of a marketplace that is not a Git one: only a Git marketplace has the `next` branch. */
export const NOT_FROM_GIT = `the ${MARKETPLACE} marketplace does not come from Git, so it has no release channels; update the plugin from its source`;

/** What reading a harness gives: its plugin, why it could not be read, or nothing when the harness has no akm plugin. */
export type PluginRead = InstalledPlugin | SkippedPlugin | { error: string } | undefined;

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

/** The install plan of a marketplace plugin (Claude Code, Codex): register the marketplace unless it already is, then install. */
export async function marketplaceInstallPlan(
  { run }: PluginHostAccess,
  addMarketplace: string[],
  install: string[],
): Promise<PluginInstallPlan> {
  const listed = parseMarketplaceList(await run(MARKETPLACE_LIST));
  if (!listed) throw new Error("Unrecognized marketplace inventory.");
  const keepsMarketplace = listed.some((item) => item.name === MARKETPLACE);
  return {
    keepsMarketplace,
    steps: [...(keepsMarketplace ? [] : [["plugin", "marketplace", "add", ...addMarketplace]]), ["plugin", ...install]],
  };
}
