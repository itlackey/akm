// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

import { agentLabel } from "./format.ts";

/** One plugin entry of an `akm upgrade` result: what akm did, or under `--check` would do, for one harness. */
export interface PluginEntry {
  harness: string;
  channel?: string;
  outcome?: string;
  from?: string;
  to?: string;
  reason?: string;
}

const LABELS: Record<string, string> = { "claude-code": "Claude Code", "opencode-v2": "OpenCode 2" };

/** akm's plan is for the channel it was asked about; after the choice changes it describes the other one until Check runs. */
export const planIsFor = (plan: { channel?: string } | undefined, channel: string): boolean =>
  plan?.channel === channel;

/** The channel akm says a plugin follows, as words that finish a sentence about it. */
export const channelWords = (channel: string | undefined): string | undefined =>
  channel === "latest"
    ? "on stable releases"
    : channel === "next"
      ? "on prereleases"
      : channel === "pinned"
        ? "pinned to one version"
        : undefined;

/** What akm reports for one plugin: the outcome in words, then akm's reason where it left the plugin out. Nothing is compared here. */
export function planText(item: PluginEntry): string {
  const what: Record<string, string> = {
    pending: `Update installs ${item.to ?? "a newer release"}`,
    updated: `Updated${item.to ? ` to ${item.to}` : ""}`,
    current: "Up to date",
    skipped: "Skipped",
    deferred: "Waiting. Close the agent, then update again",
    failed: "Failed",
    unknown: "Not checked",
  };
  return `${what[item.outcome ?? ""] ?? item.outcome ?? "No data"}${item.reason ? ` (${item.reason})` : ""}.`;
}

export function upgradeOutcomeText(item: PluginEntry): string {
  const on = channelWords(item.channel);
  return `${LABELS[item.harness] ?? agentLabel(item.harness)} plugin${on ? `, ${on}` : ""}: ${planText(item)}`;
}
