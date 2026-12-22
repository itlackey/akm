// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** What the Claude and Codex marketplace plugins share: the channel a marketplace follows, and what moving it would do. */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { toErrorMessage, tryParseJson } from "../../core/common";
import { UsageError } from "../../core/errors";
import { isExactSemver } from "../../registry/semver";
import { semverOrder } from "../../runtime";
import type { PluginHarness, PluginUpgradeEntry, UpgradeChannel } from "../../sources/types";
import { MARKETPLACE, PLUGIN_NAME } from "./plugin-lists";
import { marketplaceReader, refreshed } from "./plugin-upgrade-commands";
/** What one `akm upgrade` run asks of every plugin row. */
export interface UpgradeRun {
  dryRun: boolean;
  next: boolean;
  channel?: UpgradeChannel;
  /** The marketplace plans {@link PluginHost.prepare} read before the CLI was replaced. */
  plans: Partial<Record<PluginHarness, MarketplacePlan>>;
  allowDowngrade?: boolean;
}

/**
 * What `--check` says an update would do to a marketplace plugin, from the same read as the real switch
 * ({@link marketplacePlan}): the build the channel's branch of the registered marketplace offers. A switch to a channel
 * with nothing newer returns `keep`, the plugin the real switch leaves alone. A marketplace that cannot be read leaves
 * the entry `unknown`, with the reason.
 */
export function planEntry(
  harness: "claude-code" | "codex",
  installed: (string | undefined)[],
  source: () => string,
  ref: string | undefined,
  channel: UpgradeChannel | undefined,
  allowDowngrade: boolean,
  planned?: MarketplacePlan,
): { entry: PluginUpgradeEntry; keep?: Kept } {
  const from = installed[0];
  const followed = channel ?? refChannel(ref);
  // A marketplace pinned to one tag never offers anything newer.
  if (followed === "pinned") return { entry: refreshed(harness, from, from) };
  const unknown = (reason: string) => ({
    entry: {
      harness,
      outcome: "unknown" as const,
      from,
      message: `the ${followed} build could not be read (${reason}); \`akm upgrade\` refreshes it`,
    },
  });
  let plan: MarketplacePlan;
  try {
    plan = planned ?? marketplacePlan(harness, source(), installed, followed, allowDowngrade);
  } catch (error) {
    return unknown(toErrorMessage(error));
  }
  if (plan.target instanceof Error && !(channel && plan.keep)) return unknown(plan.target.message);
  if (plan.keep) return { entry: refreshed(harness, from, from), keep: plan.keep };
  const to = plan.target as string;
  return { entry: to === from ? refreshed(harness, from, from) : { harness, outcome: "pending", from, to } };
}

/** A marketplace plugin a channel switch leaves untouched, and why when it is not "nothing newer". */
export interface Kept {
  installed: string;
  reason?: string;
}

/** A component a channel switch leaves untouched because the channel has nothing newer than what is installed. */
export function stays(
  harness: PluginUpgradeEntry["harness"],
  installed: string,
  channel: UpgradeChannel,
  before: NonNullable<PluginUpgradeEntry["channel"]>,
  reason?: string,
): PluginUpgradeEntry {
  return {
    harness,
    outcome: "current",
    from: installed,
    to: installed,
    channel: before,
    targetChannel: channel,
    message: `${harness} stays at ${installed}; ${reason ?? `${channel} has nothing newer`}`,
  };
}

/** The channel a marketplace ref follows: `next` is the prerelease branch, the default branch is stable, any other ref is pinned. */
export function refChannel(ref: string | undefined): UpgradeChannel | "pinned" {
  return !ref || ref === "main" || ref === "master" ? "latest" : ref === "next" ? "next" : "pinned";
}

/** Adds the channel the plugin follows, and the switch a `--channel` asks for, to its entry. */
export function channelResult(
  entry: PluginUpgradeEntry,
  before: NonNullable<PluginUpgradeEntry["channel"]>,
  target: UpgradeChannel | undefined,
  dryRun: boolean,
  backups: string[] = [],
): PluginUpgradeEntry {
  const changed = target !== undefined && target !== before;
  return {
    ...entry,
    channel: changed && !dryRun ? target : before,
    ...(target ? { targetChannel: target } : {}),
    ...(changed
      ? {
          previousChannel: before,
          message: `${entry.message ? `${entry.message}; ` : ""}${dryRun ? "would configure" : "configured"} channel ${before} → ${target}`,
        }
      : {}),
    ...(backups.length ? { backups } : {}),
  };
}

/** The note `--next` adds to a marketplace harness; only an explicit `--channel` switches the ref it follows. */
export function withChannelNote(entry: PluginUpgradeEntry, ref: string | undefined): PluginUpgradeEntry {
  if (entry.outcome === "skipped") return entry;
  const note =
    ref === "next"
      ? `next channel: the ${MARKETPLACE} marketplace follows ref next, the prerelease channel`
      : `next channel: the ${MARKETPLACE} marketplace follows ${ref ? `ref ${ref}` : "the default branch (stable)"}; use akm upgrade --channel next to switch all installed plugins`;
  return { ...entry, message: entry.message ? `${entry.message}; ${note}` : note };
}

/**
 * The newest akm plugin build on `channel` of the marketplace at `source`: the version its catalog names. Only the
 * catalog and the plugin manifest are read, from a blobless clone with nothing checked out, so the channel's other
 * files are never downloaded. The real channel switch, `akm upgrade --check` and `akm health` all read it here.
 */
export function marketplaceTargetVersion(source: string, channel: UpgradeChannel, harness: "claude" | "codex"): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "akm-channel-check-"));
  const checkout = path.join(root, "marketplace");
  try {
    const show = marketplaceReader(source, channel, checkout);
    const manifestDir = harness === "codex" ? ".codex-plugin" : ".claude-plugin";
    const catalogFile = harness === "codex" ? ".agents/plugins/marketplace.json" : ".claude-plugin/marketplace.json";
    const catalogText = show(catalogFile);
    if (!catalogText.ok) throw new UsageError(`Could not read the marketplace catalog: ${catalogText.error}`);
    const catalog = tryParseJson(catalogText.stdout) as
      | {
          plugins?: Array<{
            name?: string;
            source?: string | { source?: string; path?: string; url?: string; ref?: string };
            version?: string;
          }>;
        }
      | undefined;
    const plugin = catalog?.plugins?.find((p) => p.name === PLUGIN_NAME);
    const entry = typeof plugin?.source === "object" ? plugin.source : undefined;
    // A `git-subdir` entry (Codex) names its build by tag; one in this same repo can also be read from the repository.
    const tagged = entry?.source === "git-subdir" ? entry.ref?.replace(/^v/, "") : undefined;
    const sameRepo = (url: string | undefined) =>
      url !== undefined && url.replace(/\.git$/, "").toLowerCase() === source.replace(/\.git$/, "").toLowerCase();
    const relative =
      typeof plugin?.source === "string"
        ? plugin.source
        : entry?.source === "local" || (entry?.source === "git-subdir" && sameRepo(entry.url))
          ? entry.path
          : undefined;
    const dir = relative ? path.posix.normalize(relative) : undefined;
    const contained = dir !== undefined && !path.posix.isAbsolute(dir) && dir !== ".." && !dir.startsWith("../");
    let manifestVersion: string | undefined;
    if (contained) {
      const manifest = show(path.posix.join(dir, manifestDir, "plugin.json"));
      const version = manifest.ok
        ? (tryParseJson(manifest.stdout) as { version?: unknown } | undefined)?.version
        : undefined;
      manifestVersion = typeof version === "string" ? version : undefined;
    }
    const version = plugin?.version ?? (tagged && isExactSemver(tagged) ? tagged : undefined) ?? manifestVersion;
    if (!version || !isExactSemver(version))
      throw new UsageError(
        "Could not determine the requested marketplace's akm plugin version; no channel was changed",
      );
    return version;
  } finally {
    // asset-io: install
    fs.rmSync(root, { recursive: true, force: true });
  }
}

export interface MarketplacePlan {
  target: string | Error;
  keep?: Kept;
}

/**
 * What moving one marketplace plugin to `channel` does, read without changing anything: the build the channel's branch
 * of the registered `source` offers (or why it could not be read), and, unless a downgrade is allowed, the installed
 * version that switch leaves alone because the channel has nothing newer. The real switch and `--check` both decide
 * from this.
 */
export function marketplacePlan(
  harness: "claude-code" | "codex",
  source: string,
  installed: (string | undefined)[],
  channel: UpgradeChannel,
  allowDowngrade: boolean,
): MarketplacePlan {
  let target: string | Error;
  try {
    target = marketplaceTargetVersion(source, channel, harness === "codex" ? "codex" : "claude");
  } catch (error) {
    target = error instanceof Error ? error : new Error(String(error));
  }
  let keep: Kept | undefined;
  for (const version of installed) {
    if (allowDowngrade || !version) continue;
    // An unreadable channel build leaves this plugin where it is; it never blocks the rest of the upgrade.
    if (target instanceof Error)
      keep = { installed: version, reason: `could not read the ${channel} build's version (${target.message})` };
    else if (semverOrder(target, version) <= 0 && (!keep || semverOrder(keep.installed, version) < 0))
      keep = { installed: version };
  }
  return { target, ...(keep ? { keep } : {}) };
}
