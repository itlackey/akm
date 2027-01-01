// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/**
 * The plugin advisories of `akm health`: for each akm plugin a harness has, whether the channel it follows has
 * published a newer build. It is `akm upgrade --check`'s own answer, so the two never disagree about what is installed,
 * what is newest, or whether an upgrade would change it.
 */

import { pluginLabel } from "../../integrations/harnesses";
import { type PluginRun, pluginRelease, upgradePlugins } from "../sources/plugin-upgrade";
import { recordedChannel } from "../sources/upgrade-channel";
import type { HealthCheckResult } from "./types-checks";
import { CLI_VERSION_CHECK_TIMEOUT_MS } from "./version-drift";

/** One advisory for each installed plugin; none on a host with no akm plugin. `probe` gates the npm read. */
export async function collectPluginVersionAdvisories(
  probe: boolean,
  // One bounded attempt, as every network read of `akm health` is.
  release: PluginRun["release"] = (pkg, channel) =>
    pluginRelease(pkg, channel, { timeout: CLI_VERSION_CHECK_TIMEOUT_MS, retries: 0 }),
): Promise<HealthCheckResult[]> {
  const notProbed = () => Promise.reject(new Error("not probed"));
  // What `akm upgrade --check` reports: health and the upgrade read one answer.
  const plugins = await upgradePlugins({
    dryRun: true,
    channel: recordedChannel(),
    release: probe ? release : notProbed,
  });
  return plugins.flatMap((entry): HealthCheckResult[] => {
    const { harness, from, to, outcome, message } = entry;
    // The channel a newer build would come from: the one the plugin is to move to, else the one it follows.
    const channel = entry.targetChannel ?? entry.channel;
    const base = {
      name: harness === "claude-code" ? "plugin-version" : `${harness}-plugin-version`,
      kind: "deterministic",
      confidence: "high",
    } as const;
    const evidence = { harness, installedVersion: from ?? null, channel: entry.channel };
    const plugin = `The ${pluginLabel(harness)} plugin`;
    const installed = `${plugin} is ${from}`;
    if (outcome === "failed") {
      const text = `${plugin} could not be checked: ${message}`;
      return [{ ...base, status: "unknown", reason: "blocked", message: text, evidence }];
    }
    if (outcome === "unknown") {
      const text = probe
        ? `${installed}; the newest ${channel} release could not be read: ${message}`
        : `${installed}; the newest ${channel} release was not checked.`;
      return [{ ...base, status: "unknown", reason: probe ? "blocked" : "not-probed", message: text, evidence }];
    }
    if (entry.channel === "pinned")
      return [
        {
          ...base,
          status: "pass",
          message: `${installed}, not on a release channel; \`akm upgrade\` leaves it as it is.`,
          evidence,
        },
      ];
    const stale = outcome !== "current";
    const next = outcome === "deferred" ? `${message}: quit it, then run \`akm upgrade\`.` : "Run `akm upgrade`.";
    return [
      {
        ...base,
        status: stale ? "warn" : "pass",
        message: stale
          ? `${installed}; ${to} is published on ${channel}. ${next}`
          : `${installed}; ${channel} has nothing newer.`,
        evidence: { ...evidence, availableVersion: to, stale },
      },
    ];
  });
}
