// This Source Code Form is subject to the terms of the Mozilla Public
// License, v. 2.0. If a copy of the MPL was not distributed with this
// file, You can obtain one at https://mozilla.org/MPL/2.0/.

/** One plugin entry of an `akm upgrade --check` result: what an update would do for one harness. */
export interface PluginEntry {
  harness: string;
  channel?: string;
  outcome?: string;
  from?: string;
  to?: string;
  reason?: string;
}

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

/** What akm reports for one plugin, as its state or the next thing to do. Nothing is compared here. */
export function planText(item: PluginEntry): string {
  const what: Record<string, string> = {
    // The same build before and after: only the channel it follows changes.
    pending:
      item.from && item.from === item.to
        ? "Update changes its release channel"
        : `Update installs ${item.to ?? "a newer release"}`,
    current: "Up to date",
    // akm's reason for leaving a plugin alone names what the person does about it.
    skipped: `akm does not update it${item.reason ? `: ${item.reason}` : ""}`,
    deferred: "Waiting. Close the agent, then update again",
    // A check that fails for a plugin could not read the agent; what the agent printed is for a terminal.
    failed: "akm could not read it. Run akm upgrade --check in a terminal to see why",
    unknown: "Could not check for a newer release. Check for updates again",
  };
  return `${what[item.outcome ?? ""] ?? item.outcome ?? "No data"}.`;
}
